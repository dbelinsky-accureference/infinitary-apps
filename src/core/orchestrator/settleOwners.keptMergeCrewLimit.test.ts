/**
 * A repair's independent assessment while the reviews' limit on running
 * crewmates is reached (docs/task-graph.md, "A limit on running crewmates"):
 * it waits for a seat, and the kept merge approval it reads for stands.
 * It drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts); the kept merge fixture
 * (tests/helpers/crewHarnessGit.ts) is a real project folder.
 */

import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import {
  APPROVED,
  kept,
  REPAIRED,
  repair,
  repairTurn,
} from "../../../tests/helpers/crewHarnessGit";
import { seedTask } from "../tasks/seedTask";
import { ASSESSMENT_BOUND_MS } from "./mergeAuthorization";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

describe("a kept merge's repair assessment at the reviews' limit", () => {
  it("holds a repair's assessment while the reviews' pool is full, its time running from its start", async () => {
    const harness = await kept({ crewLimit: () => ({ builders: null, reviews: 1 }) });
    seedTask(harness.tasks, {
      id: "other-review",
      title: "Review: another change",
      status: "running",
      shape: { kind: "review", kind_source: "host:review" },
    });
    await repairTurn(harness, async () => {
      harness.forge.headSha = REPAIRED;
      await harness.declare(repair("unknown"));
    });
    await vi.waitFor(() =>
      expect(harness.authorization()?.undecided?.assessment?.taskId).toBeDefined(),
    );
    const assessorId = harness.authorization()?.undecided?.assessment?.taskId ?? "";
    await vi.waitFor(() => expect(harness.tasks.get(assessorId)).toMatchObject({ status: "open" }));
    expect(harness.tasks.get(assessorId)?.shape?.placement_wait).toMatchObject({
      kind: "room",
      said: { m: "placeReviewLimitWaitHere", a: { count: "1" } },
    });
    expect(harness.reviewer.promptCalls).toHaveLength(0);

    // A wait for a seat past the assessment's bound does not end the approval.
    vi.setSystemTime(Date.now() + ASSESSMENT_BOUND_MS + 1);
    await repairTurn(harness, async () => {});
    expect(harness.authorization()).toMatchObject({
      status: "standing",
      undecided: { assessment: { taskId: assessorId } },
    });
    expect(harness.authorization()?.undecided?.assessment?.verdict).toBeUndefined();

    harness.tasks.turns.setActivity("other-review", "idle");
    await harness.supervisor.watch.sweepGates(Date.now());
    await vi.waitFor(() => expect(harness.reviewer.promptCalls).toHaveLength(1));
    const brief = harness.reviewer.promptCalls[0] ?? "";
    for (const head of [APPROVED, REPAIRED]) expect(brief).toContain(head);
    expect(brief).toContain("impact: none|changed-work|unknown");
    // Its bound runs from that start, so a read right after it keeps it.
    await repairTurn(harness, async () => {});
    expect(harness.tasks.get(assessorId)?.status).toBe("active");
    expect(harness.authorization()?.undecided?.assessment?.verdict).toBeUndefined();
  });
});
