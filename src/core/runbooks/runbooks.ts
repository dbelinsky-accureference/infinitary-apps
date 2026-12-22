import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  type FSWatcher,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { type EffectivePolicy, PolicyLocked, type PolicyLocks } from "@shared/managedPolicy";
import {
  crewSectionsOf,
  type NamingRule,
  type RunbookFacts,
  type RunbookManifest,
  type RunbookOffer,
  type RunbookRoleSide,
  type RunbookSection,
  type RunbookSkillFiles,
  type RunbookView,
  runbookManifestSchema,
  runbookMatches,
  runbookPanelId,
  runbookPanelSlice,
  type ServedRunbook,
} from "../../shared/runbooks";
import { renderAppToolMentions } from "../axi/appToolWords";
import { skillFolders } from "../session/projectResources";
import type { SettingsStore } from "../storage/settingsStore";
import { type CardSectionDefinition, readCardSections } from "./cardSections";
import { type ReaderOfferDefinition, readReaderOffers } from "./readerOffers";
import {
  entryName,
  type FailedRunbook,
  failedRunbook,
  heldBy,
  inReach,
  isRulesBuiltin,
  type RoleActivation,
  type RoleProvider,
  type RunbookEntry,
  roleNotice,
  roleServes,
  roleSwitchOn,
  roleView,
  type SavedSwitches,
  selectRoleProvider,
  servesRulesGuide,
} from "./roleProvider";
import { checkRunbookFiles, readRunbookJson, runbookReference } from "./runbookFiles";
import { readRole } from "./runbookRoles";

/**
 * How the runbook guide index opens. It names the read the first mate's
 * prompt names (`GUIDE_READ`); each line names a guide by its runbook id.
 */
export const RUNBOOK_GUIDES_LEAD =
  // i18n-exempt: served to the first mate, a model, never shown
  "Runbook guides, each read whole the same way by its name when its moment comes:";

/** How the guide index opens a runbook's line: the name its read takes, then its name for people. */
export function runbookIndexEntry(manifest: Pick<RunbookManifest, "id" | "name">): string {
  return `- ${manifest.id} (${manifest.name}): `;
}

/**
 * How a crew session's runbooks serve beyond the home's own switches and
 * policy. `role` is whether the task's open conversation was served a crew
 * role, which a policy notice's guidance keeps to; absent, the role the
 * switches select now decides.
 */
export type CrewServing = { personal?: boolean; locks?: PolicyLocks; role?: boolean };

/** How a task's runbooks serve under its policy, the strictest of its home's and its computer's. */
export function crewServing(policy: EffectivePolicy): CrewServing {
  return { personal: !policy.disablePersonalResources, locks: policy.runbooks };
}

/** The list field naming the runbook a policy lock keeps in this built-in's place, if any. */
const replacedBy = (
  replaced: Map<string, RunbookEntry>,
  id: string,
): { policyReplacedBy?: string } => {
  const entry = replaced.get(id);
  return entry ? { policyReplacedBy: entryName(entry) } : {};
};

/**
 * A scan's readable runbooks, the rows of those it could not read, and each
 * unreadable folder's failure record by its runbook's id (`failedRunbook`),
 * which names a role provider that fails.
 */
type Scan = {
  entries: RunbookEntry[];
  unreadable: RunbookView[];
  failed: Map<string, FailedRunbook>;
};

/**
 * What the first mate's served text says while a role serves: its role, then
 * the guide index, then any notice. `prefix` rails asks the seat for the
 * rails prompt in place of the built-in one (`buildFirstmateRailsPrompt`).
 */
export type FirstmateServed = { text: string; sha: string; prefix?: "rails" };

const MAP_PART_FILE = "skills/advanced-architecture/parts/map.html";

/** The captain's common-to-niche order, shared by every reader and joined guidance. */
export const BUILTIN_RUNBOOK_ORDER = [
  "sequences",
  "delivery",
  "testing",
  "care",
  "naming",
  "programs",
  "casual-projects",
  "lessons",
  "batches",
  "pull-comments",
  "outside-work-items",
  "heartbeat",
  "computer-cleanup",
  "bring-secrets",
  "from-firstmate",
  "feedback",
  "architecture",
  "formal-verification",
] as const;

/** The selected section and resource fingerprint share one prompt author. */
export function crewRunbookText(served: { text: string; sha: string }): string {
  return `${served.text}\n\nRunbook resources: ${served.sha}.`;
}

/**
 * One panel a runbook that is on shows (docs/runbooks.md, "Panels"): its
 * folder, the id it is shown under, and the runbook it comes with.
 */
export type RunbookPanel = {
  id: string;
  /** The folder as the runbook's manifest names it. */
  folder: string;
  /** Where its saved data is kept (`runbookPanelSlice`). */
  slice: string;
  dir: string;
  runbook: { id: string; name: string; source: "installed" | "personal" };
};

/**
 * What `crewPart` answers: each crew section with the selector that serves
 * it (an absent one serves every crewmate in the runbook's reach), and the
 * names of the skills its crewmates may open.
 */
export type RunbookCrewPart = {
  id: string;
  name: string;
  enabled: boolean;
  projects?: string[];
  sections: { when?: RunbookSection["when"]; text: string }[];
  skills: string[];
};

/** Bundled, installed and personal folders supply procedure. SettingsStore alone owns their switches. */
export class Runbooks {
  private readonly bundled: RunbookEntry[];
  /** Who hears that a switch, a copy or a turned-on built-in may have changed what is on. */
  private readonly listeners = new Set<() => void>();
  /**
   * The last scan of the added and personal folders, with the added folders
   * it read, which `offers` and `naming` answer from. A scan walks every
   * file of every runbook synchronously, and those two are asked on the
   * core's main thread for every project list and every child's git
   * environment, where a busy disk once held each walk for seconds. Every
   * other read scans afresh and keeps its scan, so a person's edit reaches
   * them at once; the kept scan is dropped when the added folders differ,
   * after `reread`, and when the personal folder's watch hears a change
   * (docs/runbooks.md, "Making a built-in yours").
   */
  private scanned: { installed: string; scan: Scan } | undefined;
  /** Watches the personal folder, or its parent until the folder exists. */
  private personalWatch: { watcher: FSWatcher; on: "folder" | "parent" } | undefined;
  constructor(
    root: string,
    private readonly settings: Pick<SettingsStore, "getRunbookStates" | "setRunbookStates"> &
      Partial<Pick<SettingsStore, "getRunbookRoleProvider" | "setRunbookRoleProvider">>,
    private readonly installed: () => string[] = () => [],
    private readonly personalRoot?: string,
    /**
     * The names of the projects that still use a choice a runbook offers,
     * such as those on batched pull requests (`RUNBOOK_OFFERS`).
     */
    private readonly using: (offer: RunbookOffer) => string[] = () => [],
    /**
     * Whether the home's administrator policy lets the person's own runbooks
     * serve (`disablePersonalResources`, docs/managed-policy.md): false
     * serves none from the personal workspace, copies of built-ins included.
     */
    private readonly personalAllowed: () => boolean = () => true,
    /**
     * The runbooks the home's administrator policy locks on or off
     * (`runbooks`, docs/managed-policy.md): each serves as locked, whatever
     * its switch says, and its switch refuses a change.
     */
    private readonly locks: () => PolicyLocks = () => ({}),
  ) {
    this.bundled = readdirSync(root)
      .sort()
      .map((name) => {
        const dir = join(root, name);
        const manifest = runbookManifestSchema.parse(
          JSON.parse(readFileSync(join(dir, "runbook.json"), "utf8")),
        );
        if (manifest.roles)
          throw new Error(`The built-in runbook ${manifest.id} cannot declare roles.`);
        // A built-in's sections are checked once here: a bad one fails every test that starts the app.
        readCardSections(dir, manifest);
        readReaderOffers(dir, manifest);
        return { manifest, dir, source: "builtin" as const };
      });
    const order = new Map<string, number>(BUILTIN_RUNBOOK_ORDER.map((id, index) => [id, index]));
    for (const { manifest } of this.bundled) {
      if (!order.has(manifest.id))
        throw new Error(`Place ${manifest.id} in the built-in runbook order.`);
    }
    this.bundled.sort((a, b) => (order.get(a.manifest.id) ?? 0) - (order.get(b.manifest.id) ?? 0));
    if (new Set(this.bundled.map(({ manifest }) => manifest.id)).size !== this.bundled.length)
      throw new Error("Runbook names must be unique.");
  }
  builtins(): RunbookManifest[] {
    return this.bundled.map(({ manifest }) => manifest);
  }
  /** Hears every switch, copy and kept offer; returns the way to stop hearing. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** The administrator's policy changed: what serves may have changed with it. */
  policyChanged(): void {
    this.changed();
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
  /** Layout outlives a runbook switch, but bundled guidance contributes no panels. */
  ownsPanelLayout(id: string): boolean {
    return this.entries.some(
      ({ manifest, source }) =>
        source !== "builtin" &&
        manifest.panels?.some((folder) => runbookPanelId(manifest, folder) === id),
    );
  }

  /**
   * The panels the runbooks you made or added show while they are on
   * (docs/runbooks.md, "Panels"), in runbook then manifest order. A built-in
   * runbook's panels are not read here.
   */
  panels(): RunbookPanel[] {
    return this.enabled().flatMap(({ manifest, dir, source }) =>
      source === "builtin"
        ? []
        : (manifest.panels ?? []).map((folder) => ({
            id: runbookPanelId(manifest, folder),
            folder,
            slice: runbookPanelSlice(manifest.id, folder),
            dir: contained(dir, folder),
            runbook: { id: manifest.id, name: manifest.name, source },
          })),
    );
  }
  /**
   * The map part the Advanced architecture runbook ships, which a story's map
   * view draws in on its merge card whether or not the runbook is on now
   * (`docs/forge.md`, "A map view"); undefined when it cannot be read.
   */
  async mapPart(): Promise<string | undefined> {
    const architecture = this.bundled.find(({ manifest }) => manifest.id === "architecture");
    if (!architecture) return undefined;
    return readFile(join(architecture.dir, MAP_PART_FILE), "utf8").catch(() => undefined);
  }
  /** Reads the added and personal folders again at the next read, as after an added runbook's files are replaced. */
  reread(): void {
    this.scanned = undefined;
  }
  private scan(kept = false): Scan {
    const installed = this.installed();
    const key = installed.join("\0");
    if (kept && this.scanned?.installed === key) return this.scanned.scan;
    const watched = this.watchPersonal();
    const scan = this.scanFolders(installed);
    const root = this.personalRoot;
    if (root && this.personalWatch && existsSync(root) !== (this.personalWatch.on === "folder")) {
      // The folder was made or removed since its watch began: the next read watches it the other way.
      this.personalWatch.watcher.close();
      this.personalWatch = undefined;
      return scan;
    }
    // Unwatched, a personal edit would go unseen, so nothing is kept.
    if (watched) this.scanned = { installed: key, scan };
    return scan;
  }
  /** Whether a change to the personal folder will drop the kept scan. */
  private watchPersonal(): boolean {
    const root = this.personalRoot;
    if (!root) return true;
    if (this.personalWatch) return true;
    const dropped = () => {
      this.personalWatch?.watcher.close();
      this.personalWatch = undefined;
      this.scanned = undefined;
    };
    // A watch starts listening a moment after it returns; an edit in that moment
    // is missed until the next fresh read, which every read but offers and naming is.
    try {
      const watcher = watch(root, { recursive: true }, () => {
        this.scanned = undefined;
      });
      watcher.on("error", dropped);
      watcher.unref();
      this.personalWatch = { watcher, on: "folder" };
      return true;
    } catch {
      // No personal folder yet: its parent hears it made, and the folder's own watch follows at the next read.
    }
    try {
      // Any event: macOS can report a child's making under the watched folder's own name.
      const watcher = watch(dirname(root), () => {
        this.scanned = undefined;
      });
      watcher.on("error", dropped);
      watcher.unref();
      this.personalWatch = { watcher, on: "parent" };
      return true;
    } catch {
      return false;
    }
  }
  private scanFolders(installed: string[]): Scan {
    const entries = [...this.bundled];
    const unreadable: RunbookView[] = [];
    const failed: Scan["failed"] = new Map();
    const folders = [
      ...installed.map((dir) => ({ dir, source: "installed" as const })),
      ...this.personalFolders().map((dir) => ({ dir, source: "personal" as const })),
    ];
    for (const { dir, source } of folders) {
      let json: unknown;
      try {
        json = readRunbookJson(dir);
        const manifest = checkRunbookFiles(dir, json);
        // An added runbook is its record's, whose folder bears its id: files
        // changed to name another never borrow that one's grants or data.
        if (source === "installed" && manifest.id !== basename(dir))
          throw new Error("This runbook's files now name another runbook. Add it again.");
        if (entries.some((entry) => entry.manifest.id === manifest.id)) continue;
        entries.push({ manifest, dir, source });
      } catch (error) {
        const reason =
          error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")
            ? "Check runbook.json: its fields could not be read."
            : error instanceof Error && !("code" in error)
              ? error.message
              : "Check that this folder and its runbook.json can be read.";
        const named = failedRunbook(json, dir, source, reason);
        if (!failed.has(named.id)) failed.set(named.id, named.book);
        unreadable.push({
          id: `unreadable:${dir}`,
          ...named.row,
          description: "This runbook is not available.",
          enabled: false,
          path: dir,
          source,
          error: reason,
        });
      }
    }
    // A readable runbook with the same id is the one that serves.
    for (const { manifest } of entries) failed.delete(manifest.id);
    return { entries, unreadable, failed };
  }
  private get entries(): RunbookEntry[] {
    return this.scan().entries;
  }
  /** Only the local host opens folders; a paired view cannot turn a home path into a local one. */
  personalFolder(): string {
    if (!this.personalRoot) throw new Error("The personal workspace is not available.");
    mkdirSync(this.personalRoot, { recursive: true });
    this.personalMade();
    this.personalFolders(true);
    return this.personalRoot;
  }
  /** View immutable built-ins without exposing the signed bundle to an editor. */
  view(id: string, temporaryRoot: string): string {
    const source = this.bundled.find((entry) => entry.manifest.id === id);
    if (!source) throw new Error("Choose a built-in runbook to view.");
    const parent = mkdtempSync(join(temporaryRoot, "infinitary-runbook-"));
    chmodSync(parent, 0o700);
    const dir = join(parent, source.manifest.id);
    const copy = (from: string, to: string) => {
      const stat = lstatSync(from);
      if (stat.isSymbolicLink()) throw new Error("A built-in runbook must contain plain files.");
      if (stat.isDirectory()) {
        mkdirSync(to);
        for (const name of readdirSync(from)) copy(join(from, name), join(to, name));
        chmodSync(to, 0o555);
      } else if (stat.isFile()) {
        writeFileSync(to, readFileSync(from), { mode: 0o444 });
      } else throw new Error("A built-in runbook must contain plain files.");
    };
    try {
      copy(source.dir, dir);
      return dir;
    } catch (error) {
      const writable = (path: string) => {
        if (!existsSync(path) || !lstatSync(path).isDirectory()) return;
        chmodSync(path, 0o700);
        for (const name of readdirSync(path)) writable(join(path, name));
      };
      writable(parent);
      rmSync(parent, { recursive: true, force: true });
      throw error;
    }
  }
  /**
   * The app wrote into the personal folder: the next read scans again at
   * once rather than when the watcher hears it, and a watch on the parent
   * gives way to one on the folder now there.
   */
  private personalMade(): void {
    if (this.personalWatch?.on === "parent") {
      this.personalWatch.watcher.close();
      this.personalWatch = undefined;
    }
    this.reread();
  }
  private personalFolders(strict = false): string[] {
    const root = this.personalRoot;
    if (!root || !existsSync(root)) return [];
    if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) {
      if (strict) throw new Error("Your runbooks folder must be a plain folder.");
      return [];
    }
    return readdirSync(root)
      .sort()
      .map((name) => join(root, name));
  }
  /** Copy only our immutable bundle, never overwrite personal work or activate new guidance. */
  copy(id: string, copyId: string, name: string): RunbookView[] {
    if (!this.personalRoot) throw new Error("The personal workspace is not available.");
    if (!this.personalAllowed())
      throw new PolicyLocked("disablePersonalResources", m.settingsRunbooksPersonalPolicy());
    const source = this.bundled.find((entry) => entry.manifest.id === id);
    if (!source) throw new Error("Choose a built-in runbook to copy.");
    const manifest = runbookManifestSchema.parse({
      ...source.manifest,
      id: copyId,
      name,
      author: "You",
      version: "1.0.0",
      replaces: id,
    });
    if (this.entries.some((entry) => entry.manifest.id === copyId))
      throw new Error("That runbook id is already in use. Choose another for your copy.");
    mkdirSync(this.personalRoot, { recursive: true });
    this.personalMade();
    this.personalFolders(true);
    const dir = contained(this.personalRoot, copyId);
    mkdirSync(dir); // Exclusive: an existing folder, even an invalid runbook, is never overwritten.
    try {
      cpSync(source.dir, dir, { recursive: true });
      writeFileSync(join(dir, "runbook.json"), `${JSON.stringify(manifest, null, 2)}\n`);
      checkRunbookFiles(dir);
      this.settings.setRunbookStates({ ...this.settings.getRunbookStates(), [copyId]: false });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      this.reread();
      throw error;
    }
    this.reread();
    this.changed();
    return this.list();
  }
  list(): RunbookView[] {
    const scan = this.scan();
    const { entries, unreadable } = scan;
    const saved = this.saved();
    const states = this.servedStates(entries, {}, saved.states);
    const blocked = !this.personalAllowed();
    const locks = this.locks();
    const replaced = this.replacedByLock(entries);
    const provider = this.roleProvider(scan, {}, saved);
    return [
      ...entries.map((entry) => {
        const { manifest, dir, source } = entry;
        return {
          id: manifest.id,
          name: manifest.name,
          description: manifest.description,
          enabled: manifest.roles
            ? roleSwitchOn(manifest, locks, { states, chosen: saved.chosen })
            : (states[manifest.id] ?? !manifest.startsOff),
          source,
          ...(source === "personal" ? { path: dir } : {}),
          ...(source === "personal" && blocked
            ? { policyOff: true as const }
            : Object.hasOwn(locks, manifest.id)
              ? { policyLocked: true as const }
              : replacedBy(replaced, manifest.id)),
          ...(manifest.panels?.length
            ? {
                panels: manifest.panels.map((folder) => ({
                  id: runbookPanelId(manifest, folder),
                  title: panelTitle(dir, folder),
                })),
              }
            : {}),
          ...(manifest.roles
            ? { roles: roleView(entry, provider, locks, { states, chosen: saved.chosen }) }
            : {}),
        };
      }),
      ...unreadable,
    ];
  }
  /** Whether runbook `id` itself is on: a copy that replaces it does not count. */
  isOn(id: string): boolean {
    return this.enabled().some(({ manifest }) => manifest.id === id);
  }
  /** Whether the policy locks this runbook, so its switch refuses a change. */
  locked(id: string): boolean {
    return Object.hasOwn(this.locks(), id);
  }
  /**
   * Whether adding runbook `id` turns off the built-in `replaces`: not when
   * the policy keeps `id` off, nor when it locks that built-in either way.
   */
  addingTurnsOff(id: string, replaces: string | undefined): boolean {
    const locks = this.locks();
    return Boolean(replaces) && locks[id] !== false && !Object.hasOwn(locks, replaces ?? "");
  }
  set(id: string, enabled: boolean): RunbookView[] {
    const scan = this.scan();
    const entries = scan.entries;
    const entry = entries.find(({ manifest }) => manifest.id === id);
    if (!entry) throw new Error("This runbook is not available.");
    const replacement = this.replacedByLock(entries).get(id);
    if (replacement)
      throw new PolicyLocked(
        "runbooks",
        m.settingsRunbooksReplacedByPolicy({ name: entryName(replacement) }),
      );
    if (this.locked(id))
      throw new PolicyLocked(
        "runbooks",
        m.settingsPolicyRefused({
          setting: m.settingsPolicyRunbook({ name: entryName(entry) }),
        }),
      );
    if (enabled && entry.source === "personal" && !this.personalAllowed())
      throw new PolicyLocked("disablePersonalResources", m.settingsRunbooksPersonalPolicy());
    const before = this.saved();
    if (enabled && entry.manifest.roles) {
      // One provider at a time: a second is refused before anything is saved.
      const others = heldBy(this.roleProvider(scan, {}, before), id);
      if (others.length > 0)
        throw new Error(m.settingsRunbooksRolesRefused({ names: others.join(", ") }));
      if (!this.settings.setRunbookRoleProvider)
        throw new Error("Runbook roles cannot be chosen here.");
    }
    const states = { ...before.states, [id]: enabled };
    if (enabled && entry.manifest.replaces) states[entry.manifest.replaces] = false;
    const chosen = !entry.manifest.roles
      ? before.chosen
      : enabled
        ? id
        : before.chosen === id
          ? undefined
          : before.chosen;
    // A choice a project still uses keeps a runbook that offers it on, as `offers` reads what is on.
    const had = this.offersIn(scan, before);
    const has = this.offersIn(scan, { states, chosen });
    for (const offer of had) {
      if (has.has(offer)) continue;
      const projects = this.using(offer);
      if (projects.length > 0) throw new Error(offerInUse(offer, projects));
    }
    this.settings.setRunbookStates(states);
    // The choice is saved only by this switch, never by an install, an update or an old switch.
    if (chosen !== before.chosen) this.settings.setRunbookRoleProvider?.(chosen);
    this.changed();
    return this.list();
  }
  /**
   * Every choice an enabled runbook offers (docs/runbooks.md, "Built-ins"):
   * the host reads only what one offers, and never which one.
   */
  offers(): Set<RunbookOffer> {
    return this.offersIn(this.scan(true), this.saved());
  }
  /** What the runbooks that are on under `saved` offer, as `enabledIn` reads what is on. */
  private offersIn(scan: Scan, saved: SavedSwitches): Set<RunbookOffer> {
    const provider = this.roleProvider(scan, {}, saved);
    return new Set(
      this.enabledIn(scan, {}, provider, saved.states).flatMap(
        ({ manifest }) => manifest.offers ?? [],
      ),
    );
  }
  /** The person's saved switches and role choice. */
  private saved(): SavedSwitches {
    return {
      states: this.settings.getRunbookStates(),
      chosen: this.settings.getRunbookRoleProvider?.(),
    };
  }
  /**
   * How runbook `id`'s roles come to serve once it is added (`update` false)
   * or updated, as its consent card says: the policy's lock first; an update
   * keeps the person's choice of it as the role provider; an add starts off,
   * since adding forgets any earlier choice.
   */
  roleActivation(id: string, update: boolean): RoleActivation {
    const locks = this.locks();
    if (Object.hasOwn(locks, id)) return locks[id] ? "policy-on" : "policy-off";
    const saved = this.saved();
    return update && saved.states[id] === true && saved.chosen === id ? "on" : "off";
  }
  /**
   * Forgets the person's choice of `id` as the role provider, as adding a
   * runbook, removing it or an update that drops its roles does: only its
   * switch, turned on again, makes its roles serve.
   */
  forgetRoleChoice(id: string): void {
    if (this.settings.getRunbookRoleProvider?.() !== id) return;
    this.settings.setRunbookRoleProvider?.(undefined);
    this.changed();
  }
  /**
   * Turn on the built-in that offers a choice a project still uses while no
   * enabled runbook offers it, as after the update that started Batched
   * pull requests off: a person already batching keeps it, quietly.
   */
  keepOffersInUse(): void {
    const offered = this.offers();
    for (const { manifest } of this.bundled) {
      const kept = (manifest.offers ?? []).some(
        (offer) => !offered.has(offer) && this.using(offer).length > 0,
      );
      if (kept) {
        this.settings.setRunbookStates({
          ...this.settings.getRunbookStates(),
          [manifest.id]: true,
        });
        this.changed();
      }
    }
  }
  /**
   * Each built-in kept off because a runbook the policy locks on replaces it,
   * by the built-in's id, with that runbook: its switch shows why and refuses
   * a change. A personal replacement counts only while personal runbooks may
   * serve, since otherwise the built-in serves in its place. `list`, `set`
   * and serving all read this one map, so a row never contradicts what serves.
   */
  private replacedByLock(
    entries: RunbookEntry[],
    personal = this.personalAllowed(),
    locks = this.locks(),
  ): Map<string, RunbookEntry> {
    const kept = new Map<string, RunbookEntry>();
    for (const entry of entries) {
      const replaced = entry.manifest.replaces;
      if (locks[entry.manifest.id] !== true || !replaced || Object.hasOwn(locks, replaced))
        continue;
      if (entry.source === "personal" && !personal) continue;
      if (!kept.has(replaced)) kept.set(replaced, entry);
    }
    return kept;
  }
  /**
   * The switches as they serve. A runbook the policy locks serves as locked,
   * and one it locks on turns off a built-in it replaces that no lock names,
   * as turning it on would. While personal runbooks may not serve - the
   * home's policy, or `personal` false for a task whose computer's policy
   * turns them off - each is off, locked on or not, and a built-in that a
   * turned-on copy replaced serves in its place, so the crew keeps that
   * guidance, unless a runbook the policy locks on replaces it too.
   */
  private servedStates(
    entries: RunbookEntry[],
    serving: CrewServing = {},
    saved: Record<string, boolean> = this.settings.getRunbookStates(),
  ): Record<string, boolean> {
    const locks = this.servingLocks(serving);
    const allowed = serving.personal !== false && this.personalAllowed();
    const states = { ...saved, ...locks };
    const kept = this.replacedByLock(entries, allowed, locks);
    for (const replaced of kept.keys()) states[replaced] = false;
    if (allowed) return states;
    const served = { ...states };
    for (const { manifest, source } of entries) {
      if (source !== "personal") continue;
      if (
        (states[manifest.id] ?? !manifest.startsOff) &&
        manifest.replaces &&
        !Object.hasOwn(locks, manifest.replaces) &&
        !kept.has(manifest.replaces)
      )
        served[manifest.replaces] = true;
    }
    for (const { manifest, source } of entries)
      if (source === "personal") served[manifest.id] = false;
    return served;
  }
  /**
   * The home's own locks with the task's computer's, the strictest of each:
   * a runbook either keeps off stays off (`strictestPolicy`'s rule for locks).
   */
  private servingLocks({ locks }: CrewServing): PolicyLocks {
    const own = this.locks();
    if (!locks) return own;
    const merged: PolicyLocks = { ...own };
    for (const [id, on] of Object.entries(locks)) merged[id] = (merged[id] ?? true) && on;
    return merged;
  }
  /** The runbooks that are on, from one scan and one read of the switches. */
  private enabled(kept = false, serving: CrewServing = {}): RunbookEntry[] {
    return this.enabledIn(this.scan(kept), serving);
  }
  /**
   * A runbook with roles is on only while it is the role provider
   * (`roleProvider`): its switch alone, or a saved switch from before it
   * declared roles, never turns it on.
   */
  private enabledIn(
    scan: Scan,
    serving: CrewServing = {},
    provider: RoleProvider = this.roleProvider(scan, serving),
    saved: Record<string, boolean> = this.settings.getRunbookStates(),
  ): RunbookEntry[] {
    const states = this.servedStates(scan.entries, serving, saved);
    return scan.entries.filter(({ manifest }) =>
      manifest.roles
        ? provider.kind === "serving" && provider.entry.manifest.id === manifest.id
        : (states[manifest.id] ?? !manifest.startsOff),
    );
  }
  private active(project?: string, kept = false, serving: CrewServing = {}): RunbookEntry[] {
    return this.activeIn(this.scan(kept), project, serving);
  }
  private activeIn(
    scan: Scan,
    project?: string,
    serving: CrewServing = {},
    provider: RoleProvider = this.roleProvider(scan, serving),
  ): RunbookEntry[] {
    return this.enabledIn(scan, serving, provider).filter(({ manifest }) =>
      inReach(manifest, project),
    );
  }
  /** The role provider (`selectRoleProvider`) for a session serving as `serving` says. */
  private roleProvider(
    scan: Scan,
    serving: CrewServing = {},
    saved: SavedSwitches = this.saved(),
  ): RoleProvider {
    return selectRoleProvider({
      entries: scan.entries,
      failed: scan.failed,
      locks: this.servingLocks(serving),
      personal: serving.personal !== false && this.personalAllowed(),
      saved,
    });
  }
  /** The role's text for its seat, read again with admission's checks (`readRole`). */
  private role(entry: RunbookEntry, side: RunbookRoleSide): string {
    return readRole(entry.dir, entry.manifest, side, runbookReference(entry.dir, entry.manifest));
  }
  /**
   * The provider's role for `side`, read now, or the provider as failed when
   * the file changed since the scan and no longer reads: the built-in rules
   * then serve, as for a provider the scan could not read.
   */
  private servedRole(
    provider: RoleProvider,
    side: RunbookRoleSide,
    project?: string,
  ): { provider: RoleProvider; role?: string } {
    if (!roleServes(provider, side, project) || provider.kind !== "serving") return { provider };
    try {
      return { provider, role: this.role(provider.entry, side) };
    } catch (error) {
      return {
        provider: {
          kind: "failed",
          id: provider.entry.manifest.id,
          name: entryName(provider.entry),
          reason: error instanceof Error ? error.message : String(error),
          locked: provider.locked,
        },
      };
    }
  }
  /**
   * The first mate's served runbook text: one line per on runbook's
   * first-mate guide, naming it and its moment, never the guide itself
   * (INF-10098, docs/runbooks.md "Serving and switches"); the first mate
   * reads a guide whole through `firstmateGuide` when its moment comes.
   */
  firstmate(): FirstmateServed {
    const scan = this.scan();
    const { provider, role } = this.servedRole(this.roleProvider(scan), "firstmate");
    const entries = this.guideEntriesIn(scan, provider, role !== undefined);
    const on = new Set(entries.map(({ manifest }) => manifest.id));
    const lines = entries.map(({ manifest }) => {
      // A read of the replaced id answers the copy only while the replaced runbook is off; with both on it answers the built-in.
      const stands =
        manifest.replaces && !on.has(manifest.replaces) ? manifest.replaces : undefined;
      // i18n-exempt: served to the first mate, a model, never shown
      return `${runbookIndexEntry(manifest)}${stands ? `in place of ${stands}, so a read of ${stands} answers it; ` : ""}${manifest.firstmateWhen ?? manifest.description}`;
    });
    const index = lines.length > 0 ? [RUNBOOK_GUIDES_LEAD, ...lines].join("\n") : "";
    const text = [role, index, roleNotice(provider)].filter(Boolean).join("\n\n");
    return {
      text,
      sha: createHash("sha256").update(text).digest("hex"),
      ...(role !== undefined ? { prefix: "rails" as const } : {}),
    };
  }
  /**
   * One on runbook's first-mate guide, whole, by the runbook's id or name,
   * or by the id of the runbook it replaces: the guide the index line names,
   * as it was served before the index. `role` is whether the turn's prompt
   * serves a first mate role, which the read keeps to, so a role switched
   * during the turn changes no guide it answers; absent, the role the
   * switches select now decides.
   */
  firstmateGuide(name: string, role?: boolean): { runbook: string; name: string; text: string } {
    const scan = this.scan();
    const provider = this.roleProvider(scan);
    const entries = this.guideEntriesIn(scan, provider, role ?? roleServes(provider, "firstmate"));
    const wanted = name.trim().toLowerCase();
    const entry =
      entries.find(({ manifest }) => manifest.id === name.trim()) ??
      entries.find(({ manifest }) => manifest.name.toLowerCase() === wanted) ??
      // The core names a built-in's guide, such as sequences, by its id; an on replacement answers for it.
      entries.find(({ manifest }) => manifest.replaces === name.trim());
    if (!entry?.manifest.firstmate)
      throw new Error(
        // i18n-exempt: answered to the first mate's read, a model, never shown
        `No runbook guide "${name}" is on. Runbook guides: ${entries.map(({ manifest }) => manifest.id).join(", ") || "none"}.`,
      );
    return {
      runbook: entry.manifest.id,
      name: entry.manifest.name,
      text: this.read(entry, entry.manifest.firstmate),
    };
  }
  /**
   * The on runbooks that have a first-mate guide, in the served order. Under
   * a first mate role (`role`), a rules built-in's guide, or its
   * replacement's, is withheld (`servesRulesGuide`), by its index line and
   * every read, its switch kept.
   */
  private guideEntriesIn(scan: Scan, provider: RoleProvider, role: boolean): RunbookEntry[] {
    return this.activeIn(scan, undefined, {}, provider).filter(
      (entry) => entry.manifest.firstmate && !(role && servesRulesGuide(entry)),
    );
  }
  /**
   * Whether a crew role serves a task with these facts, as `crew` serves its
   * conversation: the conversation's own mode (`serving.role`) once it
   * opened, else the role the switches select now. The task's brief words
   * its answer and basis sections by it.
   */
  crewRoleServes(
    facts: Pick<RunbookFacts, "project" | "reader">,
    serving: CrewServing = {},
  ): boolean {
    if (facts.reader) return false;
    if (serving.role !== undefined) return serving.role;
    const provider = this.roleProvider(this.scan(), serving);
    return this.servedRole(provider, "crew", facts.project).role !== undefined;
  }
  /** The crew sections the facts select, in runbook then manifest order. */
  crewSections(facts: RunbookFacts, serving: CrewServing = {}): string[] {
    const scan = this.scan();
    return this.sectionTexts(
      this.crewEntries(facts, serving, scan, this.roleProvider(scan, serving)),
    );
  }
  private sectionTexts(chosen: ReturnType<Runbooks["crewEntries"]>): string[] {
    return chosen.flatMap(({ entry, sections, withheld }) =>
      withheld
        ? []
        : sections.map((section) => renderAppToolMentions(this.read(entry, section.file))),
    );
  }
  /**
   * Each on runbook for the facts with the crew sections they select, in
   * runbook then manifest order. While a crew role serves the task's
   * conversation (`CrewServing.role`, else the role the switches select for
   * its project), a rules built-in's sections are `withheld`: their text is
   * not served, while their wakes and card section asks hold, as its skills
   * and switch do (`isRulesBuiltin`).
   */
  private crewEntries(
    facts: RunbookFacts,
    serving: CrewServing,
    scan: Scan,
    provider: RoleProvider,
  ): { entry: RunbookEntry; sections: ReturnType<typeof crewSectionsOf>; withheld: boolean }[] {
    const role = serving.role ?? (!facts.reader && roleServes(provider, "crew", facts.project));
    return this.activeIn(scan, facts.project, serving, provider).map((entry) => ({
      entry,
      sections: crewSectionsOf(entry.manifest).filter((section) =>
        runbookMatches(section.when, facts),
      ),
      withheld: role && isRulesBuiltin(entry),
    }));
  }
  crew(
    facts: RunbookFacts,
    /**
     * `personal` false: the task's computer's policy turns the person's own
     * runbooks off there. `locks`: the task's policy's runbook locks, which
     * hold beside the home's own.
     */
    serving: CrewServing = {},
  ): {
    text: string;
    skills: RunbookSkillFiles[];
    sha: string;
    /** The host wakes asked for by the runbooks whose crew sections the facts select. */
    wakes: string[];
    /** The card sections the selected crew sections ask for, each as the ids any one of which answers it. */
    sectionAsks: string[][];
    /** Each runbook whose text, skills or role serve, for the computer that runs the session (`sessionPolicy`). */
    served: ServedRunbook[];
    /** The crew role that replaces the built-in crew rules, when one serves this task (docs/runbooks.md, "Roles"). */
    role?: string;
  } {
    const scan = this.scan();
    const selected = this.roleProvider(scan, serving);
    // An unsafe data reader keeps the built-in rules: its fence is written in them.
    const { provider, role } = facts.reader
      ? { provider: selected, role: undefined }
      : this.servedRole(selected, "crew", facts.project);
    const chosen = this.crewEntries(facts, serving, scan, provider);
    const roleEntry =
      role !== undefined && provider.kind === "serving" ? provider.entry : undefined;
    const asks = chosen.flatMap(({ sections }) =>
      sections.flatMap((section) =>
        (section.asks ?? []).map((ask) => (typeof ask === "string" ? [ask] : ask)),
      ),
    );
    const sectionAsks = [...new Map(asks.map((ask) => [ask.join("\n"), ask])).values()];
    const wakes = chosen.flatMap(({ entry, sections }) =>
      sections.length > 0 ? (entry.manifest.wakes ?? []) : [],
    );
    const text = this.sectionTexts(chosen).join("\n\n");
    const roots = chosen.flatMap(({ entry }) =>
      entry.manifest.skills ? [this.path(entry, entry.manifest.skills)] : [],
    );
    const skills = skillFolders(roots).map(({ name, dir }) => ({ name, files: textFiles(dir) }));
    const served = chosen
      .filter(
        ({ entry, sections, withheld }) =>
          (sections.length > 0 && !withheld) || entry.manifest.skills || entry === roleEntry,
      )
      .map(({ entry }) => ({ id: entry.manifest.id, source: entry.source }));
    return {
      text,
      skills,
      sha: createHash("sha256")
        .update(JSON.stringify(role === undefined ? { text, skills } : { text, skills, role }))
        .digest("hex"),
      wakes: [...new Set(wakes)],
      sectionAsks,
      served,
      ...(role !== undefined ? { role } : {}),
    };
  }
  /**
   * A runbook's crew part, whole, for the first mate to read on request
   * (docs/runbooks.md, "Reading a runbook's crew part"): its served
   * first-mate section is only half of what the runbook says. Read by id or
   * name whether it is on or off, since a question may be about turning it on.
   */
  crewPart(name: string): RunbookCrewPart {
    const entries = this.entries;
    const wanted = name.trim().toLowerCase();
    const entry =
      entries.find(({ manifest }) => manifest.id === name.trim()) ??
      entries.find(({ manifest }) => manifest.name.toLowerCase() === wanted);
    if (!entry)
      throw new Error(
        `No runbook "${name}". Runbooks: ${entries.map(({ manifest }) => `${manifest.name} (${manifest.id})`).join(", ")}.`,
      );
    const { manifest } = entry;
    const states = this.servedStates(entries);
    return {
      id: manifest.id,
      name: manifest.name,
      enabled: states[manifest.id] ?? !manifest.startsOff,
      ...(manifest.projects ? { projects: manifest.projects } : {}),
      sections: crewSectionsOf(manifest).map((section) => ({
        ...(section.when ? { when: section.when } : {}),
        text: renderAppToolMentions(this.read(entry, section.file)),
      })),
      skills: manifest.skills
        ? skillFolders([this.path(entry, manifest.skills)]).map(({ name }) => name)
        : [],
    };
  }
  /**
   * Every host wake an enabled runbook asks for (docs/runbooks.md,
   * "Built-ins"): the host reads only what one asks, and never which one.
   */
  wakes(): Set<string> {
    return new Set(this.active().flatMap((entry) => entry.manifest.wakes ?? []));
  }
  /**
   * The card section a runbook that is on declares under this id for the
   * project (docs/runbooks.md, "Card sections"), read now, so an edited
   * runbook fills the next story; undefined when none does or its files
   * cannot be read.
   *
   * `kept` finds the runbooks in the last walk, as the offers and the naming
   * rule do: the merge card's fact strip asks for each open card's host-drawn
   * sections on every refresh, and a fresh walk of every added and personal
   * runbook for each ask was nearly all of that refresh's main-thread time
   * (INF-12193). The section's own files are still read now.
   */
  cardSection(
    id: string,
    project?: string,
    { kept = false }: { kept?: boolean } = {},
  ): (CardSectionDefinition & { rank: number }) | undefined {
    for (const [rank, entry] of this.active(project, kept).entries()) {
      if (!entry.manifest.cardSections?.some((section) => section.id === id)) continue;
      try {
        const found = readCardSections(entry.dir, entry.manifest).find(
          (section) => section.declaration.id === id,
        );
        return found && { ...found, rank };
      } catch (error) {
        console.warn(`Could not read the card sections of runbook ${entry.manifest.id}`, error);
        return undefined;
      }
    }
    return undefined;
  }
  /**
   * The reader offer a runbook that is on declares under this id for the
   * project (docs/runbooks.md, "Reader offers"), read now, so an edited
   * runbook shapes the next row; undefined when none does or its files
   * cannot be read.
   */
  readerOffer(id: string, project?: string): ReaderOfferDefinition | undefined {
    for (const entry of this.active(project)) {
      if (!entry.manifest.readerOffers?.some((offer) => offer.id === id)) continue;
      return this.offersOf(entry).find((offer) => offer.declaration.id === id);
    }
    return undefined;
  }

  /** Every reader offer id the runbooks that are on declare for the project, first declaration first. */
  readerOfferIds(project?: string): string[] {
    return [
      ...new Set(
        this.active(project).flatMap((entry) =>
          (entry.manifest.readerOffers ?? []).map((offer) => offer.id),
        ),
      ),
    ];
  }

  /**
   * A built-in runbook's reader offer whether or not it is on: a row kept
   * before offers were declared named only how it starts, and reads as the
   * built-in offer of that id (docs/saved-data-compatibility.md, "Reader offers").
   */
  builtinReaderOffer(id: string): ReaderOfferDefinition | undefined {
    for (const entry of this.bundled) {
      const found = this.offersOf(entry).find((offer) => offer.declaration.id === id);
      if (found) return found;
    }
    return undefined;
  }

  private offersOf(entry: RunbookEntry): ReaderOfferDefinition[] {
    if (!entry.manifest.readerOffers?.length) return [];
    try {
      return readReaderOffers(entry.dir, entry.manifest);
    } catch (error) {
      console.warn(`Could not read the reader offers of runbook ${entry.manifest.id}`, error);
      return [];
    }
  }

  naming(): NamingRule | null {
    return (
      this.active(undefined, true).find((entry) => entry.manifest.naming)?.manifest.naming ?? null
    );
  }
  private path(entry: RunbookEntry, file: string): string {
    return contained(entry.dir, file);
  }
  private read(entry: RunbookEntry, file: string): string {
    const text = readFileSync(this.path(entry, file), "utf8");
    if (file.endsWith(".json")) {
      const section: unknown = JSON.parse(text);
      if (typeof section !== "string") throw new Error("A runbook section must be text.");
      return section.trim();
    }
    return text.trim();
  }
}

const OFFER_NAMES: Record<RunbookOffer, string> = {
  "batched-pull-requests": "batched pull requests",
  // i18n-exempt: no project chooses a disk look, so `offerInUse` never names it
  "cleanup-look": "a look for disk space to free",
  // i18n-exempt: no project chooses the watch, so `offerInUse` never names it
  "fseventsd-watch": "the file change service watch",
};

/** Why a runbook stays on: the projects named still use what it offers. */
export function offerInUse(offer: RunbookOffer, projects: string[]): string {
  const names =
    projects.length === 1
      ? projects[0]
      : `${projects.slice(0, -1).join(", ")} and ${projects[projects.length - 1]}`;
  return `${names} still ${projects.length === 1 ? "uses" : "use"} ${OFFER_NAMES[offer]}. Choose another way for changes to go in Settings, under Projects, then turn this runbook off.`;
}

/** A runbook panel's title as its manifest names it, or its folder's name. */
function panelTitle(dir: string, folder: string): string {
  try {
    const raw = JSON.parse(readFileSync(join(contained(dir, folder), "manifest.json"), "utf8")) as {
      title?: unknown;
    };
    if (typeof raw.title === "string" && raw.title) return raw.title;
  } catch {
    // An unreadable manifest is named by its folder; the panel says why it does not show.
  }
  return basename(folder);
}

function contained(root: string, file: string): string {
  const path = resolve(root, file);
  if (
    !relative(resolve(root), path) ||
    relative(resolve(root), path).startsWith(`..${sep}`) ||
    relative(resolve(root), path) === ".."
  )
    throw new Error("Runbook files must stay inside their folder.");
  return path;
}
function textFiles(root: string, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const file = join(prefix, name);
    const stat = lstatSync(join(root, file));
    if (stat.isSymbolicLink()) throw new Error("A runbook cannot link outside its folder.");
    if (stat.isDirectory()) Object.assign(files, textFiles(root, file));
    else if (stat.isFile()) {
      const full = join(root, file);
      if (extname(name).toLowerCase() === ".md") {
        const rendered = renderAppToolMentions(readFileSync(full, "utf8"));
        files[file] = Buffer.from(rendered, "utf8").toString("base64");
      } else {
        files[file] = readFileSync(full).toString("base64");
      }
    }
  }
  return files;
}

/** The third skill root is materialized on the computer actually opening the session. */
export async function stageRunbookSkills(
  skills: readonly RunbookSkillFiles[],
  root: string,
): Promise<{ name: string; dir: string }[]> {
  await rm(root, { recursive: true, force: true });
  const result: { name: string; dir: string }[] = [];
  for (const skill of skills) {
    const dir = contained(root, skill.name);
    for (const [file, content] of Object.entries(skill.files)) {
      const path = contained(dir, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, Buffer.from(content, "base64"));
    }
    result.push({ name: skill.name, dir });
  }
  return result;
}
