/**
 * The limit on running crewmates (docs/task-graph.md, "A limit on running
 * crewmates"): a start waits in line while the crewmates of its pool already
 * running on its computer, or its project's builders anywhere, reach the
 * limit, and the ready sweep starts it once one of them stops running.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts) and reads the task records it leaves.
 */
import { type CrewLimit, NO_CREW_LIMIT } from "@shared/crewLimit";
import { placementCrewLimitWait, placementProjectCrewLimitWait } from "@shared/placement";
import type { WorkShape } from "@shared/routingPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import type { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

const REVIEW: WorkShape = { kind: "review", kind_source: "host:review" };
const HEAD = "0123456789abcdef0123456789abcdef01234567";

function harness(limit?: Partial<CrewLimit>) {
  return setup(fakeCrewmate(), limit ? { crewLimit: () => ({ ...NO_CREW_LIMIT, ...limit }) } : {});
}

type Seed = Omit<Parameters<typeof seedTask>[1], "id" | "title" | "status">;
const running = (tasks: TaskService, id: string, seed: Seed = {}) =>
  seedTask(tasks, { id, title: id, status: "running", ...seed });
const queued = (tasks: TaskService, id: string, seed: Seed = {}) =>
  seedTask(tasks, { id, title: id, status: "queued", ...seed });

/** A project kept on this computer, its rows saved as a person's Add project saves them. */
function project(h: ReturnType<typeof setup>, name: string) {
  return seedProject(h.db, {
    id: name,
    name,
    path: scratchDir(`infinitary-crew-limit-${name}-`),
    runsOn: null,
  });
}

describe("a limit on running crewmates", () => {
  it("holds a builder while this computer runs its limit, and starts it on the sweep once one goes idle", async () => {
    const { supervisor, tasks } = harness({ builders: 2 });
    running(tasks, "a");
    running(tasks, "b");
    queued(tasks, "c");
    await supervisor.starts.dispatchQueuedTask("c");
    expect(tasks.get("c")).toMatchObject({ status: "open", startPolicy: "when-ready" });
    expect(tasks.get("c")?.shape?.placement_wait).toMatchObject(
      placementCrewLimitWait("builders", 2, null),
    );

    tasks.turns.setActivity("a", "idle");
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get("c")?.status).toBe("active");
  });

  it("counts reviews in their own pool", async () => {
    const { supervisor, tasks } = harness({ builders: 2, reviews: 1 });
    running(tasks, "builder");
    running(tasks, "review", { shape: REVIEW });
    queued(tasks, "next-review", { shape: REVIEW });
    queued(tasks, "next-builder");
    await supervisor.starts.dispatchQueuedTask("next-review");
    await supervisor.starts.dispatchQueuedTask("next-builder");
    expect(tasks.get("next-review")?.status).toBe("open");
    expect(tasks.get("next-review")?.shape?.placement_wait).toMatchObject(
      placementCrewLimitWait("reviews", 1, null),
    );
    expect(tasks.get("next-builder")?.status).toBe("active");
  });

  it("starts a review while builders are at their limit", async () => {
    const { supervisor, tasks } = harness({ builders: 1 });
    running(tasks, "builder");
    queued(tasks, "review", { shape: REVIEW });
    await supervisor.starts.dispatchQueuedTask("review");
    expect(tasks.get("review")?.status).toBe("active");
  });

  it("puts a review it opened back in line while reviews are at their limit, and starts it once one goes idle", async () => {
    const { supervisor, tasks, workspace } = harness({ reviews: 1 });
    const builder = await supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
    });
    await builder.started;
    await tick();
    running(tasks, "other-review", { shape: REVIEW });
    vi.mocked(workspace.branchHead).mockResolvedValue(HEAD);
    const { taskId } = await supervisor.intake.commissionReview(
      { title: "Review: Fix the meter test", intent: intentOf("fix it") },
      builder.taskId,
    );
    expect(tasks.get(taskId)).toMatchObject({ status: "open", startPolicy: "when-ready" });
    expect(tasks.get(taskId)?.shape?.placement_wait).toMatchObject(
      placementCrewLimitWait("reviews", 1, null),
    );

    tasks.turns.setActivity("other-review", "idle");
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get(taskId)?.status).toBe("active");
  });

  it("holds a project's builder at the project's limit while another project's builder and its own review start", async () => {
    const h = harness();
    const { supervisor, tasks, repos } = h;
    const ledger = project(h, "ledger");
    const meter = project(h, "meter");
    repos.configure(ledger.id, { crewLimit: 1 });
    running(tasks, "ledger-running", { repoId: ledger.id, deviceId: "mini" });
    queued(tasks, "ledger-next", { repoId: ledger.id });
    queued(tasks, "meter-next", { repoId: meter.id });
    queued(tasks, "ledger-review", { repoId: ledger.id, shape: REVIEW });
    await supervisor.starts.dispatchQueuedTask("ledger-next");
    await supervisor.starts.dispatchQueuedTask("meter-next");
    await supervisor.starts.dispatchQueuedTask("ledger-review");
    expect(tasks.get("ledger-next")?.status).toBe("open");
    expect(tasks.get("ledger-next")?.shape?.placement_wait).toMatchObject(
      placementProjectCrewLimitWait(1, "ledger"),
    );
    expect(tasks.get("meter-next")?.status).toBe("active");
    expect(tasks.get("ledger-review")?.status).toBe("active");
  });

  it("does not count a crewmate on another computer against this computer's limit", async () => {
    const { supervisor, tasks } = harness({ builders: 1 });
    running(tasks, "elsewhere", { deviceId: "mini" });
    queued(tasks, "here");
    await supervisor.starts.dispatchQueuedTask("here");
    expect(tasks.get("here")?.status).toBe("active");
  });

  it("starts exactly one of two starts in one tick when one seat is left", async () => {
    const { supervisor, tasks } = harness({ builders: 2 });
    running(tasks, "a");
    queued(tasks, "b");
    queued(tasks, "c");
    await Promise.all([
      supervisor.starts.dispatchQueuedTask("b"),
      supervisor.starts.dispatchQueuedTask("c"),
    ]);
    expect([tasks.get("b")?.status, tasks.get("c")?.status].sort()).toEqual(["active", "open"]);
  });

  it("holds nothing with no limit set", async () => {
    const { supervisor, tasks } = harness(NO_CREW_LIMIT);
    for (const id of ["a", "b", "c", "d"]) running(tasks, id);
    queued(tasks, "e");
    await supervisor.starts.dispatchQueuedTask("e");
    expect(tasks.get("e")?.status).toBe("active");
    expect(tasks.get("e")?.shape?.placement_wait).toBeUndefined();
  });
});
