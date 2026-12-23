import { basename } from "node:path";
import type { PolicyLocks } from "@shared/managedPolicy";
import { runbookName } from "@shared/runbookWords";
import {
  crewSectionsOf,
  type RunbookFacts,
  type RunbookManifest,
  type RunbookOffer,
  type RunbookRoleSide,
  type RunbookView,
  roleSidesOf,
  runbookIdSchema,
  runbookManifestSchema,
  runbookMatches,
  runbookRolesSchema,
} from "../../shared/runbooks";
import { BUILTIN_RUNBOOK_CLASS } from "./runbookRoles";

/**
 * Which runbooks are on, decided from one scan, the policy and the person's
 * saved switches (docs/runbooks.md, "Serving and switches" and "Roles"):
 * the switches as they serve, the role provider, and what a role runbook's
 * row and consent card say of it. The runbooks service (`runbooks.ts`)
 * reads the folders and the settings and answers every read from one
 * `selectRunbooks` result.
 */

/** A runbook a scan read: its manifest, its folder and where it was found. */
export type RunbookEntry = {
  manifest: RunbookManifest;
  dir: string;
  source: "builtin" | "installed" | "personal";
};

/** How a runbook is named on rows and in refusals. */
export const entryName = ({ manifest, source }: RunbookEntry): string =>
  runbookName({ id: manifest.id, name: manifest.name, description: manifest.description, source });

/**
 * A runbook folder a scan could not read, by its id: the name its row and
 * the first mate's notice give, the reason, where it was found, and whether
 * its manifest, read through the folder's plain-file checks, declares roles.
 * A scan keeps one only when no folder read before it gave a runbook that
 * id, and it holds that id as `idHeldBy` says.
 */
export type FailedRunbook = {
  name: string;
  reason: string;
  source: "installed" | "personal";
  roles: boolean;
};

/**
 * Whether the unreadable runbook `failure` holds its id against a readable
 * runbook with that id, which declares roles when `roles` is true: it does
 * when either declares roles or the id is the person's role choice
 * (`chosen`), since the role choice never serves a runbook whose id failed
 * (`selectRoleProvider`, `pinnedProvider`), so such a copy could be turned
 * on while serving nothing, or serve under the chosen runbook's switch, and,
 * once the first is repaired, hand that choice to a runbook whose own row
 * was never turned on. A manifest that cannot be read cannot say it
 * declares roles, so then the choice alone holds the id. A copy without
 * roles behind any other failure without roles still serves.
 */
export const idHeldBy = (
  failure: FailedRunbook | undefined,
  roles: boolean,
  chosen: boolean,
): boolean => failure !== undefined && (failure.roles || roles || chosen);

/**
 * none: the built-in rules serve. serving: `entry`'s roles serve. held: the
 * policy keeps several role runbooks on, so the built-in rules serve and
 * each row names the others. failed: the chosen or locked provider cannot
 * be read, so the built-in rules serve and no other runbook takes its place.
 * `locked` says the policy, not the person, made it the provider.
 */
export type RoleProvider =
  | { kind: "none" }
  | { kind: "serving"; entry: RunbookEntry; locked: boolean }
  | { kind: "held"; members: { id: string; name: string }[] }
  | { kind: "failed"; id: string; name: string; reason: string; locked: boolean };

/** How an added or updated runbook's roles come to serve (`roleActivation`). */
export type RoleActivation = "off" | "on" | "policy-on" | "policy-off" | "policy-held";
/** The person's saved switches and their choice of role provider. */
export type SavedSwitches = { states: Record<string, boolean>; chosen: string | undefined };

/** A role provider as a session was admitted under it: its runbook's id and the folder that runbook was read from. */
export type RoleSource = { id: string; dir: string };

/**
 * The role selection a session was admitted under, which its later reads
 * keep to until its next idle turn or conversation: the role provider whose
 * runbook was on, if any, and whether its role replaced the seat's built-in
 * rules.
 */
export type RolePin = { provider?: RoleSource; role: boolean };

export type SelectionInput = {
  entries: readonly RunbookEntry[];
  failed: ReadonlyMap<string, FailedRunbook>;
  /** The locks that hold here (`mergedLocks`). */
  locks: PolicyLocks;
  /** Whether the person's own runbooks may serve here. */
  personal: boolean;
  saved: SavedSwitches;
  /** The selection a session was admitted under; absent, the one the switches make now. */
  pin?: RolePin;
};

/**
 * What serves: the switches as they serve, each built-in a runbook the
 * policy locks on keeps off by the runbook that replaces it, the role
 * provider, and the runbooks that are on, in scan order.
 */
export type Selection = {
  states: Record<string, boolean>;
  replaced: Map<string, RunbookEntry>;
  provider: RoleProvider;
  enabled: RunbookEntry[];
};

export function selectRunbooks(input: SelectionInput): Selection {
  const replaced = replacedByLock(input.entries, input.personal, input.locks);
  const states = servedStates(input, replaced);
  const provider = input.pin ? pinnedProvider(input, input.pin) : selectRoleProvider(input);
  const enabled = enabledUnder(input.entries, states, provider, input.pin?.provider);
  return { states, replaced, provider, enabled };
}

/**
 * The selection with its provider failed for `reason`, as when its role
 * file changed since the scan and no longer reads: the built-in rules serve
 * and its runbook is off, as for a provider the scan could not read.
 */
export function withProviderFailed(selection: Selection, reason: string): Selection {
  const { provider } = selection;
  if (provider.kind !== "serving") return selection;
  return {
    ...selection,
    provider: {
      kind: "failed",
      id: provider.entry.manifest.id,
      name: entryName(provider.entry),
      reason,
      locked: provider.locked,
    },
    enabled: selection.enabled.filter((entry) => entry !== provider.entry),
  };
}

/** The pin a session takes from `selection`: its provider, and whether its role replaced the seat's rules. */
export function pinOf(selection: Selection, role: boolean): RolePin {
  const { provider } = selection;
  return provider.kind === "serving"
    ? { provider: { id: provider.entry.manifest.id, dir: provider.entry.dir }, role }
    : { role };
}

/**
 * The home's own locks with a task's computer's, the strictest of each: a
 * runbook either keeps off stays off (`strictestPolicy`'s rule for locks).
 */
export function mergedLocks(own: PolicyLocks, task: PolicyLocks | undefined): PolicyLocks {
  if (!task) return own;
  const merged: PolicyLocks = { ...own };
  for (const [id, on] of Object.entries(task)) merged[id] = (merged[id] ?? true) && on;
  return merged;
}

const permitted = (source: RunbookEntry["source"], personal: boolean) =>
  source !== "personal" || personal;

/**
 * Each built-in kept off because a runbook the policy locks on replaces it,
 * by the built-in's id, with that runbook: its switch shows why and refuses
 * a change. A personal replacement counts only while personal runbooks may
 * serve, since otherwise the built-in serves in its place.
 */
function replacedByLock(
  entries: readonly RunbookEntry[],
  personal: boolean,
  locks: PolicyLocks,
): Map<string, RunbookEntry> {
  const kept = new Map<string, RunbookEntry>();
  for (const entry of entries) {
    const replaced = entry.manifest.replaces;
    if (locks[entry.manifest.id] !== true || !replaced || Object.hasOwn(locks, replaced)) continue;
    if (!permitted(entry.source, personal)) continue;
    if (!kept.has(replaced)) kept.set(replaced, entry);
  }
  return kept;
}

/**
 * The switches as they serve. A runbook the policy locks serves as locked,
 * and one it locks on turns off a built-in it replaces that no lock names,
 * as turning it on would. While personal runbooks may not serve each is
 * off, locked on or not, and a built-in that a turned-on copy replaced
 * serves in its place, so the crew keeps that guidance, unless a runbook
 * the policy locks on replaces it too.
 */
function servedStates(
  { entries, locks, personal, saved }: SelectionInput,
  replaced: Map<string, RunbookEntry>,
): Record<string, boolean> {
  const states = { ...saved.states, ...locks };
  for (const id of replaced.keys()) states[id] = false;
  if (personal) return states;
  const served = { ...states };
  for (const { manifest, source } of entries) {
    if (source !== "personal") continue;
    if (
      (states[manifest.id] ?? !manifest.startsOff) &&
      manifest.replaces &&
      !Object.hasOwn(locks, manifest.replaces) &&
      !replaced.has(manifest.replaces)
    )
      served[manifest.replaces] = true;
  }
  for (const { manifest, source } of entries)
    if (source === "personal") served[manifest.id] = false;
  return served;
}

/**
 * The runbooks that are on: a runbook with roles only while it is the role
 * provider, so its switch alone, or a saved switch from before it declared
 * roles, never turns it on; any other as its served switch says. Under a
 * session's pin, a runbook with the pinned provider's id read from another
 * folder stays off, roles or not, so its guide, sections and wakes never
 * reach a session admitted under the pinned folder's runbook.
 */
function enabledUnder(
  entries: readonly RunbookEntry[],
  states: Record<string, boolean>,
  provider: RoleProvider,
  pinned: RoleSource | undefined,
): RunbookEntry[] {
  return entries.filter(({ manifest, dir }) => {
    if (pinned && manifest.id === pinned.id && dir !== pinned.dir) return false;
    return manifest.roles
      ? provider.kind === "serving" && provider.entry.manifest.id === manifest.id
      : (states[manifest.id] ?? !manifest.startsOff);
  });
}

/**
 * The role provider: the policy's locks first, then the person's choice,
 * which counts only while that runbook's switch is on, it may serve here,
 * and the policy does not keep it off. A failed provider leaves the built-in
 * rules serving and promotes no other runbook. Only a runbook that declares
 * roles, or the one the person chose, can be a failed provider: any other
 * unreadable runbook is only a broken row.
 */
function selectRoleProvider({
  entries,
  failed,
  locks,
  personal,
  saved,
}: SelectionInput): RoleProvider {
  const locked = entries.filter(
    ({ manifest, source }) =>
      manifest.roles &&
      locks[manifest.id] === true &&
      permitted(source, personal) &&
      !failed.has(manifest.id),
  );
  const lockedFailed = [...failed].filter(
    ([id, book]) => book.roles && locks[id] === true && permitted(book.source, personal),
  );
  if (locked.length + lockedFailed.length > 1)
    return {
      kind: "held",
      members: [
        ...locked.map((entry) => ({ id: entry.manifest.id, name: entryName(entry) })),
        ...lockedFailed.map(([id, { name }]) => ({ id, name })),
      ],
    };
  const [only] = locked;
  if (only) return { kind: "serving", entry: only, locked: true };
  const [failedLock] = lockedFailed;
  if (failedLock) {
    const [id, { name, reason }] = failedLock;
    return { kind: "failed", id, name, reason, locked: true };
  }
  const { chosen, states } = saved;
  if (!chosen || locks[chosen] === false || states[chosen] !== true) return { kind: "none" };
  const book = failed.get(chosen);
  if (book)
    return permitted(book.source, personal)
      ? { kind: "failed", id: chosen, name: book.name, reason: book.reason, locked: false }
      : { kind: "none" };
  const entry = entries.find(({ manifest }) => manifest.id === chosen && manifest.roles);
  return entry && permitted(entry.source, personal)
    ? { kind: "serving", entry, locked: false }
    : { kind: "none" };
}

/**
 * The provider a session was admitted under (`pin`), while the scan and the
 * policy still let it serve: the runbook with its id still reads from the
 * folder it was admitted from, the policy does not keep it off, and a
 * personal one may still serve. A provider gone or kept off since serves
 * nothing, and no other takes its place before the session's next idle turn
 * or conversation, another folder's runbook with its id included.
 */
function pinnedProvider(
  { entries, failed, locks, personal }: SelectionInput,
  pin: RolePin,
): RoleProvider {
  const source = pin.provider;
  if (!source || failed.has(source.id) || locks[source.id] === false) return { kind: "none" };
  const { id, dir } = source;
  const entry = entries.find(
    ({ manifest, dir: read }) => manifest.id === id && read === dir && manifest.roles,
  );
  return entry && permitted(entry.source, personal)
    ? { kind: "serving", entry, locked: locks[id] === true }
    : { kind: "none" };
}

/** Whether a runbook serves a task in `project`: one naming projects serves only those. */
export function inReach(manifest: RunbookManifest, project: string | undefined): boolean {
  return !manifest.projects || (project !== undefined && manifest.projects.includes(project));
}

/** Whether the provider's role replaces `side`'s built-in rules, for a task in `project` on the crew side. */
export function roleServes(
  provider: RoleProvider,
  side: RunbookRoleSide,
  project?: string,
): boolean {
  if (provider.kind !== "serving" || provider.entry.manifest.roles?.[side] === undefined)
    return false;
  return side === "firstmate" || inReach(provider.entry.manifest, project);
}

const isRulesId = (id: string | undefined): boolean =>
  id !== undefined &&
  Object.hasOwn(BUILTIN_RUNBOOK_CLASS, id) &&
  BUILTIN_RUNBOOK_CLASS[id as keyof typeof BUILTIN_RUNBOOK_CLASS] === "rules";

/**
 * A rules built-in (`BUILTIN_RUNBOOK_CLASS`), whose crew sections a crew
 * role withholds. A runbook serving in place of one keeps its crew
 * sections: they are its author's own workflow, not the built-in rules.
 */
export function isRulesBuiltin(entry: RunbookEntry): boolean {
  return entry.source === "builtin" && isRulesId(entry.manifest.id);
}

/**
 * A runbook whose first-mate guide a first mate role withholds: a rules
 * built-in, or the runbook serving in place of one, whose guide is the
 * workflow guide the role replaces.
 */
export function servesRulesGuide(entry: RunbookEntry): boolean {
  return isRulesId(entry.source === "builtin" ? entry.manifest.id : entry.manifest.replaces);
}

/**
 * The names of the other runbooks whose roles keep runbook `id`'s from
 * serving: the one serving, those the policy keeps on together, or an
 * unreadable one the policy keeps on. The person's own unreadable choice
 * holds nothing: choosing another replaces it. `locked` counts only the
 * runbooks the policy keeps on, which no choice of the person's displaces.
 */
export function heldBy(provider: RoleProvider, id: string, locked = false): string[] {
  if (provider.kind === "serving")
    return provider.entry.manifest.id === id || (locked && !provider.locked)
      ? []
      : [entryName(provider.entry)];
  if (provider.kind === "held")
    return provider.members.filter((member) => member.id !== id).map(({ name }) => name);
  if (provider.kind === "failed" && provider.locked && provider.id !== id) return [provider.name];
  return [];
}

/** Whether a role runbook's switch reads on: as the policy locks it, else on and the person's choice. */
export function roleSwitchOn(
  manifest: RunbookManifest,
  locks: PolicyLocks,
  saved: SavedSwitches,
): boolean {
  return Object.hasOwn(locks, manifest.id)
    ? locks[manifest.id] === true
    : saved.states[manifest.id] === true && saved.chosen === manifest.id;
}

/** A role runbook's row (`RunbookView.roles`). */
export function roleView(
  entry: RunbookEntry,
  provider: RoleProvider,
  locks: PolicyLocks,
  saved: SavedSwitches,
): NonNullable<RunbookView["roles"]> {
  const { manifest } = entry;
  const sides = roleSidesOf(manifest);
  if (provider.kind === "serving" && provider.entry === entry) return { sides, state: "serving" };
  const others = roleSwitchOn(manifest, locks, saved) ? heldBy(provider, manifest.id) : [];
  return others.length > 0 ? { sides, state: "held", heldBy: others } : { sides, state: "off" };
}

/**
 * How runbook `id`'s roles come to serve once it is added (`update` false)
 * or updated, as its consent card says: never while the policy keeps it
 * off, nor while the policy keeps another runbook with roles on
 * (`provider`, the selection before the add); then as the policy keeps it
 * on; else an update keeps the person's choice of it and an add starts off,
 * since adding forgets any earlier choice.
 */
export function roleActivation(
  provider: RoleProvider,
  locks: PolicyLocks,
  saved: SavedSwitches,
  id: string,
  update: boolean,
): RoleActivation {
  if (locks[id] === false) return "policy-off";
  if (heldBy(provider, id, true).length > 0) return "policy-held";
  if (Object.hasOwn(locks, id)) return "policy-on";
  return update && saved.states[id] === true && saved.chosen === id ? "on" : "off";
}

/**
 * An unreadable runbook folder's id and failure record, from the manifest
 * its plain-file checks let through, `undefined` when they did not. An added
 * runbook's id is its folder's name, as its record's is; a personal one's is
 * its manifest's, else its folder's name. Only a runbook declaring roles is
 * named by its manifest's name and sides; any other keeps its folder's name,
 * as every unreadable row did before roles.
 */
export function failedRunbook(
  json: unknown,
  dir: string,
  source: FailedRunbook["source"],
  reason: string,
): { id: string; book: FailedRunbook; row: Pick<RunbookView, "name" | "roles"> } {
  const raw: { id?: unknown; name?: unknown; roles?: unknown } =
    json !== null && typeof json === "object" ? json : {};
  const id =
    source === "personal"
      ? (runbookIdSchema.safeParse(raw.id).data ?? basename(dir))
      : basename(dir);
  const roles = raw.roles !== undefined;
  const named = runbookManifestSchema.shape.name.safeParse(raw.name).data?.trim();
  const name = roles && named ? named : roles ? id : basename(dir);
  const parsed = runbookRolesSchema.safeParse(raw.roles);
  const sides = parsed.success ? roleSidesOf({ roles: parsed.data }) : [];
  return {
    id,
    book: { name, reason, source, roles },
    row: { name, ...(sides.length > 0 ? { roles: { sides, state: "failed" as const } } : {}) },
  };
}

/** The first mate's line while the runbook `name`'s roles cannot be read, for `reason`. */
export function failedRoleNotice(name: string, reason: string): string {
  // i18n-exempt: served to the first mate, a model, never shown
  return `The roles of the runbook ${name} are not served (${reason}), so your built-in rules serve until it is repaired or turned off.`;
}

/** The one line the first mate's served text carries while the built-in rules serve in a role's place. */
export function roleNotice(provider: RoleProvider): string | undefined {
  if (provider.kind === "failed") return failedRoleNotice(provider.name, provider.reason);
  if (provider.kind === "held")
    // i18n-exempt: served to the first mate, a model, never shown
    return `The policy keeps several runbooks with roles on (${provider.members.map(({ name }) => name).join(", ")}), so none of their roles serve and your built-in rules serve.`;
  return undefined;
}

/** Every choice the runbooks that are on offer. */
export function offered({ enabled }: Selection): Set<RunbookOffer> {
  return new Set(enabled.flatMap(({ manifest }) => manifest.offers ?? []));
}

/**
 * The on runbooks that have a first-mate guide, in the served order. Under
 * a first mate role (`role`), a rules built-in's guide, or its
 * replacement's, is withheld (`servesRulesGuide`), by its index line and
 * every read, its switch kept.
 */
export function guideEntries({ enabled }: Selection, role: boolean): RunbookEntry[] {
  return enabled.filter(
    (entry) =>
      entry.manifest.firstmate &&
      inReach(entry.manifest, undefined) &&
      !(role && servesRulesGuide(entry)),
  );
}

/**
 * Whether a crew role replaces the built-in crew rules for a task with these
 * facts: as its conversation was admitted (`pin`), else as the selection's
 * provider serves its project; never for an unsafe data reader.
 */
export function crewRoleOn(
  facts: Pick<RunbookFacts, "project" | "reader">,
  { provider }: Selection,
  pin: RolePin | undefined,
): boolean {
  if (facts.reader) return false;
  return pin ? pin.role : roleServes(provider, "crew", facts.project);
}

/** An on runbook for a crew task, the crew sections its facts select, and whether a crew role withholds them. */
export type CrewEntry = {
  entry: RunbookEntry;
  sections: ReturnType<typeof crewSectionsOf>;
  withheld: boolean;
};

/**
 * Each on runbook for the facts with the crew sections they select, in
 * runbook then manifest order. While a crew role serves (`role`), a rules
 * built-in's sections are `withheld`: their text is not served, while their
 * wakes and card section asks hold, as its skills and switch do
 * (`isRulesBuiltin`).
 */
export function crewEntries(
  facts: RunbookFacts,
  { enabled }: Selection,
  role: boolean,
): CrewEntry[] {
  return enabled
    .filter(({ manifest }) => inReach(manifest, facts.project))
    .map((entry) => ({
      entry,
      sections: crewSectionsOf(entry.manifest).filter((section) =>
        runbookMatches(section.when, facts),
      ),
      withheld: role && isRulesBuiltin(entry),
    }));
}

/**
 * Whether a runbook's switch reads on in its row, under the switches as they
 * serve (`Selection.states`): a role runbook's as `roleSwitchOn`, any other
 * as its state, else on unless it starts off.
 */
export function switchOn(
  manifest: RunbookManifest,
  locks: PolicyLocks,
  saved: SavedSwitches,
): boolean {
  return manifest.roles
    ? roleSwitchOn(manifest, locks, saved)
    : (saved.states[manifest.id] ?? !manifest.startsOff);
}

/**
 * The switches and role choice after the person turns `manifest`'s switch
 * to `enabled`, among the runbooks a scan admitted (`entries`): turning one
 * on turns off the runbook it replaces, and a role runbook's switch is the
 * choice of it as the role provider.
 */
export function switched(
  before: SavedSwitches,
  manifest: RunbookManifest,
  enabled: boolean,
  entries: readonly RunbookEntry[],
): SavedSwitches {
  const states = { ...before.states, [manifest.id]: enabled };
  if (enabled && manifest.replaces) states[manifest.replaces] = false;
  // The choice moves only from a provider that is not serving (`heldBy`), as
  // one that cannot be read; its switch goes off with it, so a runbook without
  // roles that later reads under its id is never on by that switch. A runbook
  // without roles that already reads there, as one edited to drop its roles,
  // keeps the switch the person gave it.
  const previous = before.chosen;
  if (
    enabled &&
    manifest.roles &&
    previous &&
    previous !== manifest.id &&
    !entries.some((entry) => entry.manifest.id === previous && !entry.manifest.roles)
  )
    states[previous] = false;
  const chosen = !manifest.roles
    ? before.chosen
    : enabled
      ? manifest.id
      : before.chosen === manifest.id
        ? undefined
        : before.chosen;
  return { states, chosen };
}
