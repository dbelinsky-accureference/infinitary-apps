import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { inLanguage } from "@shared/i18n/current";
import { type Said, wordedLine } from "@shared/i18n/said";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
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
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { REPORT_TOOL } from "../pi/crewmateTaskTools";
import { bindTool } from "../session/tools";
import type { CrewmateSpec } from "./crewSession";
import { REVIEW_BRIEF_OPENING } from "./intentBrief";
import { REVIEW_HANDOFF_NEXT } from "./reportWakes";
import { reviewHistory, reviewLogRounds } from "./reviewHistory";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const OLD = "0123456789abcdef0123456789abcdef01234567";
const NEW = "fedcba9876543210fedcba9876543210fedcba98";
const BUILT = "Intent: fix. Verified: ten runs on the final commit.";

const finding = (id: string, text: string) => ({
  id,
  severity: "warning" as const,
  file: "meter.test.ts",
  line: 3,
  text,
  action: "auto-fix" as const,
});

/**
 * A builder whose open review, read by `reviewer`, returned F1 at OLD and
 * handed it to the builder as a fix. The builder reported `built`, through
 * the report tool with `result` when one is given.
 */
async function openReview(
  env: ReturnType<typeof setup>,
  repo: ReturnType<typeof gitRepo>,
  crew: { builder: FakeCrewmate; reviewer: FakeCrewmate },
  options: { built?: string; result?: Record<string, unknown>; published?: string } = {},
) {
  const { builder, reviewer } = crew;
  const built = options.built ?? BUILT;
  const { repo: view } = await env.repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
  env.repos.configure(view.id, { delivery: "direct-pr" });
  const { taskId: builderId } = await env.supervisor.intake.commission({
    title: "Fix the meter test",
    intent: intentOf("fix it"),
    repoId: view.id,
  });
  await tick();
  if (options.result)
    await bindTool(REPORT_TOOL, env.specs[0] as CrewmateSpec).run({
      text: built,
      result: options.result,
    });
  await reportTurn(builder, builderId, built);
  vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
  const { taskId: reviewId } = await env.supervisor.intake.commission({
    title: "Review",
    intent: intentOf("fix it"),
    shape: { review_of: builderId },
  });
  await tick();
  const verdict = async (id: string, text: string) => {
    const fixes = builder.promptCalls.length;
    const reading = env.conversationsOf(reviewId).at(-1) ?? reviewer;
    await reviewTurn(env, reading, reviewId, `${id}: ${text}`, {
      code: "findings",
      findings: [finding(id, text)],
      ...(options.published ? { published: options.published } : {}),
    });
    await vi.waitFor(() => expect(builder.promptCalls.length).toBeGreaterThan(fixes));
    expect(builder.promptCalls.at(-1)).toContain("Auto-fix findings");
  };
  await verdict("F1", "The flush is never awaited.");
  return {
    builderId,
    reviewId,
    verdict,
    answer: async (text: string, reviewAnswer?: string) => {
      if (reviewAnswer === undefined) await env.specs[0]?.onReport?.(text);
      else
        await bindTool(REPORT_TOOL, env.specs[0] as CrewmateSpec).run({
          text,
          review_answer: reviewAnswer,
        });
      await reportTurn(builder, builderId, text);
    },
  };
}

describe("a review round in a new reviewer conversation", () => {
  it("opens a new reviewer conversation for the round a builder's answer returns, with no builder's report", async () => {
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer, fresh] });
    const repo = gitRepo();
    try {
      const built = "Intent: fix. Verified: the meter test passed ten runs on the final commit.";
      const { builderId, reviewId, answer } = await openReview(
        env,
        repo,
        { builder, reviewer },
        { built },
      );
      expect(reviewer.promptCalls).toHaveLength(1);
      const answered = "F1 is already awaited one line up; nothing to commit.";
      await answer(answered);

      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      expect(reviewer.promptCalls).toHaveLength(1);
      expect(env.tasks.get(reviewId)?.sessionFile).toBe("/tmp/s2.jsonl");
      const shape = env.sessionSpecs.findLast((spec) => spec.owner === reviewId)?.shape;
      expect(shape).toMatchObject({ turns: "rolling", record: { fresh: true } });
      expect(shape?.turns === "rolling" ? shape.record.resume : "one-shot").toBeUndefined();
      const round = fresh.promptCalls[0] ?? "";
      expect(round).toContain("a new review round opens a new conversation");
      expect(round).not.toContain("You are continuing your task");
      expect(round.split(REVIEW_BRIEF_OPENING)).toHaveLength(2);
      expect(round.split("Assigned live-validation record:")).toHaveLength(2);
      expect(round).not.toContain("Your review assignment changed since you last read it");
      expect(round).not.toContain(built);
      expect(round).not.toContain("The builder's report");
      expect(round).toContain(`Host handoff from ${env.tasks.get(builderId)?.key}`);
      expect(round).toContain(answered);
      const renewals = env.tasks
        .timeline(reviewId)
        .filter((event) => event.kind === "note" && event.text.includes("new review round"));
      expect(renewals).toHaveLength(1);
      const renewed = renewals[0];
      const line = { text: renewed?.text ?? "", said: renewed?.data?.said as Said | undefined };
      expect(line.said).toEqual({ m: "restartReviewRound" });
      expect(inLanguage("fr", () => wordedLine(line))).not.toBe(line.text);
    } finally {
      repo.dispose();
    }
  });

  it("serves neither the first nor a later round's reviewer the builder's declared result", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer] });
    const repo = gitRepo();
    try {
      const declared = "The fix uses the flush promise and passed ten local repeats.";
      const { reviewId, answer } = await openReview(
        env,
        repo,
        { builder, reviewer },
        { result: { summary: declared } },
      );
      expect(reviewer.promptCalls[0]).toContain(REVIEW_BRIEF_OPENING);
      expect(reviewer.promptCalls[0]).not.toContain(declared);
      vi.mocked(env.workspace.branchHead).mockResolvedValue(NEW);
      await answer("F1: the flush is awaited now, committed.");
      await vi.waitFor(() => expect(env.conversationsOf(reviewId)).toHaveLength(2));
      await vi.waitFor(() => expect(env.conversationOf(reviewId).promptCalls).toHaveLength(1));
      const round = env.conversationOf(reviewId).promptCalls[0] ?? "";
      expect(round).toContain(`at head ${NEW}`);
      expect(round).not.toContain(declared);
    } finally {
      repo.dispose();
    }
  });

  it("serves a later round none of the builder's declared result or reports a brief an earlier build saved named", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer] });
    const repo = gitRepo();
    try {
      const declared = "I used a shortcut when I built it and ten local repeats passed.";
      const { builderId, reviewId, answer } = await openReview(
        env,
        repo,
        { builder, reviewer },
        { result: { summary: declared } },
      );
      const key = env.tasks.get(builderId)?.key;
      const reports = env.tasks.timeline(builderId).filter((event) => event.kind === "report");
      const receipt = env.tasks
        .timeline(reviewId)
        .filter((event) => event.kind === "briefed")
        .at(-1);
      if (!receipt) throw new Error("the review recorded no brief");
      const current = `Its reports are on its record, ${reports.length} so far. Your review is independent of them, and your assignment serves none.`;
      const served = env.tasks.servedBrief(receipt);
      expect(served).toContain(current);
      // The review section and basis an earlier build saved for this review, as it wrote them.
      env.tasks.recordBrief(reviewId, [
        served.replace(
          current,
          `Its reports are on its record, ${reports.length} so far: your review assignment carries the newest as the builder's report. Read earlier ones with the tasks query, key ${key}, field reports, only when a finding turns on them.\n\nIts result, as declared:\n${JSON.stringify({ summary: declared })}`,
        ),
      ]);

      vi.mocked(env.workspace.branchHead).mockResolvedValue(NEW);
      await answer("F1: the flush is awaited now, committed.");
      await vi.waitFor(() => expect(env.conversationsOf(reviewId)).toHaveLength(2));
      await vi.waitFor(() => expect(env.conversationOf(reviewId).promptCalls).toHaveLength(1));
      const round = env.conversationOf(reviewId).promptCalls[0] ?? "";
      expect(round).toContain(`at head ${NEW}`);
      expect(round).toContain(`This work is grounded in ${key} "Fix the meter test"`);
      expect(round).toContain("What the captain asked of it, verbatim:\nfix it");
      expect(round).toContain(current);
      expect(round).not.toContain(declared);
      expect(round).not.toContain("Its result, as declared:");
      expect(round).not.toContain("field reports");
    } finally {
      repo.dispose();
    }
  });

  it("serves a new round none of a proof report an earlier build queued for the reviewer before an update", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer] });
    const repo = gitRepo();
    try {
      const { supervisor, tasks, specs, inbox } = env;
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, builderId, BUILT);
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      seedDelivery(tasks, builderId, {
        liveValidation: { ...noSurfaceProof(OLD), runs: [], reviews: [] },
      });
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      await reviewTurn({ tasks, specs }, reviewer, reviewId, "The code is clean.", {
        code: "clear",
        verdict: "inconclusive",
        reason: "Proof runs after the code passes.",
      });
      expect(builder.promptCalls.at(-1)).toContain(REVIEW_HANDOFF_NEXT.proof);

      await supervisor.steer.steerFromCrewmateTab(reviewId, "Which scenario does the proof run?");
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(2));
      const proved = "I built it with the queue shortcut and the proof passed ten times.";
      const key = tasks.get(builderId)?.key ?? builderId;
      // The reread the earlier build queued behind the reviewer's running turn, as it wrote it.
      inbox.enqueueSteerOnce(reviewId, {
        facts: {
          kind: "review-handoff",
          from: key,
          head: OLD,
          stage: "reread",
          excerpt: proved,
          round: 2,
        },
        once: `review-return:${reviewId}:${OLD}:1:0`,
      });
      await endTurn(reviewer, reviewId);

      await vi.waitFor(() => expect(env.conversationsOf(reviewId)).toHaveLength(2));
      await vi.waitFor(() => expect(env.conversationOf(reviewId).promptCalls).toHaveLength(1));
      const round = env.conversationOf(reviewId).promptCalls[0] ?? "";
      expect(round).toContain("a new review round opens a new conversation");
      expect(round).toContain(`Host handoff from ${key} at ${OLD}: `);
      expect(round).not.toContain(proved);
    } finally {
      repo.dispose();
    }
  });

  it("serves a third round's conversation each earlier finding and the builder's answer to it", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer] });
    const repo = gitRepo();
    try {
      const { reviewId, verdict, answer } = await openReview(env, repo, { builder, reviewer });
      const nextRound = async (text: string) => {
        const opened = env.conversationsOf(reviewId).length;
        await answer(text);
        await vi.waitFor(() => expect(env.conversationsOf(reviewId)).toHaveLength(opened + 1));
        await vi.waitFor(() => expect(env.conversationOf(reviewId).promptCalls).toHaveLength(1));
      };
      const disputed = "F1 is already awaited one line up; nothing to commit.";
      await nextRound(disputed);
      await verdict("F2", "The comment names no queue.");
      const fixed = "F2: the comment now names the queue it flushes.";
      await nextRound(fixed);

      const third = env.conversationOf(reviewId).promptCalls[0] ?? "";
      expect(third).toContain("The flush is never awaited.");
      expect(third).toContain(disputed);
      expect(third).toContain("The comment names no queue.");
      expect(third).toContain(fixed);
      expect(third.indexOf("The flush is never awaited.")).toBeLessThan(third.indexOf(disputed));
      expect(third.indexOf(disputed)).toBeLessThan(third.indexOf("The comment names no queue."));
    } finally {
      repo.dispose();
    }
  });

  it("writes the new round's Activity line once its conversation is accepted, not when an open fails", async () => {
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const owners: string[] = [];
    const env = setup(builder, {
      open: async (spec) => {
        owners.push(spec.owner);
        const nth = owners.filter((owner) => owner === spec.owner).length;
        if (spec.owner === owners[0]) return builder;
        if (nth === 1) return reviewer;
        if (nth === 2) throw new Error("The provider refused to open a conversation.");
        return fresh;
      },
    });
    const repo = gitRepo();
    try {
      const { reviewId, answer } = await openReview(env, repo, { builder, reviewer });
      const roundLines = () =>
        env.tasks
          .timeline(reviewId)
          .filter((event) => (event.data?.said as Said | undefined)?.m === "restartReviewRound");
      const answered = "F1 is already awaited one line up; nothing to commit.";
      await answer(answered);
      await vi.waitFor(() =>
        expect(
          env.tasks
            .timeline(reviewId)
            .some((event) => event.text.includes("its new conversation could not open")),
        ).toBe(true),
      );
      expect(roundLines()).toEqual([]);

      await env.supervisor.steer.steerFromCrewmateTab(reviewId, "Read the builder's answer now.");
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      expect(fresh.promptCalls[0]).toContain("a new review round opens a new conversation");
      expect(fresh.promptCalls[0]).toContain(answered);
      expect(roundLines()).toHaveLength(1);
      expect(env.tasks.archive.sessions(reviewId).at(-1)).toMatchObject({
        file: "/tmp/s2.jsonl",
        began: "start",
        current: true,
      });
    } finally {
      repo.dispose();
    }
  });

  it("keeps the captain's words at the verdict's version in its conversation, and opens a new one for a turn that reads a newer commit", async () => {
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer, fresh] });
    const repo = gitRepo();
    try {
      const { reviewId } = await openReview(env, repo, { builder, reviewer });

      const asked = "Which line does F1 mean?";
      await env.supervisor.steer.steerFromCrewmateTab(reviewId, asked);
      await vi.waitFor(() => expect(reviewer.promptCalls.at(-1)).toContain(asked));
      await endTurn(reviewer, reviewId);
      expect(fresh.promptCalls).toEqual([]);

      vi.mocked(env.workspace.branchHead).mockResolvedValue(NEW);
      const steered = "Review the newly committed fix now.";
      await env.supervisor.steer.steerFromCrewmateTab(reviewId, steered);
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      expect(reviewer.promptCalls.join("\n")).not.toContain(steered);
      expect(env.tasks.get(reviewId)?.sessionFile).toBe("/tmp/s2.jsonl");
      const round = fresh.promptCalls[0] ?? "";
      expect(round).toContain("a new review round opens a new conversation");
      expect(round).toContain(steered);
      expect(round).toContain(`at head ${NEW}`);
      expect(round).not.toContain("Your review assignment changed since you last read it");
    } finally {
      repo.dispose();
    }
  });
});

describe("the Review log on the builder's pull request", () => {
  it("is rewritten with each recorded round and with the builder's answer to it, carrying only the answer written for it", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const logs: ReturnType<typeof reviewLogRounds>[] = [];
    const env = setup(builder, {
      crewmates: [reviewer, fresh],
      refreshReviewLog: async (taskId) => {
        const task = env.tasks.get(taskId);
        if (task) logs.push(reviewLogRounds(reviewHistory(env.tasks, task)));
      },
    });
    const repo = gitRepo();
    try {
      const { reviewId, answer } = await openReview(env, repo, { builder, reviewer });
      const round = {
        review: env.tasks.get(reviewId)?.key,
        verdict: "findings",
        counts: { blocking: 1, nits: 0 },
      };
      expect(logs).toEqual([[round]]);
      expect(reviewer.promptCalls[0]).toContain(
        "published: the round's findings in a few plain sentences, which the pull request's Review log publishes beside their counts; public-writing rules apply (write for a stranger).",
      );
      expect(builder.promptCalls.at(-1)).toContain(
        "Give that answer for the pull request's Review log in review_answer too.",
      );
      const published = "The flush was already awaited.";
      await answer("F1 is already awaited one line up in /home/example/private-work.", published);
      await vi.waitFor(() => expect(logs).toHaveLength(2));
      expect(logs[1]).toEqual([{ ...round, answer: { published } }]);
    } finally {
      repo.dispose();
    }
  });

  it("binds each round to the branch whose checkout its review read", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const env = setup(builder, { crewmates: [reviewer, fresh] });
    const repo = gitRepo();
    try {
      const { builderId, reviewId, answer } = await openReview(env, repo, { builder, reviewer });
      const task = env.tasks.get(builderId);
      if (!task?.worktreeDir) throw new Error("the builder has no working copy");
      const phone = `${task.branch}-phone`;
      mkdirSync(task.worktreeDir, { recursive: true });
      execFileSync("git", ["-C", task.worktreeDir, "init", `--initial-branch=${phone}`]);
      vi.mocked(env.workspace.branchHead).mockResolvedValue(NEW);
      await answer("F1 is awaited now.");
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      await env.specs
        .findLast((entry) => entry.taskId === reviewId)
        ?.onReport?.("The flush is awaited.", undefined, {
          validation: typedReview(env.tasks, reviewId, { code: "clear", findings: [] }),
        });
      await reportTurn(fresh, reviewId, "The flush is awaited.");
      await vi.waitFor(() =>
        expect(
          reviewHistory(env.tasks, env.tasks.get(builderId) ?? task).flatMap((entry) =>
            entry.kind === "round" ? [[entry.head, entry.branch]] : [],
          ),
        ).toEqual([
          [OLD, task.branch],
          [NEW, phone],
        ]),
      );
    } finally {
      repo.dispose();
    }
  });

  it("keeps the reviewer's account of a round's findings written for the log", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer] });
    const repo = gitRepo();
    try {
      const published = "A test never waits for its flush.";
      const { builderId } = await openReview(env, repo, { builder, reviewer }, { published });
      const task = env.tasks.get(builderId);
      if (!task) throw new Error("the builder is missing");
      expect(reviewLogRounds(reviewHistory(env.tasks, task))).toMatchObject([
        { findings: published },
      ]);
    } finally {
      repo.dispose();
    }
  });

  it.each([
    ["a pass", undefined],
    ["a verdict that asks the first mate", "Route the flush fix to its owner."],
  ] as const)("is rewritten after %s is recorded", async (_, needsFirstmate) => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const logs: ReturnType<typeof reviewLogRounds>[] = [];
    const env = setup(builder, {
      crewmates: [reviewer, fresh],
      refreshReviewLog: async (taskId) => {
        const task = env.tasks.get(taskId);
        if (task) logs.push(reviewLogRounds(reviewHistory(env.tasks, task)));
      },
    });
    const repo = gitRepo();
    try {
      const { reviewId, answer } = await openReview(env, repo, { builder, reviewer });
      await answer("F1 is already awaited one line up; nothing to commit.");
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      const written = logs.length;
      const text = "The flush is awaited; nothing is left to fix.";
      const report = env.specs.findLast((entry) => entry.taskId === reviewId)?.onReport;
      await report?.(text, undefined, {
        validation: typedReview(env.tasks, reviewId, {
          code: needsFirstmate ? "findings" : "clear",
          findings: needsFirstmate ? [finding("F1", "The flush is never awaited.")] : [],
        }),
        ...(needsFirstmate ? { needsFirstmate } : {}),
      });
      await reportTurn(fresh, reviewId, text);
      await vi.waitFor(() => expect(logs.length).toBeGreaterThan(written));
      expect(logs.at(-1)?.map((round) => round.verdict)).toEqual([
        "findings",
        needsFirstmate ? "findings" : "pass",
      ]);
    } finally {
      repo.dispose();
    }
  });
});
