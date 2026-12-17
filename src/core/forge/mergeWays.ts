import type { MergeWay, MergeWays } from "@shared/batches";
import type { MergeMethod } from "@shared/mergeReview";
import { type Forge, type ForgeChange, ForgeError, type ForgeRuleset } from "./forge";

/**
 * The merges a project allows once its default branch's rules are counted
 * (docs/forge.md, "Batches of your own"): a rule set that lists merge
 * methods allows only those, and a linear history refuses a merge commit.
 * Read from the host's own answers; nothing is assumed allowed.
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

/**
 * The sentence a merge's answer adds when the project merges with merge
 * commits but its settings allowed none, so the change merged as `way`;
 * undefined otherwise.
 */
export function preferredMethodWords(
  method: MergeMethod,
  way: MergeWay | undefined,
): string | undefined {
  if (method !== "merge" || !way || way === "merge") return undefined;
  // i18n-exempt: served to the first mate or crewmate in the merge answer, stays English
  return `It merged as ${way === "squash" ? "a squash" : "a rebase merge"}: the project allows no merge commit.`;
}

/**
 * Why a merge past the branch rules cannot send `method`: the repository's
 * own merge buttons, which no bypass skips, or a holding rule set that lists
 * its merge methods without it; undefined when both allow it.
 */
export function skipMethodRefusal(
  method: MergeMethod,
  place: string,
  buttons: MergeWays | undefined,
  holding: readonly ForgeRuleset[],
): string | undefined {
  // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
  const words = method === "merge" ? "merge commit" : "squash merge";
  if (buttons && !buttons[method])
    // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
    return `the repository's settings on ${place} allow no ${words}, the method this project's merges use.`;
  const refusing = holding.find((set) => set.mergeMethods && !set.mergeMethods.includes(method));
  if (!refusing) return undefined;
  // i18n-exempt: served to the first mate in the rule-bypass answer, stays English
  return `the rule set ${refusing.name} allows no ${words}, the method this project's merges use.`;
}
