import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETTLE_FACT_VALUE_CLASS } from "@shared/cards";
import { inLanguage } from "@shared/i18n/current";
import { type Said, wordedLine } from "@shared/i18n/said";
import { REVIEW_EARLIER_WORDS } from "@shared/vocabulary";
import { describe, expect, it, vi } from "vitest";
import {
  completionBody,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  reviewTurn,
  SETTLE_DISCARD,
  SETTLE_MERGE,
  served,
  setup,
  tick,
  typedReview,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { createTasksQueryTool } from "../pi/taskTools";
import type { CrewmateSpec } from "./crewSession";
import { REVIEW_BRIEF_OPENING } from "./intentBrief";
import { earlierPassText } from "./reportWakes";
import { PUSH_CONDITION_OWED } from "./reviewBrief";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

describe("the reviewed tier: the version a review reads (delivery rigor phase 2)", () => {
  const BUILDER_REPORT =
    "Intent: the meter test passes ten runs in a row. What changed: the test awaits the queue flush. Verified: pnpm test on the final commit; PR is green. Risk: low. Not done: nothing.";
  const HEAD = "0123456789abcdef0123456789abcdef01234567";
  /** The approved version of an earlier part a later part started on. */
  const APPROVED = "fedcba9876543210fedcba9876543210fedcba98";

  // INF-6225's builder committed on a second branch it checked out, leaving
  // the task's branch behind, and its reviews were blocked three times at
  // that branch: its review and its proof read the version it built.
  it("reviews and proves the commit a builder's working copy has checked out, not the task's branch left behind on another branch", async () => {
    const repo = gitRepo();
    try {
      const [builder, reviewer] = [fakeCrewmate(), fakeCrewmate()];
      const { supervisor, tasks, repos, specs } = setup(builder, {
        realWorkspace: true,
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId, started } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await started;
      await tick();
      await reportTurn(builder, taskId, BUILDER_REPORT);
      const task = tasks.get(taskId)!;
      const worktree = task.worktreeDir;
      if (!worktree || !task.branch) throw new Error(`${taskId} has no working copy yet.`);
      const run = (...args: string[]) =>
        execFileSync(
          "git",
          ["-C", worktree, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
          { encoding: "utf8" },
        ).trim();
      const left = run("rev-parse", "HEAD");
      run("switch", "--quiet", "-c", `${task.branch}-dev`);
      writeFileSync(join(worktree, "meter.test.ts"), "await queue.flush();\n");
      run("add", "meter.test.ts");
      run("commit", "-m", "fix: await the queue flush");
      const built = run("rev-parse", "HEAD");
      expect(run("rev-parse", task.branch)).toBe(left);

      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: taskId },
      });
      await vi.waitFor(() => expect(reviewer.promptCalls[0]).toContain(`${task.branch}-dev`));
      expect(tasks.get(reviewId)?.delivery?.headSha).toBe(built);
      expect(tasks.get(reviewId)?.prompt).toContain(`at head ${built}`);
      expect(tasks.get(reviewId)?.prompt).toContain('- "meter.test.ts"');

      await specs[0]!.onReport!("Planned the proof.", undefined, {
        validation: {
          kind: "plan",
          previousRevision: 0,
          reason: "The meter test has no running surface.",
          scenarios: [],
        },
      });
      await specs[0]!.onReport!("Ran the proof.", undefined, {
        validation: {
          kind: "run",
          id: "meter",
          head: built,
          scenarioRevision: 1,
          completion: "complete",
          verdict: "no-surface",
          reason: "The meter test has no running surface.",
          observations: [],
          evidence: [],
        },
      });
      expect(tasks.get(taskId)?.delivery?.liveValidation?.runs.map((entry) => entry.head)).toEqual([
        built,
      ]);
    } finally {
      repo.dispose();
    }
  });

  // INF-2625's plan, the crew supervisor's third step, moves the review's
  // settling out of the supervisor: a typed verdict counts only for the
  // commit the review was assigned before the turn that reported it.
  it("records no verdict typed for a commit the review was not assigned at its turn's end, and none when no commit is assigned", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, ops, workspace, specs } = setup(builder, {
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await tick();
      await reportTurn(builder, builderId, BUILDER_REPORT);
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const { taskId: reviewId } = await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      seedDelivery(tasks, builderId, { liveValidation: noSurfaceProof(HEAD, reviewId) });
      seedDelivery(tasks, reviewId, {
        validationAssignment: { head: HEAD, revision: 1, scenarioRevision: 1, effects: [] },
      });
      const unstated = (words: string) =>
        served({
          facts: {
            kind: "review-unstated",
            task: { id: reviewId, title: "Review: Fix the meter test" },
            builder: { id: builderId, title: "Fix the meter test" },
            crewmate: "crewmate 2",
            excerpt: words,
          },
        });

      // The builder's newer commit arrives while the reviewer reads: the
      // review is assigned that commit before its turn ends.
      const NEWER = "fedcba9876543210fedcba9876543210fedcba98";
      await specs[1]!.onReport!("Reviewed the meter test.", undefined, {
        validation: typedReview(tasks, reviewId, { code: "clear" }),
      });
      seedDelivery(tasks, reviewId, { headSha: NEWER });
      await reportTurn(reviewer, reviewId, "Reviewed the meter test.");
      await vi.waitFor(() =>
        expect(ops).toContain(
          unstated(
            "The typed review names 0123456, not the assigned commit fedcba9. Steer the reviewer to review the assigned commit.",
          ),
        ),
      );
      expect(tasks.get(builderId)?.delivery?.reviewVerdict).toBeUndefined();
      expect(tasks.get(reviewId)?.status).toBe("active");

      // A review left with no assigned commit records nothing either.
      seedDelivery(tasks, reviewId, { headSha: HEAD });
      await supervisor.steer.steerCrewmate(reviewId, `re-review at head ${HEAD}`);
      await tick();
      await specs[1]!.onReport!("Reviewed it again.", undefined, {
        validation: typedReview(tasks, reviewId, { code: "clear" }),
      });
      seedDelivery(tasks, reviewId, { headSha: undefined });
      await reportTurn(reviewer, reviewId, "Reviewed it again.");
      await vi.waitFor(() =>
        expect(ops).toContain(
          unstated(
            "No assigned review commit is recorded. Steer the reviewer for a new review before accepting a verdict.",
          ),
        ),
      );
      expect(tasks.get(builderId)?.delivery?.reviewVerdict).toBeUndefined();
      expect(tasks.get(reviewId)?.status).toBe("active");
    } finally {
      repo.dispose();
    }
  });

  // INF-4517 piece 3 and the independent review's finding on it: a part built on an earlier
  // part's approved version is reviewed on its own difference against that version, still
  // after the earlier part merged as a squash commit.
  it("reviews a part built on an approved version against that version, after the earlier part merged too", async () => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const reviewer = fakeCrewmate();
      const { supervisor, tasks, repos, workspace } = setup(builder, {
        routedModel: { provider: "openai-codex", id: "gpt-5.5" },
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await supervisor.intake.commission({
        title: "Show the export in the panel",
        intent: intentOf("show it"),
        repoId: view.id,
      });
      await tick();
      await reportTurn(builder, builderId, BUILDER_REPORT);
      const base = tasks.create({ id: "base", title: "Add the export", prompt: "p", repoId: null });
      tasks.placement.setBuiltOn(builderId, {
        task: base.key,
        branch: "inf/export",
        head: APPROVED,
      });
      tasks.close(base.id, { status: "done", reason: "merged", actor: "host" });
      vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
      const builtOnAt = vi.fn(async () => APPROVED);
      Object.assign(workspace, { builtOnAt });

      await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("show it"),
        shape: { review_of: builderId },
      });
      await tick();
      expect(builtOnAt).toHaveBeenCalledWith(expect.any(String), APPROVED, HEAD);
      expect(workspace.reviewChangedFiles).toHaveBeenCalledWith(expect.any(String), HEAD, APPROVED);
      expect(reviewer.promptCalls[0]).toContain(`git diff ${APPROVED}...${HEAD}`);
    } finally {
      repo.dispose();
    }
  });

  // Intent: the captain chose to measure reviews from the project's working branch (PR #348):
  // the reviewer's brief names that branch's ref, the one the change reading measured from.
  it("names the project's working branch in the reviewer's diff while one is set", async () => {
    const repo = gitRepo();
    try {
      // staging lives in the project's folder, and a clone's copy of it as fetched from origin.
      execFileSync("git", ["-C", repo.dir, "branch", "staging"]);
      execFileSync("git", ["-C", repo.dir, "update-ref", "refs/remotes/origin/staging", "staging"]);
      const [builder, reviewer] = [fakeCrewmate(), fakeCrewmate()];
      const { supervisor, tasks, repos } = setup(builder, {
        realWorkspace: true,
        crewmates: [reviewer],
      });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr", workingBranch: "staging" });
      const { taskId, started } = await supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
        shape: { rigor_ask: "reviewed" },
      });
      await started;
      await tick();
      await reportTurn(builder, taskId, BUILDER_REPORT);
      const worktree = tasks.get(taskId)?.worktreeDir;
      if (!worktree) throw new Error(`${taskId} has no working copy yet.`);
      const run = (...args: string[]) =>
        execFileSync(
          "git",
          ["-C", worktree, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
          { encoding: "utf8" },
        ).trim();
      writeFileSync(join(worktree, "meter.test.ts"), "await queue.flush();\n");
      run("add", "meter.test.ts");
      run("commit", "-m", "fix: await the queue flush");
      const built = run("rev-parse", "HEAD");

      await supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: taskId },
      });
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
      const brief = reviewer.promptCalls[0] ?? "";
      expect(brief).toContain(`git diff refs/remotes/origin/staging...${built}`);
      expect(brief).toContain(
        `Changed-file checklist at ${built} (committed paths against refs/remotes/origin/staging, the branch work goes into where the project lives now):`,
      );
      expect(brief).toContain('- "meter.test.ts"');
    } finally {
      repo.dispose();
    }
  });
});

// INF-3141 (the captain's direction 1, "Show the version everywhere and fix
// the stuck reviewer"): a review's verdict, its refusal, its ask and every
// screen that shows a pass are bound to the version the review read.
describe("a review bound to the version it read (INF-3141)", () => {
  const OLD = "0123456789abcdef0123456789abcdef01234567";
  const NEW = "fedcba9876543210fedcba9876543210fedcba98";

  async function commissioned() {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer] });
    const repo = gitRepo();
    const { repo: view } = await env.repos.setup({
      kind: "adopt",
      path: repo.dir,
      name: repo.name,
    });
    env.repos.configure(view.id, { delivery: "direct-pr" });
    const { taskId: builderId } = await env.supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
      repoId: view.id,
    });
    await tick();
    await reportTurn(builder, builderId, "Intent: fix. Committed.");
    vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
    vi.mocked(env.workspace.taskWorkStatus).mockResolvedValueOnce({
      dirty: true,
      unlandedCommits: 0,
    });
    const asked = await env.supervisor.intake.commission({
      title: "Review",
      intent: intentOf("fix it"),
      shape: { review_of: builderId },
    });
    await tick();
    return { ...env, repo, builder, reviewer, builderId, reviewId: asked.taskId, asked };
  }

  it("names the assigned version on the ask, and moves a reviewer whose first turn failed to the builder's newer commit", async () => {
    const h = await commissioned();
    try {
      expect(h.asked.review).toEqual({ head: OLD, uncommitted: true });
      expect(h.tasks.get(h.reviewId)?.delivery?.headSha).toBe(OLD);

      h.reviewer.emit({ type: "turn_failed", taskId: h.reviewId, error: "Internal error" });
      h.reviewer.emit({ type: "turn_end", taskId: h.reviewId });
      h.reviewer.finishPrompt();
      await tick();
      expect(h.tasks.get(h.reviewId)?.outcome ?? null).toBeNull();

      vi.mocked(h.workspace.branchHead).mockResolvedValue(NEW);
      await h.supervisor.steer.steerCrewmate(h.reviewId, "Review the repaired version.");
      await tick();
      expect(h.tasks.get(h.reviewId)?.delivery?.headSha).toBe(NEW);
      expect(h.reviewer.promptCalls.at(-1)).toContain("Current review assignment");

      const stale = { ...typedReview(h.tasks, h.reviewId, { code: "clear" }), head: OLD };
      await expect(
        h.specs[1]!.onReport!("Reviewed.", undefined, { validation: stale }),
      ).rejects.toThrow(
        `version ${NEW.slice(0, 7)} at evidence revision ${stale.revision}; this record names ${OLD.slice(0, 7)}`,
      );
      await reviewTurn(h, h.reviewer, h.reviewId, "No findings.", { code: "clear" });
      expect(h.tasks.get(h.builderId)?.delivery).toMatchObject({
        reviewVerdict: "pass",
        reviewSha: NEW,
      });
    } finally {
      h.repo.dispose();
    }
  });

  // INF-4201 piece 2 (the captain's approved plan): a restarted reviewer reads its review
  // section once, at the current version, and keeps the rest of its first brief once.
  // INF-9584 part 6: the same holds for a reviewer whose runtime's switch serves commands.
  it.each([
    ["the builder's head moved", NEW, false],
    ["the head stayed put", OLD, false],
    ["the builder's head moved, served commands", NEW, true],
    ["the head stayed put, served commands", OLD, true],
  ])("serves a restarted reviewer its brief once when %s", async (_case, head, commands) => {
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, {
      crewmates: [reviewer, fresh],
      ...(commands
        ? {
            appToolCommands: () => true,
            taskCommands: {
              grant: () => ({ env: {}, path: [] }),
              grantAppTools: () => ({ env: {}, path: [] }),
            },
          }
        : {}),
    });
    const repo = gitRepo();
    try {
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      await reportTurn(builder, builderId, "Intent: fix. Committed.");
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      expect(reviewer.promptCalls).toHaveLength(1);
      vi.mocked(env.workspace.branchHead).mockResolvedValue(head);
      reviewer.emit({
        type: "turn_failed",
        taskId: reviewId,
        error: "This request exceeds the context window.",
        contextOverflow: true,
      });
      reviewer.emit({ type: "turn_end", taskId: reviewId });
      reviewer.finishPrompt();
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      const prompt = fresh.promptCalls[0] ?? "";
      expect(prompt).toContain("Your conversation has restarted");
      expect(prompt.split(REVIEW_BRIEF_OPENING)).toHaveLength(2);
      expect(prompt.split("Assigned live-validation record:")).toHaveLength(2);
      expect(prompt).toContain(`Review branch ${env.tasks.get(builderId)?.branch} at head ${head}`);
      // The review's basis, the builder it reads, is a section of the brief after the review section.
      expect(prompt.split("This work is grounded in ")).toHaveLength(2);
      expect(prompt.indexOf("This work is grounded in ")).toBeLessThan(
        prompt.indexOf(REVIEW_BRIEF_OPENING),
      );
      expect(prompt.includes("infinitary-task-axi report")).toBe(commands);
    } finally {
      repo.dispose();
    }
  });

  // Issue #703: every retry of a provider-failed review turn re-added the whole assignment to a
  // conversation that already held it (docs/inbox.md, "The honest retry").
  it("sends a review assignment its conversation already read only once through a provider's failures", async () => {
    const h = await commissioned();
    try {
      const assignment = "Current review assignment";
      const fail = async () => {
        h.reviewer.emit({
          type: "turn_failed",
          taskId: h.reviewId,
          error: "Codex error: An error occurred while processing your request. Please try again.",
        });
        h.reviewer.emit({ type: "turn_end", taskId: h.reviewId });
        h.reviewer.finishPrompt();
        await tick();
      };
      const read = () => {
        const text = h.reviewer.promptCalls.at(-1) ?? "";
        const order = h.reviewer.promptOrders.at(-1);
        h.reviewer.emit({
          type: "input_read",
          textSha256: createHash("sha256").update(text).digest("hex"),
          ...(order ? { order } : {}),
        });
      };
      const retry = async (calls: number) => {
        await vi.advanceTimersByTimeAsync(16 * 60_000);
        await h.supervisor.watch.sweepInbox(Date.now());
        await tick();
        await vi.waitFor(() => expect(h.reviewer.promptCalls).toHaveLength(calls));
      };
      // After a first report, each later turn is served the current assignment.
      await reportTurn(h.reviewer, h.reviewId, "Still reading the meter test.");
      await h.supervisor.steer.steerCrewmate(h.reviewId, "Look at the meter test again.");
      await tick();
      const moved = h.reviewer.promptCalls.length;
      expect(h.reviewer.promptCalls.at(-1)).toContain(assignment);
      // Never read: the retry carries it again.
      await fail();
      await retry(moved + 1);
      expect(h.reviewer.promptCalls.at(-1)).toContain(assignment);
      // Read, then failed: the conversation holds it, so the retries leave it out.
      read();
      await fail();
      await retry(moved + 2);
      read();
      await fail();
      await retry(moved + 3);
      expect(h.reviewer.promptCalls.slice(moved + 1).filter((p) => p.includes(assignment))).toEqual(
        [],
      );
    } finally {
      h.repo.dispose();
    }
  });

  // INF-11899's plan, part b: a reviewer conversation that read its assignment is handed only
  // what changed since, and a conversation that starts over reads the whole assignment, with
  // none of the builder's reports.
  it("hands a reviewer that read its assignment only the changed validation entries, and a restart the whole assignment without the builder's reports", async () => {
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { crewmates: [reviewer, fresh] });
    const repo = gitRepo();
    try {
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      const earlier = "Intent: fix. The first attempt awaited a timer, which the flush replaced.";
      await reportTurn(builder, builderId, earlier);
      await env.supervisor.steer.steerCrewmate(builderId, "Await the flush instead.");
      await tick();
      await reportTurn(builder, builderId, "Intent: fix. Committed the flush.");
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      const brief = reviewer.promptCalls[0] ?? "";
      expect(brief).not.toContain("Intent: fix. Committed the flush.");
      expect(brief).not.toContain(earlier);
      expect(brief).toContain(
        "Its reports are on its record, 2 so far. Your review is independent of them, and your assignment serves none.",
      );
      const read = () =>
        reviewer.emit({
          type: "input_read",
          textSha256: createHash("sha256")
            .update(reviewer.promptCalls.at(-1) ?? "")
            .digest("hex"),
          ...(reviewer.promptOrders.at(-1) ? { order: reviewer.promptOrders.at(-1) } : {}),
        });
      const scenario = (id: string, action: string) => ({
        id,
        source: "The user's words: fix it",
        importance: "required" as const,
        action,
        expected: "The meter test passes ten runs in a row.",
        adverse: "A slow queue flush.",
        environment: "The project's own test runner.",
        signal: "Ten passing runs in the kept transcript.",
        boundary: "The meter test.",
      });
      const plan = (previousRevision: number, flush: string) =>
        env.specs[0]!.onReport!("Planned the proof.", undefined, {
          validation: {
            kind: "plan",
            previousRevision,
            reason: "The meter test's own runs prove the fix.",
            scenarios: [
              scenario("meter-runs", "Run the meter test ten times."),
              scenario("slow-flush", flush),
            ],
          },
        });
      read();
      await reportTurn(reviewer, reviewId, "Reading the meter test.");
      await plan(0, "Run the meter test with a slow flush.");
      await env.supervisor.steer.steerCrewmate(reviewId, "The builder planned its proof.");
      await tick();
      const first = reviewer.promptCalls.at(-1) ?? "";
      // The conversation read no record before, so the new record comes whole, and nothing else.
      expect(first).toContain("Your review assignment changed since you last read it");
      expect(first.split("Assigned live-validation record:")).toHaveLength(2);
      expect(first).not.toContain(REVIEW_BRIEF_OPENING);
      expect(first).not.toContain("Intent: fix. Committed the flush.");
      // The plan moves the push condition from confirming the pre-push checks to owing them.
      expect(first).toContain(PUSH_CONDITION_OWED);
      read();
      await reportTurn(reviewer, reviewId, "Read the plan.");
      await plan(1, "Run the meter test with a flush that takes a second.");
      await env.supervisor.steer.steerCrewmate(reviewId, "The builder reworded a scenario.");
      await tick();
      const second = reviewer.promptCalls.at(-1) ?? "";
      expect(second).toContain(
        `- scenario slow-flush: ${JSON.stringify(scenario("slow-flush", "Run the meter test with a flush that takes a second."))}`,
      );
      expect(second).not.toContain("- scenario meter-runs: ");
      expect(second).not.toContain("Assigned live-validation record:");
      expect(second).not.toContain(PUSH_CONDITION_OWED);
      expect(second).toMatch(
        /Left out as unchanged since your last read: [^\n]*the push condition/,
      );
      // The lookup each served pointer names, through the reviewer's own tasks tool.
      const lookup = async (served: string) => {
        const [, key, field] =
          /read them with tasks(?:, key ([^,\s]+))?(?:, field (\w+))?/.exec(served) ?? [];
        const query = env.specs.findLast((spec) => spec.taskId === reviewId)?.onQueryTasks;
        if (!query) throw new Error("The reviewer has no tasks tool.");
        const builderKey = env.tasks.get(builderId)?.key ?? builderId;
        return (await createTasksQueryTool(query).run({ key: key ?? builderKey, field })).text;
      };
      const entries = await lookup(second);
      expect(entries).not.toContain("Intent: fix. Committed the flush.");
      expect(entries).toContain('"slow-flush"');

      reviewer.emit({
        type: "turn_failed",
        taskId: reviewId,
        error: "This request exceeds the context window.",
        contextOverflow: true,
      });
      reviewer.emit({ type: "turn_end", taskId: reviewId });
      reviewer.finishPrompt();
      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      const restarted = fresh.promptCalls[0] ?? "";
      expect(restarted.split("Assigned live-validation record:")).toHaveLength(2);
      expect(restarted).toContain('"id":"meter-runs"');
      expect(restarted).not.toContain("Intent: fix. Committed the flush.");
      expect(restarted).not.toContain(earlier);
      expect(restarted).not.toContain("Your review assignment changed since you last read it");
      expect(restarted).toContain("also holds 1 earlier scenario revision");
      const revisions = await lookup(restarted);
      expect(revisions).toContain("Run the meter test with a slow flush.");
      expect(revisions).not.toContain("Intent: fix. Committed the flush.");
    } finally {
      repo.dispose();
    }
  });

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
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      const built = "Intent: fix. Verified: the meter test passed ten runs on the final commit.";
      await reportTurn(builder, builderId, built);
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      expect(reviewer.promptCalls).toHaveLength(1);
      await reviewTurn(env, reviewer, reviewId, "F1: the flush is never awaited.", {
        code: "findings",
        findings: [
          {
            id: "F1",
            severity: "warning",
            file: "meter.test.ts",
            line: 3,
            text: "The flush is never awaited.",
            action: "auto-fix",
          },
        ],
      });
      await vi.waitFor(() => expect(builder.promptCalls.at(-1)).toContain("Auto-fix findings"));
      const answer = "F1 is already awaited one line up; nothing to commit.";
      await env.specs[0]?.onReport?.(answer);
      await reportTurn(builder, builderId, answer);

      await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
      expect(reviewer.promptCalls).toHaveLength(1);
      expect(env.tasks.get(reviewId)?.sessionFile).toBe("/tmp/s2.jsonl");
      const { shape } = env.sessionSpecs.findLast((spec) => spec.owner === reviewId)!;
      expect(shape).toMatchObject({ turns: "rolling", record: { fresh: true } });
      expect(shape.turns === "rolling" ? shape.record.resume : "one-shot").toBeUndefined();
      const round = fresh.promptCalls[0] ?? "";
      expect(round).toContain("a new review round opens a new conversation");
      expect(round).not.toContain("You are continuing your task");
      expect(round.split(REVIEW_BRIEF_OPENING)).toHaveLength(2);
      expect(round.split("Assigned live-validation record:")).toHaveLength(2);
      expect(round).not.toContain("Your review assignment changed since you last read it");
      expect(round).not.toContain(built);
      expect(round).not.toContain("The builder's report");
      expect(round).toContain(`Host handoff from ${env.tasks.get(builderId)?.key}`);
      expect(round).toContain(answer);
      // The review's Activity line for the new conversation follows the reader's language.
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

  it("serves a third round's conversation each earlier finding and the builder's answer to it", async () => {
    const builder = fakeCrewmate();
    const env = setup(builder, { crewmates: [fakeCrewmate()] });
    const repo = gitRepo();
    try {
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      await reportTurn(builder, builderId, "Intent: fix. Verified: ten runs on the final commit.");
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      const finding = (id: string, text: string) => ({
        id,
        severity: "warning" as const,
        file: "meter.test.ts",
        line: 3,
        text,
        action: "auto-fix" as const,
      });
      const round = async (id: string, text: string, answer: string) => {
        const fixes = builder.promptCalls.length;
        await reviewTurn(env, env.conversationOf(reviewId), reviewId, text, {
          code: "findings",
          findings: [finding(id, text)],
        });
        await vi.waitFor(() => expect(builder.promptCalls.length).toBeGreaterThan(fixes));
        const opened = env.conversationsOf(reviewId).length;
        await env.specs[0]?.onReport?.(answer);
        await reportTurn(builder, builderId, answer);
        await vi.waitFor(() => expect(env.conversationsOf(reviewId)).toHaveLength(opened + 1));
        await vi.waitFor(() => expect(env.conversationOf(reviewId).promptCalls).toHaveLength(1));
      };
      const disputed = "F1 is already awaited one line up; nothing to commit.";
      await round("F1", "The flush is never awaited.", disputed);
      const fixed = "F2: the comment now names the queue it flushes.";
      await round("F2", "The comment names no queue.", fixed);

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
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      await reportTurn(builder, builderId, "Intent: fix. Verified: ten runs on the final commit.");
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      await reviewTurn(env, reviewer, reviewId, "F1: the flush is never awaited.", {
        code: "findings",
        findings: [
          {
            id: "F1",
            severity: "warning",
            file: "meter.test.ts",
            line: 3,
            text: "The flush is never awaited.",
            action: "auto-fix",
          },
        ],
      });
      await vi.waitFor(() => expect(builder.promptCalls.at(-1)).toContain("Auto-fix findings"));
      const roundLines = () =>
        env.tasks
          .timeline(reviewId)
          .filter((event) => (event.data?.said as Said | undefined)?.m === "restartReviewRound");
      const answer = "F1 is already awaited one line up; nothing to commit.";
      await env.specs[0]?.onReport?.(answer);
      await reportTurn(builder, builderId, answer);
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
      expect(fresh.promptCalls[0]).toContain(answer);
      expect(roundLines()).toHaveLength(1);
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
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await tick();
      await reportTurn(builder, builderId, "Intent: fix. Verified: ten runs on the final commit.");
      vi.mocked(env.workspace.branchHead).mockResolvedValue(OLD);
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await tick();
      await reviewTurn(env, reviewer, reviewId, "F1: the flush is never awaited.", {
        code: "findings",
        findings: [
          {
            id: "F1",
            severity: "warning",
            file: "meter.test.ts",
            line: 3,
            text: "The flush is never awaited.",
            action: "auto-fix",
          },
        ],
      });
      await vi.waitFor(() => expect(builder.promptCalls.at(-1)).toContain("Auto-fix findings"));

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

  // INF-11899's plan, part b: a handoff after the builder's head moved lists the commits and
  // paths since the head the reviewer conversation read, read through the host's own wiring.
  it("lists the commits and paths since the head a reviewer conversation read when the builder commits again", async () => {
    const builder = fakeCrewmate();
    const reviewer = fakeCrewmate();
    const env = setup(builder, { realWorkspace: true, crewmates: [reviewer] });
    const repo = gitRepo();
    try {
      const { repo: view } = await env.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      env.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId: builderId, started } = await env.supervisor.intake.commission({
        title: "Fix the meter test",
        intent: intentOf("fix it"),
        repoId: view.id,
      });
      await started;
      await tick();
      const worktree = env.tasks.get(builderId)?.worktreeDir;
      if (!worktree) throw new Error(`${builderId} has no working copy yet.`);
      const commit = (message: string, files: Record<string, string>) => {
        for (const [path, text] of Object.entries(files)) writeFileSync(join(worktree, path), text);
        const git = (...args: string[]) =>
          execFileSync(
            "git",
            ["-C", worktree, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
            { encoding: "utf8" },
          ).trim();
        git("add", "-A");
        git("commit", "-q", "-m", message);
        return git("rev-parse", "HEAD");
      };
      const first = commit("fix: await the queue flush", { "meter.test.ts": "await flush();\n" });
      await reportTurn(builder, builderId, "Intent: fix. Committed the flush.");
      const { taskId: reviewId } = await env.supervisor.intake.commission({
        title: "Review",
        intent: intentOf("fix it"),
        shape: { review_of: builderId },
      });
      await vi.waitFor(() => expect(reviewer.promptCalls[0]).toContain(`at head ${first}`));
      reviewer.emit({
        type: "input_read",
        textSha256: createHash("sha256")
          .update(reviewer.promptCalls[0] ?? "")
          .digest("hex"),
        ...(reviewer.promptOrders[0] ? { order: reviewer.promptOrders[0] } : {}),
      });
      await reportTurn(reviewer, reviewId, "Findings: the queue is never drained.");
      const fixed = commit("fix: drain the queue before the flush", {
        "meter.test.ts": "await drain();\nawait flush();\n",
        "queue.ts": "export const drain = async () => {};\n",
      });
      await env.supervisor.steer.steerCrewmate(reviewId, "The builder fixed the finding.");
      await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(2));
      const handoff = reviewer.promptCalls[1] ?? "";
      expect(handoff).toContain(
        `Commits since ${first}, newest first:\n- ${fixed.slice(0, 12)} fix: drain the queue before the flush\nPaths changed since ${first}:\n- "meter.test.ts"\n- "queue.ts"`,
      );
    } finally {
      repo.dispose();
    }
  });

  it("says a pass covers only an earlier version on the crew list, the builder's report and the merge card", async () => {
    const h = await commissioned();
    try {
      await reviewTurn(h, h.reviewer, h.reviewId, "No findings.", {
        code: "clear",
        risk: { level: "low", why: "one test file changed." },
      });
      expect(h.supervisor.facts.crewStatus(h.builderId)[0]?.review).toBe(
        `review passed at ${OLD.slice(0, 7)}`,
      );
      vi.mocked(h.workspace.branchHead).mockResolvedValue(NEW);
      seedDelivery(h.tasks, h.builderId, {
        prUrl: "https://github.com/o/r/pull/55",
        prNumber: 55,
        headSha: NEW,
        ci: "green",
        ciAt: Date.now(),
      });
      expect(h.supervisor.facts.crewStatus(h.builderId)[0]?.review).toBe(
        `review passed at ${OLD.slice(0, 7)} only, an earlier version than ${NEW.slice(0, 7)} on offer`,
      );
      await h.supervisor.steer.steerCrewmate(h.builderId, "Push and drive CI green.");
      await tick();
      await reportTurn(h.builder, h.builderId, "Repaired the flush after the pass.");
      const wake = h.ops.filter((line) => line.includes(`reported on task ${h.builderId}`)).at(-1);
      expect(wake).toContain(earlierPassText({ read: OLD, offered: NEW }));

      const cardId = await (h.specs[0] as CrewmateSpec).onCard?.({
        requiredActions: [],
        title: "The meter test is steady",
        body: completionBody(
          [
            "<h3>Intent</h3><p>The meter test passes ten runs in a row.</p>",
            "<h3>What changed</h3><p>The test awaits the queue flush.</p>",
            "<h3>Verified</h3><p>Reran the suite ten times.</p>",
            "<h3>Risk</h3><p>Low.</p>",
            "<h3>Not done</h3><p>Nothing.</p>",
          ].join(""),
        ),
        actions: [
          { id: "merge", label: "Merge PR", default: true, effect: SETTLE_MERGE },
          { id: "discard", label: "Discard", danger: true, effect: SETTLE_DISCARD },
        ],
      });
      await tick();
      const body = h.cards().find((entry) => entry.id === cardId)?.body ?? "";
      expect(body).toContain(
        `<span class="inf-foot-k">Review</span> <span class="${SETTLE_FACT_VALUE_CLASS}">${REVIEW_EARLIER_WORDS}</span>`,
      );
      expect(body).toContain(
        `Passed ${OLD.slice(0, 7)} · risk low. It does not cover ${NEW.slice(0, 7)}, the version on offer.`,
      );
    } finally {
      h.repo.dispose();
    }
  });
});
