import { describe, expect, it, vi } from "vitest";
import {
  deliveringFromAnotherBranch,
  original,
  phone,
  repaired,
} from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";

// Integration cohort (docs/test-cohorts.md): real git at the run's own
// priority, as changePublication.stories.test.ts, whose fixture it shares;
// its one test, which loads the file's modules, takes about 3 s here, so
// vitest's 5 s default holds and the file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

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
    const verdict = (reviewVerdict: "pass" | "findings", reviewSha: string) =>
      seedDelivery(
        at.tasks,
        "ab12cd34",
        { reviewVerdict, reviewSha },
        { kind: "review", text: `review ${reviewVerdict}`, data: { reviewTaskId: "review" } },
      );
    // The own pull request's review: a pass at a version pushed there, after a round never pushed.
    seedDelivery(at.tasks, "ab12cd34", {
      checks: { headSha: repaired, prNumber: 23, items: [], absenceDeclared: false },
    });
    verdict("findings", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4");
    verdict("pass", repaired);
    // The phone branch's review, at the version its story is published at.
    verdict("findings", original);
    expect(at.tasks.changesFor("ab12cd34")[0]?.versions.map((version) => version.head)).toContain(
      repaired,
    );
    expect(await at.service.publication.preparePresentation("ab12cd34", story)).toContain(
      "Prepared presentation 1 ",
    );
    // The phone branch's pull request, opened where the project lives once its story was saved.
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
});
