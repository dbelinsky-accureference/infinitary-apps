import { describe, expect, it, vi } from "vitest";
import {
  deliveringFromAnotherBranch,
  original,
  phone,
  publishedStory,
  repaired,
  storyFixture,
} from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgeChange } from "../forge";
import { seedTask } from "../tasks/seedTask";

// Integration cohort (docs/test-cohorts.md): real git at the run's own
// priority, as changePublication.stories.test.ts, whose fixture it shares;
// each test, the first loading the file's modules, takes about 3 s here, so
// vitest's 5 s default holds and the file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const PASSED = [
  "## Review log",
  "",
  "<details>",
  "<summary>Round 1: passed (counts not recorded)</summary>",
  "",
  "**Findings**",
  "",
  "This round's findings were not recorded.",
  "",
  "**Response**",
  "",
  "Nothing to answer.",
  "",
  "</details>",
].join("\n");

/** The phone branch checked out beside the task's own pull request #23, which carries its published story, and a review of the task. */
async function besideOwnPullRequest() {
  const delivering = await deliveringFromAnotherBranch();
  const { at, checkedOut } = delivering;
  const own = at.tasks.get("ab12cd34")?.branch ?? "";
  const ownStory = publishedStory(storyFixture(), 23).region;
  const changes = new Map<string, ForgeChange>([
    [
      own,
      {
        number: 23,
        url: "https://github.com/x/y/pull/23",
        branch: own,
        title: "fix: ship it",
        body: ownStory,
        headSha: original,
      },
    ],
  ]);
  Object.assign(at.forge, {
    branchHead: async (branch: string) => changes.get(branch)?.headSha ?? checkedOut.head,
    changeFor: async (branch: string) => {
      const change = changes.get(branch);
      return change ? { ...change } : null;
    },
    updateChangeBody: async (change: ForgeChange, body: string) => {
      changes.set(change.branch, { ...change, body });
    },
  });
  seedTask(at.tasks, {
    id: "review",
    title: "Review: share the story",
    status: "idle",
    parentId: "ab12cd34",
    shape: { kind: "review", kind_source: "host:review", basis: "ab12cd34" },
  });
  return { ...delivering, own, ownStory, changes };
}

describe("the Review log on a task's other pull request", () => {
  it("writes on another branch's pull request only the review rounds of that change", async () => {
    const { at, story } = await deliveringFromAnotherBranch();
    seedTask(at.tasks, {
      id: "review",
      title: "Review: share the story",
      status: "idle",
      parentId: "ab12cd34",
      shape: { kind: "review", kind_source: "host:review", basis: "ab12cd34" },
    });
    const verdict = (
      reviewVerdict: "pass" | "findings",
      reviewSha: string,
      reviewBranch?: string,
    ) =>
      seedDelivery(
        at.tasks,
        "ab12cd34",
        { reviewVerdict, reviewSha },
        {
          kind: "review",
          text: `review ${reviewVerdict}`,
          data: { reviewTaskId: "review", ...(reviewBranch ? { reviewBranch } : {}) },
        },
      );
    seedDelivery(at.tasks, "ab12cd34", {
      checks: { headSha: repaired, prNumber: 23, items: [], absenceDeclared: false },
    });
    verdict("findings", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4");
    verdict("pass", repaired);
    verdict("findings", original, phone);
    expect(at.tasks.changesFor("ab12cd34")[0]?.versions.map((version) => version.head)).toContain(
      repaired,
    );
    expect(await at.service.publication.preparePresentation("ab12cd34", story)).toContain(
      "Prepared presentation 1 ",
    );
    at.forge.change = {
      ...at.forge.opened,
      number: 1413,
      url: "https://github.com/x/y/pull/1413",
      branch: phone,
      title: "feat: share the story",
      body: "",
      headSha: original,
    };
    expect(
      await at.service.publication.open("ab12cd34", {
        title: "feat: share the story",
        presentation: 1,
      }),
    ).toContain(`A pull request for ${phone} is already open: pull request #1413`);
    expect(at.tasks.delivery.changePresentation("ab12cd34", phone)?.published).toMatchObject({
      number: 1413,
    });
    const body = at.forge.change?.body ?? "";
    expect(body.slice(body.indexOf("## Review log"))).toBe(
      [
        "## Review log",
        "",
        "<details>",
        "<summary>Round 1: changes requested (counts not recorded)</summary>",
        "",
        "**Findings**",
        "",
        "This round's findings were not recorded.",
        "",
        "**Response**",
        "",
        "No answer yet.",
        "",
        "</details>",
      ].join("\n"),
    );
  });

  it("moves a pass recorded before its branch was pushed to that branch's pull request once it is published", async () => {
    const { at, story, checkedOut, own, ownStory, changes } = await besideOwnPullRequest();
    seedDelivery(
      at.tasks,
      "ab12cd34",
      { reviewVerdict: "pass", reviewSha: repaired },
      { kind: "review", text: "review pass", data: { reviewTaskId: "review" } },
    );
    await at.service.publication.refreshReviewLog("ab12cd34");
    expect(changes.get(own)?.body).toBe(`${ownStory}\n\n${PASSED}`);

    checkedOut.head = repaired;
    at.readHead.mockResolvedValue(repaired);
    expect(
      await at.service.publication.preparePresentation("ab12cd34", { ...story, head: repaired }),
    ).toContain("Prepared presentation 1 ");
    changes.set(phone, {
      number: 1413,
      url: "https://github.com/x/y/pull/1413",
      branch: phone,
      title: "feat: share the story",
      body: "",
      headSha: repaired,
    });
    expect(
      await at.service.publication.open("ab12cd34", {
        title: "feat: share the story",
        presentation: 1,
      }),
    ).toContain(`A pull request for ${phone} is already open: pull request #1413`);
    await at.service.publication.refreshReviewLog("ab12cd34");
    expect(changes.get(own)?.body).toBe(ownStory);
    const body = changes.get(phone)?.body ?? "";
    expect(body.slice(body.indexOf("## Review log"))).toBe(PASSED);
  });

  it.each([
    ["names the branch its review read", true],
    ["was saved before rounds named their branch", false],
  ])(
    "keeps a pass that %s on the task's own pull request when another branch's pull request shares its commit",
    async (_, stamped) => {
      const { at, story, own, ownStory, changes } = await besideOwnPullRequest();
      seedDelivery(at.tasks, "ab12cd34", {
        checks: { headSha: original, prNumber: 23, items: [], absenceDeclared: false },
      });
      seedDelivery(
        at.tasks,
        "ab12cd34",
        { reviewVerdict: "pass", reviewSha: original },
        {
          kind: "review",
          text: "review pass",
          data: {
            reviewTaskId: "review",
            ...(stamped ? { reviewBranch: own } : {}),
          },
        },
      );
      await at.service.publication.refreshReviewLog("ab12cd34");
      expect(changes.get(own)?.body).toBe(`${ownStory}\n\n${PASSED}`);

      expect(await at.service.publication.preparePresentation("ab12cd34", story)).toContain(
        "Prepared presentation 1 ",
      );
      changes.set(phone, {
        number: 1413,
        url: "https://github.com/x/y/pull/1413",
        branch: phone,
        title: "feat: share the story",
        body: "",
        headSha: original,
      });
      expect(
        await at.service.publication.open("ab12cd34", {
          title: "feat: share the story",
          presentation: 1,
        }),
      ).toContain(`A pull request for ${phone} is already open: pull request #1413`);
      expect(at.tasks.delivery.changePresentation("ab12cd34", phone)?.published).toMatchObject({
        number: 1413,
        head: original,
      });
      await at.service.publication.refreshReviewLog("ab12cd34");
      expect(changes.get(own)?.body).toBe(`${ownStory}\n\n${PASSED}`);
      expect(changes.get(phone)?.body).not.toContain("## Review log");
    },
  );
});
