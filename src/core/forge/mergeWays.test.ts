import { keepsCommits, type MergeWays, mergeWayFor } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { type ForgeChange, ForgeError, type ForgeRuleset } from "./forge";
import { changeMergeWay, preferredMethodWords, waysUnderRules, wayToSend } from "./mergeWays";

// Intent: the captain's approved plan for batches of their own, piece 1: "the merge-way
// choice from host facts". A batch keeps one commit for each change, so the merges a
// project allows are read from its settings and its default branch's rules, never assumed.

/** GitHub's default for a new project: every merge button on. */
const EVERY_WAY: MergeWays = { squash: true, rebase: true, merge: true };

/** A rule set as GitHub answers it for the default branch, with this sign-in unable to skip it. */
const ruleSet = (fields: Partial<ForgeRuleset>): ForgeRuleset => ({
  id: 4410,
  name: "Protect main",
  bypass: "never",
  rules: [],
  ...fields,
});

describe("the merges a project allows under its default branch's rules", () => {
  it("leaves the project's own settings as they are where no rule narrows them", () => {
    expect(waysUnderRules(EVERY_WAY, [])).toEqual(EVERY_WAY);
    expect(
      waysUnderRules(EVERY_WAY, [ruleSet({ rules: ["deletion", "non_fast_forward"] })]),
    ).toEqual(EVERY_WAY);
  });

  it("allows only the methods a rule set lists", () => {
    const ways = waysUnderRules(EVERY_WAY, [
      ruleSet({ rules: ["pull_request"], mergeMethods: ["squash", "rebase"] }),
    ]);
    expect(ways).toEqual({ squash: true, rebase: true, merge: false });
    expect(mergeWayFor(ways, 3)).toBe("rebase");
  });

  it("refuses a merge commit under a linear history, so a batch of several merges by rebase", () => {
    const ways = waysUnderRules(EVERY_WAY, [ruleSet({ rules: ["required_linear_history"] })]);
    expect(ways).toEqual({ squash: true, rebase: true, merge: false });
    expect(mergeWayFor(ways, 2)).toBe("rebase");
  });

  it("never allows what the project's own settings turn off, whatever a rule lists", () => {
    const squashOnly: MergeWays = { squash: true, rebase: false, merge: false };
    const ways = waysUnderRules(squashOnly, [
      ruleSet({ rules: ["pull_request"], mergeMethods: ["squash", "rebase", "merge"] }),
    ]);
    expect(ways).toEqual(squashOnly);
    expect(keepsCommits(ways)).toBe(false);
  });

  it("counts every rule set that holds the branch: what one allows another may refuse", () => {
    const ways = waysUnderRules(EVERY_WAY, [
      ruleSet({ rules: ["pull_request"], mergeMethods: ["rebase", "merge"] }),
      ruleSet({ id: 4411, name: "Linear history", rules: ["required_linear_history"] }),
    ]);
    expect(ways).toEqual({ squash: false, rebase: true, merge: false });
    // A batch of one takes the rebase merge it would take with a squash allowed too.
    expect(mergeWayFor(ways, 1)).toBe("rebase");
  });

  it("leaves no way for a batch of several where the rules allow a squash alone", () => {
    const ways = waysUnderRules(EVERY_WAY, [
      ruleSet({ rules: ["pull_request"], mergeMethods: ["squash"] }),
    ]);
    expect(keepsCommits(ways)).toBe(false);
    expect(mergeWayFor(ways, 2)).toBeUndefined();
  });
});

// Intent: a project's merge method (squash first, as before, or a merge commit first)
// decides the merge one change's own pull request takes, within what the project allows.
describe("the merge one change takes, from the project's merge method", () => {
  it("squashes first for a project that squashes, as before", () => {
    expect(changeMergeWay(EVERY_WAY, "squash")).toBe("squash");
    expect(changeMergeWay({ squash: false, rebase: true, merge: true }, "squash")).toBe("rebase");
    expect(changeMergeWay({ squash: false, rebase: false, merge: true }, "squash")).toBe("merge");
  });

  it("takes a merge commit first for a project that merges with merge commits, then a squash, then a rebase", () => {
    expect(changeMergeWay(EVERY_WAY, "merge")).toBe("merge");
    expect(changeMergeWay({ squash: true, rebase: true, merge: false }, "merge")).toBe("squash");
    expect(changeMergeWay({ squash: false, rebase: true, merge: false }, "merge")).toBe("rebase");
    expect(changeMergeWay({ squash: false, rebase: false, merge: false }, "merge")).toBeUndefined();
  });

  it("reads the project's ways right before the merge and sends the one its method picks", async () => {
    const change: ForgeChange = { number: 7, url: null, branch: "b", headSha: "a1" };
    const forge = (ways: MergeWays) => ({
      mergeWays: async () => ways,
      place: "GitHub",
      label: () => "#7",
    });
    await expect(wayToSend(forge(EVERY_WAY), change, "merge")).resolves.toBe("merge");
    await expect(wayToSend(forge(EVERY_WAY), change, "squash")).resolves.toBe("squash");
    await expect(
      wayToSend(forge({ squash: false, rebase: false, merge: false }), change, "merge"),
    ).rejects.toBeInstanceOf(ForgeError);
  });

  it("tells a merge-commit project its change merged another way only when it did", () => {
    expect(preferredMethodWords("merge", "squash")).toBe(
      "It merged as a squash: the project allows no merge commit.",
    );
    expect(preferredMethodWords("merge", "rebase")).toBe(
      "It merged as a rebase merge: the project allows no merge commit.",
    );
    expect(preferredMethodWords("merge", "merge")).toBeUndefined();
    expect(preferredMethodWords("squash", "rebase")).toBeUndefined();
    expect(preferredMethodWords("merge", undefined)).toBeUndefined();
  });
});
