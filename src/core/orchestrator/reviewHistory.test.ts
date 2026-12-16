// INF-993, the captain's direction B ("the app writes the history only"):
// INF-812's reviewer lost the captain's F5 and F6 answers when the first
// mate's retyped list said "none", and read an approved gap as unanswered.
// The app now writes every round, answer and gap answer into each reviewer
// turn and the first mate's findings wake. The fixture is INF-812's record.
import type { ChangeVersion } from "@shared/change";
import type { LiveValidation, ValidationScenario } from "@shared/liveValidation";
import type { ReviewHandoffData, RoundLines } from "@shared/provenance";
import { type ReviewFinding, renderFinding } from "@shared/rigor";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { renderReviewBrief } from "./intentBrief";
import {
  DECIDED_SO_FAR,
  renderReviewHistory,
  reviewHistory,
  reviewLogRounds,
} from "./reviewHistory";
import { withReviewRounds } from "./reviewLogRefresh";
import { renderWake } from "./wakes";

const FIRST = "d2be517a1c3f40b6a9e0d2be517a1c3f40b6a9e0";
const SECOND = "1cca114b2d3e40f5a6b7c1cca114b2d3e40f5a6b";
const f5: ReviewFinding = {
  id: "F5",
  severity: "warning",
  file: "src/core/programs/runner.ts",
  line: 212,
  text: "A script that returns none falls back to the default branch instead of shipping nothing.",
  action: "ask-user",
};
const f6: ReviewFinding = {
  id: "F6",
  severity: "warning",
  file: "src/core/programs/runner.ts",
  line: 88,
  text: "The comments claim script-size and result-size limits the code never enforces.",
  action: "ask-user",
};
const f7: ReviewFinding = {
  id: "F7",
  severity: "error",
  file: "src/core/programs/journal.ts",
  line: 41,
  text: "A replay reads the journal before its last line is flushed.",
  action: "auto-fix",
};
const F5 = renderFinding(f5);
const version = (head: string): ChangeVersion => ({
  seq: 1,
  head,
  at: null,
  checks: null,
  review: null,
  story: null,
  consent: null,
});
const F6 = renderFinding(f6);
const destination = {
  host: "github.com",
  projectId: 1,
  fullName: "example-studio/evidence-sample",
  visibility: "public",
} as const;
const F7 = renderFinding(f7);

function typedReview(
  head: string,
  revision: number,
  findings: ReviewFinding[],
  at: number,
): LiveValidation["reviews"][number] {
  return {
    kind: "review",
    head,
    revision,
    code: "findings",
    findings,
    coverage: "complete",
    coverageReason: "The one scenario covers the captain's words.",
    effects: [],
    omitted: [],
    verdict: "inconclusive",
    reason: "The real model was not reached.",
    reviewer: "review",
    scenarioRevision: 1,
    stateRevision: 0,
    at,
  };
}

// The reread rules as an earlier build wrote them after the builder's report, before
// reread handoffs recorded where the report sits.
const EARLIER_REREAD_RULES =
  "Read the builder's changed head, evidence revision or validation state assigned to this turn, and the captain's newest answer on your Review finding card in the history. When nothing changed since your last verdict and no answer of the captain's is new, this is the builder's answer to your findings at the same version, such as a dispute or a fix only the first mate can route: judge it and record a typed review at this head, keeping each finding the answer leaves open and dropping one it settles. A finding you keep that this answer disputes, or says it cannot make, becomes an ask-user finding for the captain, never the same auto-fix again. A code pass already recorded at this head makes this a proof read only. A finding you settled without asking that the builder's report disputes becomes an ask-user finding in your review. Read only the difference after an earlier code pass. The review history carries the captain's latest decisions. Report your typed review; the host delivers it directly to the builder. Escalate only a decision or a handoff you cannot complete. The project's instructions, a check that asks for a person and the captain's words come before this handoff: when one says to pause or ask before it goes on, go no further and report with stop, why naming that instruction, check or words and until naming what starts it again.";

const realModel: ValidationScenario = {
  id: "real-model",
  source: "The captain's words: run a program end to end",
  importance: "required",
  action: "Run a program whose script asks the captain on a card, on a real model",
  expected: "The card shows and the program waits for the answer",
  adverse: "The program finishes without asking",
  environment: "This Mac with a signed-in model",
  signal: "The card on the stack",
  boundary: "A real model provider",
};
const approvedReason = "The only model sign-ins on this computer are the captain's own accounts.";

function proof(observedReason: string): LiveValidation {
  return {
    scenarioRevision: 1,
    scenarios: [realModel],
    plans: [{ revision: 1, reason: "First plan", scenarios: [realModel], at: 1_000 }],
    runs: [
      {
        kind: "run",
        id: "run-83c4f13",
        head: SECOND,
        scenarioRevision: 1,
        revision: 2,
        deviceId: null,
        at: 9_000,
        completion: "complete",
        verdict: "inconclusive",
        reason: "The real model was not reached.",
        observations: [
          {
            scenario: "real-model",
            result: "untested",
            live: false,
            actual: "Not run",
            evidence: [],
            standIns: ["The mock provider"],
            unproven: ["A real model's answer"],
            attempted: ["The mock provider run"],
            missingCapability: "A model sign-in the crew may use",
            reason: observedReason,
          },
        ],
        evidence: [],
      },
    ],
    reviews: [typedReview(FIRST, 1, [f5, f6], 1_900), typedReview(SECOND, 2, [f7], 12_900)],
    permissions: [
      {
        request: {
          kind: "gap",
          id: "gap-real-model",
          head: FIRST,
          scenario: "real-model",
          missingCapability: "A model sign-in the crew may use",
          reason: approvedReason,
          alternatives: [{ attempted: "The mock provider", result: "Proves no real model" }],
          remedies: ["The captain accepts the gap"],
        },
        scenario: realModel,
        state: "approved",
        at: 3_000,
        answer: { at: 3_500, action: "accept-gap", label: "Proceed without live proof" },
      },
    ],
  };
}

function inf812(observedReason: string) {
  let now = 1_000;
  const tasks = new TaskService({ db: freshDatabase(), now: () => now, strict: true });
  const tick = (ms = 1_000) => (now += ms);
  seedTask(tasks, { id: "builder", title: "Run programs as tasks", status: "idle" });
  seedTask(tasks, {
    id: "review",
    title: "Review: Run programs as tasks",
    status: "idle",
    parentId: "builder",
    shape: { kind: "review", kind_source: "host:review", basis: "builder" } as never,
  });
  seedDelivery(tasks, "builder", { liveValidation: proof(observedReason) });
  tick();
  tasks.turns.recordReport("review", { text: `verdict: findings\n${F5}\n${F6}\nrisk: medium` });
  seedDelivery(
    tasks,
    "builder",
    { reviewVerdict: "findings", reviewSha: FIRST },
    { kind: "review", text: "review findings", data: { reviewTaskId: "review" } },
  );
  tick();
  tasks.capture.recordCardRaised("builder", {
    cardId: "card-review-f5-f6",
    kind: "decision",
    title: "Review of INF-812: two findings",
  });
  tasks.capture.recordCardResolved("builder", {
    cardId: "card-review-f5-f6",
    title: "Review of INF-812: two findings",
    action: "decide",
    answers: [
      {
        name: "f5",
        values: ["keep"],
        labels: ["The program's branch is only the one its script returns"],
        changed: true,
      },
      {
        name: "f6",
        values: ["drop"],
        labels: ["Leave them out, and correct the comments that claim them"],
        changed: true,
      },
    ],
  });
  tick(10_000);
  tasks.turns.recordReport("review", { text: `verdict: findings\n${F7}\nrisk: medium` });
  seedDelivery(
    tasks,
    "builder",
    { reviewVerdict: "findings", reviewSha: SECOND },
    { kind: "review", text: "review findings", data: { reviewTaskId: "review" } },
  );
  const builder = tasks.get("builder");
  if (!builder) throw new Error("the builder was not seeded");
  return { tasks, builder, tick };
}

/**
 * An earlier build's review handoffs on `tasks`: the review's to the builder,
 * and the builder's rereads, whose record spans no answer.
 */
function earlierBuild(tasks: TaskService, lines?: RoundLines) {
  const key = tasks.get("builder")?.key ?? "builder";
  const reviewKey = tasks.get("review")?.key ?? "review";
  const steer = (taskId: string, text: string, handoff: ReviewHandoffData) =>
    tasks.turns.recordSteer(taskId, {
      text,
      actor: "supervisor",
      outcome: "delivered",
      via: "tool",
      decision: null,
      cardId: null,
      inboxId: null,
      handoff,
    });
  return {
    key,
    handoff: (stage: ReviewHandoffData["stage"], head: string, words: string) =>
      steer("builder", `Host handoff from ${reviewKey} at ${head}: ${words}`, {
        stage,
        head,
        from: reviewKey,
      }),
    reread: (answer: string) =>
      steer(
        "review",
        `Host handoff from ${key} at ${SECOND}: ${answer}${lines ? `\nThe host counted the whole change at ${SECOND}: +12 −3 lines.` : ""}\n${EARLIER_REREAD_RULES}`,
        { stage: "reread", head: SECOND, from: key, round: 2, ...(lines ? { lines } : {}) },
      ),
  };
}

describe("the review history the app writes (INF-993)", () => {
  it("keeps the captain's answers on earlier findings in a later round, oldest first", () => {
    const { tasks, builder } = inf812(approvedReason);
    const text = renderReviewHistory(reviewHistory(tasks, builder));
    const review = tasks.get("review")?.key;
    const order = [
      `Review ${review} returned findings at ${FIRST.slice(0, 7)}:`,
      F5,
      F6,
      'The captain chose "decide" on card "Review of INF-812: two findings"',
      `"The program's branch is only the one its script returns" (keep)`,
      `"Leave them out, and correct the comments that claim them" (drop)`,
      "The gap request gap-real-model",
      `Review ${review} returned findings at ${SECOND.slice(0, 7)}:`,
      F7,
    ].map((line) => text.indexOf(line));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain(
      `The gap request gap-real-model for scenario real-model at ${FIRST.slice(0, 7)} is approved ("Proceed without live proof"); it covers the latest run.`,
    );
  });

  it("keeps the builder's answer returned to its reviewer under the round it answers", () => {
    const { tasks } = inf812(approvedReason);
    const answer = "F7: the replay now waits for the flush; committed as 1cca114.";
    const key = tasks.get("builder")?.key ?? "builder";
    const lead = `Host handoff from ${key} at ${SECOND}: `;
    tasks.turns.recordSteer("review", {
      text: `${lead}${answer}\nRead the builder's changed head.`,
      actor: "supervisor",
      outcome: "delivered",
      via: "tool",
      decision: null,
      cardId: null,
      inboxId: null,
      handoff: {
        stage: "reread",
        head: SECOND,
        from: key,
        answer: { from: lead.length, to: lead.length + answer.length },
      },
    });
    const builder = tasks.get("builder");
    if (!builder) throw new Error("the builder was not seeded");
    const text = renderReviewHistory(reviewHistory(tasks, builder));
    expect(text).toContain(`- The builder ${key} answered: ${JSON.stringify(answer)}`);
    expect(text).toContain(F7);
    expect(text.indexOf(F7)).toBeLessThan(text.indexOf(answer));
    expect(text).not.toContain("Read the builder's changed head.");
  });

  it("gives the Review log each round's counts and only the words written for it, with the builder's answer", () => {
    const { tasks, tick } = inf812(approvedReason);
    const key = tasks.get("builder")?.key || "builder";
    const answer = "F7: the replay now waits for the flush; committed as 1cca114.";
    const published = "A replay now waits for the journal's last line.";
    const lead = `Host handoff from ${key} at ${SECOND}: `;
    tasks.turns.recordSteer("review", {
      text: `${lead}${answer}\nRead the builder's changed head.`,
      actor: "supervisor",
      outcome: "delivered",
      via: "tool",
      decision: null,
      cardId: null,
      inboxId: null,
      handoff: {
        stage: "reread",
        head: SECOND,
        from: key,
        answer: { from: lead.length, to: lead.length + answer.length },
        published,
      },
    });
    tick();
    const nit: ReviewFinding = {
      id: "F8",
      severity: "info",
      file: "src/core/programs/journal.ts",
      line: 7,
      text: "The flush helper's name reads as a write.",
      action: "auto-fix",
    };
    const validation = tasks.get("builder")?.delivery?.liveValidation;
    if (!validation) throw new Error("the builder's proof was not seeded");
    const THIRD = "9f0e8d7c6b5a49382716059f0e8d7c6b5a493827";
    const account = "One helper's name reads as a write.";
    seedDelivery(tasks, "builder", {
      liveValidation: {
        ...validation,
        reviews: [
          ...validation.reviews,
          { ...typedReview(THIRD, 3, [nit], 13_500), code: "clear", published: account },
        ],
      },
    });
    seedDelivery(
      tasks,
      "builder",
      { reviewVerdict: "pass", reviewSha: THIRD },
      { kind: "review", text: "review passed", data: { reviewTaskId: "review" } },
    );
    const builder = tasks.get("builder");
    if (!builder) throw new Error("the builder was not seeded");
    const review = tasks.get("review")?.key || "review";
    expect(reviewLogRounds(reviewHistory(tasks, builder))).toEqual([
      { review, verdict: "findings", counts: { blocking: 2, nits: 0 } },
      { review, verdict: "findings", counts: { blocking: 1, nits: 0 }, answer: { published } },
      { review, verdict: "pass", counts: { blocking: 0, nits: 1 }, findings: account },
    ]);
  });

  it("counts no findings on a clear review that reported none", () => {
    const { tasks, tick } = inf812(approvedReason);
    tick();
    const validation = tasks.get("builder")?.delivery?.liveValidation;
    if (!validation) throw new Error("the builder's proof was not seeded");
    const THIRD = "9f0e8d7c6b5a49382716059f0e8d7c6b5a493827";
    const { findings: _, ...clear } = {
      ...typedReview(THIRD, 3, [], 13_500),
      code: "clear" as const,
    };
    seedDelivery(tasks, "builder", {
      liveValidation: { ...validation, reviews: [...validation.reviews, clear] },
    });
    seedDelivery(
      tasks,
      "builder",
      { reviewVerdict: "pass", reviewSha: THIRD },
      { kind: "review", text: "review passed", data: { reviewTaskId: "review" } },
    );
    const builder = tasks.get("builder");
    if (!builder) throw new Error("the builder was not seeded");
    expect(reviewLogRounds(reviewHistory(tasks, builder)).at(-1)).toEqual({
      review: tasks.get("review")?.key || "review",
      verdict: "pass",
      counts: { blocking: 0, nits: 0 },
    });
  });

  it("tells the Review log an answer came back with no words written for it", () => {
    const { tasks } = inf812(approvedReason);
    const key = tasks.get("builder")?.key || "builder";
    const answer = "F7: fixed beside /home/example/private-work.";
    const lead = `Host handoff from ${key} at ${SECOND}: `;
    tasks.turns.recordSteer("review", {
      text: `${lead}${answer}\nRead the builder's changed head.`,
      actor: "supervisor",
      outcome: "delivered",
      via: "tool",
      decision: null,
      cardId: null,
      inboxId: null,
      handoff: {
        stage: "reread",
        head: SECOND,
        from: key,
        answer: { from: lead.length, to: lead.length + answer.length },
      },
    });
    const builder = tasks.get("builder");
    if (!builder) throw new Error("the builder was not seeded");
    expect(reviewLogRounds(reviewHistory(tasks, builder)).at(-1)?.answer).toEqual({});
  });

  // A reread an earlier build steered kept no span of the answer it carried: the words were
  // the lead, the builder's report, the host's line count when it had one, then the reread
  // rules. One that answered a fix handoff still reads as the builder's answer after an update,
  // a card answer between the two or not.
  it.each([
    ["with the host's line count", { added: 12, deleted: 3 }, false],
    ["without a line count", undefined, false],
    ["after the captain's card answer", undefined, true],
  ] as const)(
    "keeps the builder's answer an earlier build's reread carried (%s)",
    (_, lines, answered) => {
      const { tasks, builder } = inf812(approvedReason);
      const { key, handoff, reread } = earlierBuild(tasks, lines);
      handoff("fix", FIRST, "F7 is open.");
      if (answered) handoff("decision", FIRST, 'The captain chose "It waits".');
      const answer = "F7: the replay now waits for the flush;\ncommitted as 1cca114.";
      reread(answer);
      handoff("proof", SECOND, "The code passed.");
      if (answered) handoff("decision", SECOND, 'The captain chose "It waits".');
      const proved = "The planned proof is recorded at the reviewed commit.";
      reread(proved);
      const text = renderReviewHistory(reviewHistory(tasks, builder));
      expect(text).toContain(`- The builder ${key} answered: ${JSON.stringify(answer)}`);
      expect(text).not.toContain(proved);
      expect(text).not.toContain("Read the builder's changed head");
      expect(text).not.toContain("The host counted the whole change");
    },
  );

  it("keeps no builder's words an earlier build's reread carried after a verdict that handed the builder no fix", () => {
    const { tasks, builder } = inf812(approvedReason);
    const { handoff, reread } = earlierBuild(tasks);
    handoff("fix", FIRST, "F7 is open.");
    const answer = "F7: the replay now waits for the flush; committed as 1cca114.";
    reread(answer);
    seedDelivery(
      tasks,
      "builder",
      { reviewVerdict: "findings", reviewSha: SECOND },
      { kind: "review", text: "review findings", data: { reviewTaskId: "review" } },
    );
    handoff("decision", SECOND, 'The captain chose "It waits".');
    const account = "Kept the held batch waiting, as the captain chose.";
    reread(account);
    const text = renderReviewHistory(reviewHistory(tasks, builder));
    expect(text).toContain(answer);
    expect(text).not.toContain(account);
  });

  // INF-1824 (the captain's answer to its question 6): an accepted gap is
  // kept by the check's id, so INF-812's reworded reason no longer ends it.
  it("says an approved gap still covers the latest run after its reason is reworded, as INF-812's was", () => {
    const { tasks, builder } = inf812(
      "The only model sign-ins here are the captain's own accounts.",
    );
    expect(renderReviewHistory(reviewHistory(tasks, builder))).toContain(
      'is approved ("Proceed without live proof"); it covers the latest run.',
    );
  });

  it("rides the reviewer's assignment and the first mate's findings wake", () => {
    const { tasks, builder } = inf812(approvedReason);
    const history = reviewHistory(tasks, builder);
    const brief = renderReviewBrief(
      { goal: "Review", userWords: "run a program as a task" },
      "direct-pr",
      {
        builderTitle: builder.title,
        branch: "fm/task-builder",
        headSha: SECOND,
        builder: builder.key || builder.id,
        changedFiles: ["src/core/programs/journal.ts"],
        history,
      },
    );
    expect(brief).toContain(`${renderReviewHistory(history)}\n`);
    const wake = renderWake({
      facts: {
        kind: "review-verdict",
        task: { id: "review", title: "Review: Run programs as tasks" },
        builder: { id: "builder", title: builder.title },
        crewmate: "crewmate 2",
        verdict: "findings",
        excerpt: `verdict: findings ${F7}`,
        cards: [],
        history,
      },
    });
    expect(wake).toContain(renderReviewHistory(history));
    expect(wake).toContain("Leave them out, and correct the comments that claim them");
  });

  it("writes on each pull request only the rounds of its own change", () => {
    const { tasks } = inf812(approvedReason);
    const THIRD = "9f0e8d7c6b5a49382716059f0e8d7c6b5a493827";
    seedDelivery(
      tasks,
      "builder",
      { reviewVerdict: "findings", reviewSha: THIRD },
      { kind: "review", text: "review findings", data: { reviewTaskId: "review" } },
    );
    const own = "fm/task-builder";
    const phone = "fm/task-builder-phone";
    const reader = {
      timeline: (id: string) => tasks.timeline(id),
      resolve: (ref: string) => {
        const record = tasks.resolve(ref);
        return record?.id === "builder" ? { ...record, branch: own } : record;
      },
      graph: tasks.graph,
      changesFor: () => [
        { head: { branch: own }, versions: [version(FIRST)] },
        { head: { branch: phone }, versions: [version(SECOND)] },
      ],
    };
    const titles = (branch: string, head: string) =>
      withReviewRounds(reader, "builder", "", destination, { branch, head }).match(
        /(?<=<summary>).*(?=<\/summary>)/g,
      );
    expect(titles(own, FIRST)).toEqual([
      "Round 1: changes requested (2 blocking, 0 nits)",
      "Round 2: changes requested (counts not recorded)",
    ]);
    expect(titles(phone, SECOND)).toEqual(["Round 1: changes requested (1 blocking, 0 nits)"]);
  });

  it("gives a round at a version two changes hold to the change whose branch it read, and a saved one to the task's own", () => {
    const tasks = new TaskService({ db: freshDatabase(), now: () => 1, strict: true });
    const builder = seedTask(tasks, { id: "builder", title: "New work", status: "idle" });
    seedTask(tasks, {
      id: "review",
      title: "Review: New work",
      status: "idle",
      parentId: "builder",
      shape: { kind: "review", kind_source: "host:review", basis: "builder" },
    });
    const own = builder.branch ?? "";
    const phone = `${own}-phone`;
    const reader = {
      timeline: (id: string) => tasks.timeline(id),
      resolve: (ref: string) => tasks.resolve(ref),
      graph: tasks.graph,
      changesFor: () => [
        { head: { branch: own }, versions: [version(FIRST)] },
        { head: { branch: phone }, versions: [version(FIRST)] },
      ],
    };
    const round = (reviewVerdict: "pass" | "findings", reviewSha: string, reviewBranch?: string) =>
      seedDelivery(
        tasks,
        "builder",
        { reviewVerdict, reviewSha },
        {
          kind: "review",
          text: `review ${reviewVerdict}`,
          data: { reviewTaskId: "review", ...(reviewBranch ? { reviewBranch } : {}) },
        },
      );
    round("findings", FIRST);
    round("pass", FIRST, phone);
    round("findings", SECOND, phone);
    const titles = (branch: string) =>
      withReviewRounds(reader, "builder", "", destination, { branch, head: FIRST }).match(
        /(?<=<summary>).*(?=<\/summary>)/g,
      );
    expect(titles(own)).toEqual(["Round 1: changes requested (counts not recorded)"]);
    expect(titles(phone)).toEqual([
      "Round 1: passed (counts not recorded)",
      "Round 2: changes requested (counts not recorded)",
    ]);
  });

  /** A pass a review read on the task's own branch at SECOND, which only the phone branch's change holds. */
  function readOnOwnBranch(told: boolean) {
    const tasks = new TaskService({ db: freshDatabase(), now: () => 1, strict: true });
    const builder = seedTask(tasks, { id: "builder", title: "New work", status: "idle" });
    seedTask(tasks, {
      id: "review",
      title: "Review: New work",
      status: "idle",
      parentId: "builder",
      shape: { kind: "review", kind_source: "host:review", basis: "builder" },
    });
    const own = builder.branch ?? "";
    const phone = `${own}-phone`;
    const story = {
      revisions: [{ revision: 1, title: "feat: new work" }],
      published: { revision: 1, state: "confirmed" as const, number: 23 },
    };
    const reader = {
      timeline: (id: string) => tasks.timeline(id),
      resolve: (ref: string) => tasks.resolve(ref),
      graph: tasks.graph,
      changesFor: () => [
        { head: { branch: own }, versions: [{ ...version(FIRST), story: told ? story : null }] },
        { head: { branch: phone }, versions: [version(SECOND)] },
      ],
    };
    seedDelivery(
      tasks,
      "builder",
      { reviewVerdict: "pass", reviewSha: SECOND },
      { kind: "review", text: "review pass", data: { reviewTaskId: "review", reviewBranch: own } },
    );
    const logged = (branch: string, head: string) =>
      withReviewRounds(reader, "builder", "", destination, { branch, head }).includes(
        "<summary>Round 1: passed (counts not recorded)</summary>",
      );
    return { own, phone, logged };
  }

  it("keeps a round on the change of the branch its review read while that change's story is published", () => {
    const { own, phone, logged } = readOnOwnBranch(true);
    expect(logged(own, FIRST)).toBe(true);
    expect(logged(phone, SECOND)).toBe(false);
  });

  it("gives a round whose branch's change has no published story to the change holding its version", () => {
    const { phone, logged } = readOnOwnBranch(false);
    expect(logged(phone, SECOND)).toBe(true);
  });

  it("keeps a log a person wrote until the task has a recorded round, then clears it from a change with none", () => {
    const tasks = new TaskService({ db: freshDatabase(), now: () => 1, strict: true });
    const builder = seedTask(tasks, { id: "builder", title: "New work", status: "idle" });
    seedTask(tasks, {
      id: "review",
      title: "Review: New work",
      status: "idle",
      parentId: "builder",
      shape: { kind: "review", kind_source: "host:review", basis: "builder" },
    });
    const reader = {
      timeline: (id: string) => tasks.timeline(id),
      resolve: (ref: string) => tasks.resolve(ref),
      graph: tasks.graph,
      changesFor: () => [
        { head: { branch: "fm/task-builder-phone" }, versions: [version(SECOND)] },
      ],
    };
    const own = { branch: builder.branch ?? "", head: FIRST };
    const byHand =
      "Closes #24\n\n## Review log\n\n<details>\n<summary>Round 1: passed (0 blocking, 0 nits)</summary>\n\n</details>";
    expect(withReviewRounds(reader, "builder", byHand, destination, own)).toBe(byHand);
    seedDelivery(
      tasks,
      "builder",
      { reviewVerdict: "pass", reviewSha: SECOND },
      { kind: "review", text: "review pass", data: { reviewTaskId: "review" } },
    );
    expect(withReviewRounds(reader, "builder", byHand, destination, own)).toBe("Closes #24");
  });

  it("keeps the rounds of a record written before reviews were typed, with no findings", () => {
    const { tasks } = inf812(approvedReason);
    seedDelivery(tasks, "builder", { liveValidation: { ...proof(approvedReason), reviews: [] } });
    const builder = tasks.get("builder");
    if (!builder) throw new Error("the builder was not seeded");
    const rounds = reviewHistory(tasks, builder).filter((entry) => entry.kind === "round");
    expect(rounds.map((round) => round.head)).toEqual([FIRST, SECOND]);
    expect(rounds.map((round) => round.findings)).toEqual([[], []]);
  });

  it("writes nothing before anything was decided", () => {
    const tasks = new TaskService({ db: freshDatabase(), now: () => 1, strict: true });
    const builder = seedTask(tasks, { id: "b", title: "New work", status: "idle" });
    expect(reviewHistory(tasks, builder)).toEqual([]);
    const brief = renderReviewBrief({ goal: "Review", userWords: "do it" }, "direct-pr", {
      builderTitle: "New work",
      branch: "fm/task-b",
      headSha: SECOND,
      builder: "b",
      changedFiles: [],
      history: [],
    });
    expect(brief).not.toContain(DECIDED_SO_FAR);
  });
});
