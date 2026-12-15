import type { ReviewFinding } from "@shared/rigor";
import { describe, expect, it } from "vitest";
import { arrange, BRANCH, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ForgeChange, readPresentationRegion } from "../forge";
import { seedTask } from "../tasks/seedTask";

// forge issue #3, item 5: a reviewed task's pull request keeps a Review log below its story,
// one collapsed block per review round, written by the host from the task's record.
const F1: ReviewFinding = {
  id: "F1",
  severity: "error",
  text: "The flush is never awaited",
  action: "auto-fix",
};
const F2: ReviewFinding = {
  id: "F2",
  severity: "info",
  text: "A name reads oddly",
  action: "auto-fix",
};

const ROUND_ONE = [
  "<details>",
  "<summary>Round 1: changes requested (1 blocking, 1 nit)</summary>",
  "",
  "**Findings**",
  "",
  "- F1 error The flush is never awaited \\- auto\\-fix",
  "- F2 info A name reads oddly \\- auto\\-fix",
  "",
  "**Response**",
  "",
  "No answer yet.",
  "",
  "</details>",
].join("\n");
const ANSWER = "F1: awaited the flush in 1cca114.";
const ROUND_TWO = [
  "<details>",
  "<summary>Round 2: passed (0 blocking, 0 nits)</summary>",
  "",
  "**Findings**",
  "",
  "No findings.",
  "",
  "</details>",
].join("\n");

type At = Awaited<ReturnType<typeof arrange>>;

/** The task's review, whose verdicts the host records on the task as review rounds. */
function reviewed(at: At) {
  seedTask(at.tasks, {
    id: "review",
    title: "Review: Show the change",
    status: "idle",
    parentId: TASK,
    shape: { kind: "review", kind_source: "host:review", basis: TASK } as never,
  });
  const key = at.tasks.get("review")?.key || "review";
  const reviews: ReturnType<typeof noSurfaceProof>["reviews"] = [];
  return {
    round(verdict: "findings" | "pass", findings: ReviewFinding[]) {
      // Each round reads its own version, whose typed review is that round's.
      const head = String(reviews.length + 1).padEnd(40, "0");
      const [typed] = noSurfaceProof(head, "review").reviews;
      if (!typed) throw new Error("the fixture's review is missing");
      reviews.push({
        ...typed,
        revision: reviews.length + 1,
        code: verdict === "pass" ? "clear" : "findings",
        findings,
        at: 0,
      });
      seedDelivery(at.tasks, TASK, {
        liveValidation: { ...noSurfaceProof(HEAD, "review"), reviews },
      });
      seedDelivery(
        at.tasks,
        TASK,
        { reviewVerdict: verdict, reviewSha: head },
        { kind: "review", text: `review ${verdict}`, data: { reviewTaskId: "review" } },
      );
    },
    answer(words: string) {
      const lead = `Host handoff from ${TASK} at ${HEAD}: `;
      at.tasks.turns.recordSteer("review", {
        text: `${lead}${words}\nRead the builder's changed head.`,
        actor: "supervisor",
        outcome: "delivered",
        via: "tool",
        decision: null,
        cardId: null,
        inboxId: null,
        handoff: {
          stage: "reread",
          head: HEAD,
          from: TASK,
          answer: { from: lead.length, to: lead.length + words.length },
        },
      });
    },
    key,
  };
}

const story = (at: At) => at.tasks.delivery.changePresentation(TASK)?.published?.region ?? "";
const body = (at: At) => (at.change as ForgeChange).body ?? "";

describe("the Review log a reviewed task's pull request keeps", () => {
  it("ends a story's first publication with the rounds recorded before it", async () => {
    const at = await arrange();
    reviewed(at).round("findings", [F1, F2]);
    await at.prepare();
    await at.publish();
    expect(body(at)).toBe(`Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it("rewrites only the log after a round, keeping a person's words and the story byte for byte", async () => {
    const at = await arrange();
    const review = reviewed(at);
    review.round("findings", [F1, F2]);
    await at.prepare();
    await at.publish();
    const published = at.tasks.delivery.changePresentation(TASK)?.published;
    at.change = { ...(at.change as ForgeChange), body: `${body(at)}\n\nA person's closing note.` };
    review.answer(ANSWER);
    review.round("pass", []);
    await at.service.refreshReviewLog(TASK, at.forge, BRANCH);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE.replace("No answer yet.", "F1: awaited the flush in 1cca114\\.")}\n\n${ROUND_TWO}\n\nA person's closing note.`,
    );
    expect(readPresentationRegion(body(at), TASK, [published?.region])).toBe(published?.region);
    expect(at.tasks.delivery.changePresentation(TASK)?.published).toEqual(published);
    // Nothing changed since: nothing is sent.
    const sent = at.update.mock.calls.length;
    await at.service.refreshReviewLog(TASK, at.forge, BRANCH);
    expect(at.update).toHaveBeenCalledTimes(sent);
  });

  it("keeps the log when the host republishes the story at a pushed version", async () => {
    const at = await arrange();
    reviewed(at).round("findings", [F1, F2]);
    await at.prepare();
    const change = await at.publish();
    const pushed = "c40687d8d4f738056e62db6ab98b90f7f7d17497";
    at.change = { ...change, headSha: pushed };
    at.setHead(pushed);
    expect(await at.service.atPushedVersion(TASK, 1, at.change, at.forge)).toBe(2);
    expect(body(at)).toBe(`Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it("writes nothing on a pull request before its story is published there", async () => {
    const at = await arrange();
    reviewed(at).round("findings", [F1, F2]);
    // Opened where the project lives, outside the app, before the story's publication.
    at.change = {
      branch: BRANCH,
      title: "Show the change",
      body: "Closes #24",
      headSha: HEAD,
      number: 1,
      url: "https://github.com/example-studio/evidence-sample/pull/1",
    };
    await at.service.refreshReviewLog(TASK, at.forge, BRANCH);
    await at.prepare();
    await at.service.refreshReviewLog(TASK, at.forge, BRANCH);
    expect(at.update).not.toHaveBeenCalled();
    expect(body(at)).toBe("Closes #24");
  });

  it("leaves the log out of the words the squash carries", async () => {
    const at = await arrange();
    const review = reviewed(at);
    review.round("findings", [F1, F2]);
    await at.prepare();
    const change = await at.publish();
    const squash = (await at.service.assertPublished(TASK, change, at.forge, 1)).squashMessage;
    review.answer("BREAKING CHANGE: the old reader is gone.");
    review.round("pass", []);
    await at.service.refreshReviewLog(TASK, at.forge, BRANCH);
    expect(body(at)).toContain("BREAKING CHANGE: the old reader is gone\\.");
    expect(
      (await at.service.assertPublished(TASK, at.change as ForgeChange, at.forge, 1)).squashMessage,
    ).toBe(squash);
  });
});
