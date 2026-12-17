import type { MergeWay, MergeWays } from "@shared/batches";
import type { MergeMethod } from "@shared/mergeReview";
import {
  type Forge,
  type ForgeChange,
  ForgeError,
  ForgeMergeCommitRefused,
  type ForgeRuleset,
} from "./forge";

/**
 * The merges a project allows once the rules of the branch a merge lands
 * on are counted (docs/forge.md, "Batches of your own"): a rule set that
 * lists merge methods allows only those, and a linear history refuses a
 * merge commit. Read from the host's own answers; nothing is assumed allowed.
 */
export function waysUnderRules(allowed: MergeWays, rules: readonly ForgeRuleset[]): MergeWays {
  let ways = { ...allowed };
  for (const set of rules) {
    if (set.mergeMethods) {
      const methods = new Set(set.mergeMethods);
      ways = {
        squash: ways.squash && methods.has("squash"),
        rebase: ways.rebase && methods.has("rebase"),
        merge: ways.merge && methods.has("merge"),
      };
    }
    if (set.rules.includes("required_linear_history")) ways = { ...ways, merge: false };
  }
  return ways;
}

/**
 * The merge a merge card's click sends for one change (docs/forge.md, "A
 * requested merge"), read from where the project lives right before it goes
 * out, for the branch the change lands on, and picked by the project's merge
 * method (`changeMergeWay`). Undefined for a host with no merges of its own
 * to read, such as a plain push to the default branch. Throws a refusal,
 * with nothing sent, naming the project's settings when it allows none.
 */
export async function wayToSend(
  forge: Pick<Forge, "mergeWays" | "place" | "label">,
  change: ForgeChange,
  method: MergeMethod,
): Promise<MergeWay | undefined> {
  if (!forge.mergeWays) return undefined;
  const way = changeMergeWay(await forge.mergeWays(change.base), method);
  if (way) return way;
  throw new ForgeError(
    "refused",
    `this project's settings${forge.place ? ` on ${forge.place}` : ""} allow none of a squash, a rebase merge or a merge commit, so ${forge.label(change)} was not sent; allow one of them there, then merge again`,
    true,
  );
}

/**
 * Sends one change's merge through `send` with the way `wayToSend` picks,
 * and answers the way that went out. When the host refuses a merge commit
 * itself, by a rule the app could not read beforehand, nothing merged, so
 * the next merge the project allows goes out once; with none, the host's
 * refusal stands. A merge past the rules never comes here: it sends only
 * its saved method.
 */
export async function sendMerge<T>(
  forge: Pick<Forge, "mergeWays" | "place" | "label">,
  change: ForgeChange,
  method: MergeMethod,
  send: (way: MergeWay | undefined) => Promise<T>,
): Promise<{ way: MergeWay | undefined; sent: T }> {
  const way = await wayToSend(forge, change, method);
  try {
    return { way, sent: await send(way) };
  } catch (caught) {
    if (!(caught instanceof ForgeMergeCommitRefused) || way !== "merge" || !forge.mergeWays)
      throw caught;
    const next = changeMergeWay({ ...(await forge.mergeWays(change.base)), merge: false }, method);
    if (!next) throw caught;
    return { way: next, sent: await send(next) };
  }
}

/**
 * The merge one change's own pull request takes: the project's merge method
 * where it is allowed, a squash first and then a rebase merge and a merge
 * commit, or for `merge` a merge commit first and then a squash and a rebase
 * merge. Unlike a batch of one (`mergeWayFor`), a squash comes before a
 * rebase merge.
 */
export function changeMergeWay(ways: MergeWays, method: MergeMethod): MergeWay | undefined {
  if (method === "merge" && ways.merge) return "merge";
  if (ways.squash) return "squash";
  if (ways.rebase) return "rebase";
  if (ways.merge) return "merge";
  return undefined;
}

export function preferredMethodWords(
  method: MergeMethod,
  way: MergeWay | undefined,
): string | undefined {
  if (method !== "merge" || !way || way === "merge") return undefined;
  // i18n-exempt: served to the first mate or crewmate in the merge answer, stays English
  return `It merged as ${way === "squash" ? "a squash" : "a rebase merge"}: the project allows no merge commit.`;
}

/**
 * What a merge past the branch rules cannot skip on `branch`: the
 * repository's own merge buttons, and a classic protection's linear history.
 */
export interface SkipLimits {
  branch: string;
  buttons: MergeWays | undefined;
  linearHistory: boolean;
}

export async function skipLimits(
  forge: Pick<Forge, "mergeButtons" | "linearHistory">,
  branch: string,
): Promise<SkipLimits> {
  const [buttons, linearHistory] = await Promise.all([
    forge.mergeButtons?.(),
    forge.linearHistory?.(branch),
  ]);
  return { branch, buttons, linearHistory: linearHistory === true };
}

/**
 * Why a merge past the branch rules cannot send `method`: a limit it cannot
 * skip (`SkipLimits`), or a holding rule set that lists its merge methods
 * without it; undefined when all allow it.
 */
export function skipMethodRefusal(
  method: MergeMethod,
  place: string,
  limits: SkipLimits,
  holding: readonly ForgeRuleset[],
): string | undefined {
  // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
  const words = method === "merge" ? "merge commit" : "squash merge";
  if (limits.buttons && !limits.buttons[method])
    // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
    return `the repository's settings on ${place} allow no ${words}, the method this project's merges use.`;
  if (method === "merge" && limits.linearHistory)
    // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
    return `the classic protection of ${limits.branch} on ${place} requires a linear history, which a merge commit breaks and no merge past the rules skips.`;
  const refusing = holding.find((set) => set.mergeMethods && !set.mergeMethods.includes(method));
  if (!refusing) return undefined;
  // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
  return `the rule set ${refusing.name} allows no ${words}, the method this project's merges use.`;
}
