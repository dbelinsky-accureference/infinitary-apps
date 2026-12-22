import { basename } from "node:path";
import type { PolicyLocks } from "@shared/managedPolicy";
import { runbookName } from "@shared/runbookWords";
import {
  type RunbookManifest,
  type RunbookRoleSide,
  type RunbookView,
  roleSidesOf,
  runbookIdSchema,
  runbookManifestSchema,
  runbookRolesSchema,
} from "../../shared/runbooks";
import { BUILTIN_RUNBOOK_CLASS } from "./runbookRoles";

/**
 * Which runbook's roles replace the built-in rules (docs/runbooks.md,
 * "Roles"), decided from one scan, the policy and the person's saved
 * switches, and what a role runbook's row says of it. The runbooks service
 * (`runbooks.ts`) reads the folders and serves what this decides.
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
 */
export type FailedRunbook = {
  name: string;
  reason: string;
  source: "installed" | "personal";
  roles: boolean;
};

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

/** How an added or updated runbook's roles come to serve (`Runbooks.roleActivation`). */
export type RoleActivation = "off" | "on" | "policy-on" | "policy-off";
/** The person's saved switches and their choice of role provider. */
export type SavedSwitches = { states: Record<string, boolean>; chosen: string | undefined };

/**
 * The role provider: the policy's locks first, then the person's choice,
 * which counts only while that runbook's switch is on, it may serve here,
 * and the policy does not keep it off. A failed provider leaves the built-in
 * rules serving and promotes no other runbook. Only a runbook that declares
 * roles, or the one the person chose, can be a failed provider: any other
 * unreadable runbook is only a broken row.
 */
export function selectRoleProvider(input: {
  entries: readonly RunbookEntry[];
  failed: ReadonlyMap<string, FailedRunbook>;
  locks: PolicyLocks;
  /** Whether the person's own runbooks may serve here. */
  personal: boolean;
  saved: SavedSwitches;
}): RoleProvider {
  const { entries, failed, locks, personal, saved } = input;
  const permitted = (source: RunbookEntry["source"]) => source !== "personal" || personal;
  const locked = entries.filter(
    (entry) => entry.manifest.roles && locks[entry.manifest.id] === true && permitted(entry.source),
  );
  const lockedFailed = [...failed].filter(
    ([id, book]) => book.roles && locks[id] === true && permitted(book.source),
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
    return permitted(book.source)
      ? { kind: "failed", id: chosen, name: book.name, reason: book.reason, locked: false }
      : { kind: "none" };
  const entry = entries.find(({ manifest }) => manifest.id === chosen && manifest.roles);
  return entry && permitted(entry.source)
    ? { kind: "serving", entry, locked: false }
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
 * holds nothing: choosing another replaces it.
 */
export function heldBy(provider: RoleProvider, id: string): string[] {
  if (provider.kind === "serving")
    return provider.entry.manifest.id === id ? [] : [entryName(provider.entry)];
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
