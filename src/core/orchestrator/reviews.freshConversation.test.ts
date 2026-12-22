/**
 * A reviewer's own handoff to a fresh conversation beside its review rounds
 * (fork issue #14, change 2: "Refuse a request when a review-round renewal is
 * queued, claimed or in progress, naming why. Do not pass a handoff across
 * independent rounds."). Each case calls the tool as the review's newest
 * conversation holds it, on a real CrewSupervisor through the crew harness,
 * over a real git project as a review reads one.
 */
import type { Said } from "@shared/i18n/said";
import { expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  reviewTurn,
  setup,
  tick,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { freshConversation, savedTranscript } from "../../../tests/helpers/freshConversation";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const NOTE =
  "Read so far: src/meter.ts and its test. Still to read: the flush path in src/store.ts against F1.";

const OLD = "0123456789abcdef0123456789abcdef01234567";
const NEW = "fedcba9876543210fedcba9876543210fedcba98";
const FINDING = {
  id: "F1",
  severity: "warning" as const,
  file: "meter.test.ts",
  line: 3,
  text: "The flush is never awaited.",
  action: "auto-fix" as const,
};

/** A builder's report under an open review, whose reviewer's first round is running. */
async function reviewing(env: ReturnType<typeof setup>, repo: ReturnType<typeof gitRepo>) {
  const { repo: view } = await env.repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
  env.repos.configure(view.id, { delivery: "direct-pr" });
  const { taskId: builderId } = await env.supervisor.intake.commission({
    title: "Fix the meter test",
    intent: intentOf("fix it"),
    repoId: view.id,
  });
  await tick();
  return {
    builderId,
    open: async (builder: FakeCrewmate) => {
      await reportTurn(builder, builderId, "Intent: fix. Verified: ten runs on the final commit.");
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      return reviewId;
    },
  };
}

/** The builder answers the review's fixes, which opens its next round. */
async function answer(env: ReturnType<typeof setup>, builder: FakeCrewmate, builderId: string) {
  const text = "F1 is already awaited one line up; nothing to commit.";
  await env.specs[0]?.onReport?.(text);
  await reportTurn(builder, builderId, text);
}

it("drops a reviewer's handoff that its own verdict ends, so the next round opens with no note", async () => {
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate({ resume: { backend: "pi", sessionFile: savedTranscript("r1") } });
  const round = fakeCrewmate({
    sessionId: "s2",
    resume: { backend: "pi", sessionFile: savedTranscript("r2") },
  });
  const env = setup(builder, { crewmates: [reviewer, round] });
  const repo = gitRepo();
  try {
    const { builderId, open } = await reviewing(env, repo);
    const reviewId = await open(builder);
    expect(reviewer.promptCalls).toHaveLength(1);

    expect(await freshConversation(env, reviewId)(NOTE)).toMatch(/end your turn/i);
    const fixes = builder.promptCalls.length;
    await reviewTurn(env, reviewer, reviewId, "F1: The flush is never awaited.", {
      code: "findings",
      findings: [FINDING],
    });
    await vi.waitFor(() => expect(builder.promptCalls.length).toBeGreaterThan(fixes));
    // The verdict ended the round: the handoff is dropped, said once, and nothing opens for it.
    const dropped = env.tasks
      .timeline(reviewId)
      .filter((event) => (event.data?.said as Said | undefined)?.m === "restartHandoffDropped");
    expect(dropped).toHaveLength(1);
    expect(env.sessionSpecs.filter((spec) => spec.owner === reviewId)).toHaveLength(1);

    await answer(env, builder, builderId);
    await vi.waitFor(() => expect(round.promptCalls).toHaveLength(1));
    const told = round.promptCalls[0] ?? "";
    expect(told).toContain("a new review round opens a new conversation");
    expect(told).not.toContain(NOTE);
    expect(told).not.toContain("handoff note");
    expect(env.sessionSpecs.filter((spec) => spec.owner === reviewId)).toHaveLength(2);
  } finally {
    repo.dispose();
  }
});

it("opens the next round with no note or earlier transcript when a reviewer hands off in a reply turn after its verdict and the builder commits meanwhile", async () => {
  const builder = fakeCrewmate();
  const first = savedTranscript("r1");
  const reviewer = fakeCrewmate({ resume: { backend: "pi", sessionFile: first } });
  const handedOff = fakeCrewmate({
    sessionId: "s2",
    resume: { backend: "pi", sessionFile: savedTranscript("r2") },
  });
  const roundFile = savedTranscript("r3");
  const round = fakeCrewmate({
    sessionId: "s3",
    resume: { backend: "pi", sessionFile: roundFile },
  });
  const env = setup(builder, { crewmates: [reviewer, handedOff, round] });
  const repo = gitRepo();
  try {
    const { builderId, open } = await reviewing(env, repo);
    const reviewId = await open(builder);
    const fixes = builder.promptCalls.length;
    await reviewTurn(env, reviewer, reviewId, "F1: The flush is never awaited.", {
      code: "findings",
      findings: [FINDING],
    });
    await vi.waitFor(() => expect(builder.promptCalls.length).toBeGreaterThan(fixes));

    const asked = "Which line does F1 mean?";
    await env.supervisor.steer.steerFromCrewmateTab(reviewId, asked);
    await vi.waitFor(() => expect(reviewer.promptCalls.at(-1)).toContain(asked));
    vi.mocked(env.workspace.branchHead).mockResolvedValue(NEW);
    expect(await freshConversation(env, reviewId)(NOTE)).toMatch(/end your turn/i);
    await reportTurn(reviewer, reviewId, "F1 is line 3 of meter.test.ts.");
    // The handoff's conversation opens, reads the moved version and ends the round before any turn.
    await vi.waitFor(() =>
      expect(env.sessionSpecs.filter((spec) => spec.owner === reviewId)).toHaveLength(2),
    );
    await tick();
    expect(handedOff.promptCalls).toEqual([]);

    await answer(env, builder, builderId);
    await vi.waitFor(() => expect(round.promptCalls).toHaveLength(1));
    const told = round.promptCalls[0] ?? "";
    expect(told).toContain("a new review round opens a new conversation");
    expect(told).toContain(`at head ${NEW}`);
    expect(told).not.toContain(NOTE);
    expect(told).not.toContain("handoff note");
    expect(told).not.toContain(first);
    expect(env.tasks.get(reviewId)?.sessionFile).toBe(roundFile);
  } finally {
    repo.dispose();
  }
});

it("refuses a reviewer's handoff after this turn's verdict, and while its new round's conversation opens, naming why", async () => {
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate({ resume: { backend: "pi", sessionFile: savedTranscript("r1") } });
  const round = fakeCrewmate({
    sessionId: "s2",
    resume: { backend: "pi", sessionFile: savedTranscript("r2") },
  });
  const env = setup(builder, { crewmates: [reviewer, round] });
  const repo = gitRepo();
  try {
    const { builderId, open } = await reviewing(env, repo);
    const reviewId = await open(builder);
    const report = env.specs.findLast((entry) => entry.taskId === reviewId)?.onReport;
    await report?.("F1: The flush is never awaited.", undefined, {
      validation: typedReview(env.tasks, reviewId, { code: "findings", findings: [FINDING] }),
    });
    expect(await freshConversation(env, reviewId)(NOTE)).toMatch(
      /already reported your review verdict/,
    );
    const fixes = builder.promptCalls.length;
    await reportTurn(reviewer, reviewId, "F1: The flush is never awaited.");
    await vi.waitFor(() => expect(builder.promptCalls.length).toBeGreaterThan(fixes));

    await answer(env, builder, builderId);
    await vi.waitFor(() => expect(round.promptCalls).toHaveLength(1));
    // The new round's first turn is running in its own new conversation.
    expect(await freshConversation(env, reviewId)(NOTE)).toMatch(/new round is still opening/);
    await reportTurn(round, reviewId, "Reading the round.");
    await tick();
    expect(env.sessionSpecs.filter((spec) => spec.owner === reviewId)).toHaveLength(2);
    expect(round.promptCalls.join("\n")).not.toContain(NOTE);
  } finally {
    repo.dispose();
  }
});
