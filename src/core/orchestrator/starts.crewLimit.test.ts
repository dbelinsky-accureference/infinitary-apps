import { join } from "node:path";
import { REPAIR_ASSESSMENT_SOURCE } from "@shared/checkRepair";
import { AUTOMATIC_CREW_LIMIT, type CrewLimit, NO_CREW_LIMIT } from "@shared/crewLimit";
import {
  AUTOMATIC_COMPUTER,
  placementNamedModelWait,
  placementSnapshotSchema,
} from "@shared/placement";
import type { WorkShape } from "@shared/routingPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { opus, realRouting, routedModels, sol } from "../../../tests/helpers/leftModelWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { CrewMachines } from "../placed/crewMachines";
import { seedTask } from "../tasks/seedTask";
import type { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

const REVIEW: WorkShape = { kind: "review", kind_source: "host:review" };
const GIB = 1024 ** 3;
const HEAD = "0123456789abcdef0123456789abcdef01234567";

function harness(limit: Partial<CrewLimit>) {
  const crewLimit: CrewLimit = { ...NO_CREW_LIMIT, ...limit };
  return { ...setup(fakeCrewmate(), { crewLimit: () => crewLimit }), crewLimit };
}

type Seed = Omit<Parameters<typeof seedTask>[1], "id" | "title" | "status">;
const running = (tasks: TaskService, id: string, seed: Seed = {}) =>
  seedTask(tasks, { id, title: id, status: "running", ...seed });
const queued = (tasks: TaskService, id: string, seed: Seed = {}) =>
  seedTask(tasks, { id, title: id, status: "queued", ...seed });

function project(h: ReturnType<typeof setup>, name: string, joins?: string) {
  return seedProject(h.db, {
    id: name,
    name,
    path: scratchDir(`infinitary-crew-limit-${name}-`),
    runsOn: null,
    ...(joins ? { project: joins } : {}),
  });
}

const projectOf = (h: ReturnType<typeof setup>, repoId: string) =>
  h.repos.projectOf(repoId)?.id ?? "";

describe("a limit on running crewmates", () => {
  it("holds a builder while this computer runs its limit, and starts it on the sweep once one goes idle", async () => {
    const { supervisor, tasks } = harness({ builders: 2 });
    running(tasks, "a");
    running(tasks, "b");
    queued(tasks, "c");
    await supervisor.starts.dispatchQueuedTask("c");
    expect(tasks.get("c")).toMatchObject({ status: "open", startPolicy: "when-ready" });
    expect(tasks.get("c")?.shape?.placement_wait).toMatchObject({
      kind: "room",
      said: { m: "placeCrewLimitWaitHere", a: { count: "2" } },
    });

    tasks.turns.setActivity("a", "idle");
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get("c")?.status).toBe("active");
  });

  it("keeps when an unchanged wait began through later sweeps", async () => {
    let now = Date.parse("2026-12-15T09:00:00Z");
    const { supervisor, tasks } = setup(fakeCrewmate(), {
      now: () => now,
      crewLimit: () => ({ ...NO_CREW_LIMIT, builders: 1 }),
    });
    running(tasks, "a");
    queued(tasks, "b");
    await supervisor.starts.dispatchQueuedTask("b");
    const since = tasks.get("b")?.shape?.placement_wait?.since;
    expect(since).toBe(now);

    now += 60_000;
    await supervisor.watch.sweepGates(now);
    await tick();
    expect(tasks.get("b")?.status).toBe("open");
    expect(tasks.get("b")?.shape?.placement_wait?.since).toBe(since);
  });

  it("says Automatic's choice once while its task waits for a seat through later sweeps", async () => {
    let orders = 0;
    const h = setup(fakeCrewmate(), {
      crewLimit: () => ({ ...NO_CREW_LIMIT, builders: 1 }),
      automatic: {
        // As AutomaticPlacement commits its choice: a reservation still pending is kept.
        choose: async (record) => {
          h.tasks.placement.commitPlacement(record.id, () =>
            placementSnapshotSchema.parse({
              version: 1,
              at: Date.now(),
              computerId: null,
              computerName: "This computer",
              physicalComputerId: "a".repeat(64),
              orderId: `order-${++orders}`,
              demand: { cpu: 0.5, memoryBytes: 2 * 1024 ** 3 },
              model: { provider: "fm-mock", id: "mock-1" },
              acceptedFallback: false,
              requirements: { tools: [] },
              candidateCount: 1,
              candidates: [],
            }),
          );
          return {
            computerId: null,
            routed: { choice: { provider: "fm-mock", id: "mock-1" }, bucket: "high", rule: "R8" },
          };
        },
      },
    });
    const ledger = seedProject(h.db, {
      id: "ledger",
      name: "ledger",
      path: scratchDir("infinitary-crew-limit-automatic-"),
      origin: "https://github.com/o/ledger.git",
      runsOn: AUTOMATIC_COMPUTER,
    });
    running(h.tasks, "a");
    queued(h.tasks, "b", { repoId: ledger.id });
    const news = () => h.tasks.timeline("b").filter((event) => event.data?.news === true);
    await h.supervisor.starts.dispatchQueuedTask("b");
    expect(h.tasks.get("b")?.status).toBe("open");
    expect(news()).toHaveLength(1);

    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(h.tasks.get("b")?.status).toBe("open");
    expect(news()).toHaveLength(1);
  });

  it("names this computer in the wait, so a reader on another device knows which one is full", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate(), {
      crewLimit: () => ({ ...NO_CREW_LIMIT, builders: 1 }),
      homeName: () => "Studio Mac",
    });
    running(tasks, "a");
    queued(tasks, "b");
    await supervisor.starts.dispatchQueuedTask("b");
    expect(tasks.get("b")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeCrewLimitWait", a: { count: "1", computer: "Studio Mac" } },
    });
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
    expect(tasks.get("next-review")?.shape?.placement_wait).toMatchObject({
      kind: "room",
      said: { m: "placeReviewLimitWaitHere", a: { count: "1" } },
    });
    expect(tasks.get("next-builder")?.status).toBe("active");
  });

  it("counts a running repair assessment against the reviews' limit", async () => {
    const { supervisor, tasks } = harness({ reviews: 1 });
    running(tasks, "assessment", {
      shape: { kind: "review", kind_source: REPAIR_ASSESSMENT_SOURCE },
    });
    queued(tasks, "review", { shape: REVIEW });
    await supervisor.starts.dispatchQueuedTask("review");
    expect(tasks.get("review")?.status).toBe("open");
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
    expect(tasks.get(taskId)?.shape?.placement_wait).toMatchObject({
      kind: "room",
      said: { m: "placeReviewLimitWaitHere", a: { count: "1" } },
    });

    tasks.turns.setActivity("other-review", "idle");
    await supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(tasks.get(taskId)?.status).toBe("active");
  });

  it("routes a review it put back in line away from its builder's provider when it starts", async () => {
    const routing = realRouting([sol, opus]);
    const crewLimit: CrewLimit = { ...NO_CREW_LIMIT, reviews: 1 };
    const h = setup(fakeCrewmate(), { realRouter: routing.make, crewLimit: () => crewLimit });
    routing.placeHigh(opus);
    const builder = await h.supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
    });
    await builder.started;
    await tick();
    const built = routedModels(h, builder.taskId).at(-1);
    running(h.tasks, "other-review", { shape: REVIEW });
    vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
    const { taskId } = await h.supervisor.intake.commissionReview(
      { title: "Review: Fix the meter test", intent: intentOf("fix it") },
      builder.taskId,
    );
    expect(h.tasks.get(taskId)?.status).toBe("open");

    h.tasks.turns.setActivity("other-review", "idle");
    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(h.tasks.get(taskId)?.status).toBe("active");
    const reviewed = routedModels(h, taskId).at(-1);
    expect([built, reviewed].sort()).toEqual([opus.id, sol.id].sort());
  });

  it("keeps a waiting review for its named model when that stops being served before a seat frees", async () => {
    const models = [sol, opus];
    const routing = realRouting(models);
    const h = setup(fakeCrewmate(), {
      realRouter: routing.make,
      crewLimit: () => ({ ...NO_CREW_LIMIT, reviews: 1 }),
    });
    const builder = await h.supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix it"),
    });
    await builder.started;
    await tick();
    running(h.tasks, "other-review", { shape: REVIEW });
    vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
    const { taskId } = await h.supervisor.intake.commissionReview(
      { title: "Review: Fix the meter test", intent: intentOf("fix it"), named: opus.id },
      builder.taskId,
    );
    expect(h.tasks.get(taskId)?.shape?.placement_wait).toMatchObject({ kind: "room" });

    models.splice(models.indexOf(opus), 1);
    h.tasks.turns.setActivity("other-review", "idle");
    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(h.tasks.get(taskId)).toMatchObject({
      status: "open",
      shape: { placement_wait: { kind: "model", words: placementNamedModelWait(opus.id) } },
    });
  });

  it("holds a project's builder at the project's limit while another project's builder and its own review start", async () => {
    const h = harness({});
    const { supervisor, tasks } = h;
    const ledger = project(h, "ledger");
    const meter = project(h, "meter");
    h.crewLimit.projects = { [projectOf(h, ledger.id)]: 1 };
    running(tasks, "ledger-running", { repoId: ledger.id, deviceId: "mini" });
    queued(tasks, "ledger-next", { repoId: ledger.id });
    queued(tasks, "meter-next", { repoId: meter.id });
    queued(tasks, "ledger-review", { repoId: ledger.id, shape: REVIEW });
    await supervisor.starts.dispatchQueuedTask("ledger-next");
    await supervisor.starts.dispatchQueuedTask("meter-next");
    await supervisor.starts.dispatchQueuedTask("ledger-review");
    expect(tasks.get("ledger-next")?.status).toBe("open");
    expect(tasks.get("ledger-next")?.shape?.placement_wait).toMatchObject({
      kind: "room",
      said: { m: "placeProjectCrewLimitWait", a: { count: "1", project: "ledger" } },
    });
    expect(tasks.get("meter-next")?.status).toBe("active");
    expect(tasks.get("ledger-review")?.status).toBe("active");
  });

  it("counts every repository of a project against the project's limit", async () => {
    const h = harness({});
    const { supervisor, tasks } = h;
    const ledger = project(h, "ledger");
    const ledgerSite = project(h, "ledger-site", projectOf(h, ledger.id));
    h.crewLimit.projects = { [projectOf(h, ledger.id)]: 1 };
    queued(tasks, "ledger-next", { repoId: ledger.id });
    queued(tasks, "site-next", { repoId: ledgerSite.id });
    await supervisor.starts.dispatchQueuedTask("ledger-next");
    await supervisor.starts.dispatchQueuedTask("site-next");
    expect(tasks.get("ledger-next")?.status).toBe("active");
    expect(tasks.get("site-next")).toMatchObject({ status: "open", startPolicy: "when-ready" });
    expect(tasks.get("site-next")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeProjectCrewLimitWait", a: { count: "1", project: "ledger" } },
    });
  });

  it("counts a builder moved to another project while its start routes against the project it moved to", async () => {
    const crewLimit: CrewLimit = { ...NO_CREW_LIMIT };
    const h = setup(fakeCrewmate(), {
      crewLimit: () => crewLimit,
      routedModel: { provider: "fm-mock", id: "mock-1" },
      onRouteDecide: () => {
        h.tasks.moveToProject("next", projectOf(h, meter.id), "captain");
      },
    });
    const ledger = project(h, "ledger");
    const meter = project(h, "meter");
    crewLimit.projects = { [projectOf(h, meter.id)]: 1 };
    running(h.tasks, "meter-running", { repoId: meter.id });
    queued(h.tasks, "next", { repoId: ledger.id });
    await h.supervisor.starts.dispatchQueuedTask("next");
    expect(h.tasks.get("next")).toMatchObject({ status: "open", startPolicy: "when-ready" });
    expect(h.tasks.get("next")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeProjectCrewLimitWait", a: { count: "1", project: "meter" } },
    });
  });

  it("holds a Scratch task at Scratch's limit, naming Scratch", async () => {
    const h = harness({});
    h.crewLimit.projects = { scratch: 1 };
    running(h.tasks, "scratch-running");
    queued(h.tasks, "scratch-next");
    await h.supervisor.starts.dispatchQueuedTask("scratch-next");
    expect(h.tasks.get("scratch-next")).toMatchObject({ status: "open", projectId: "scratch" });
    expect(h.tasks.get("scratch-next")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeProjectCrewLimitWait", a: { count: "1", project: "Scratch" } },
    });
  });

  it("does not count a crewmate on another computer against this computer's limit", async () => {
    const { supervisor, tasks } = harness({ builders: 1 });
    running(tasks, "elsewhere", { deviceId: "mini" });
    queued(tasks, "here");
    await supervisor.starts.dispatchQueuedTask("here");
    expect(tasks.get("here")?.status).toBe("active");
  });

  it("counts another user's crewmates on this computer against this computer's limit", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate(), {
      crewLimit: () => ({ ...NO_CREW_LIMIT, builders: 1 }),
      onThisMac: (deviceId) => deviceId === "other-user",
    });
    running(tasks, "as-other-user", { deviceId: "other-user" });
    queued(tasks, "here");
    await supervisor.starts.dispatchQueuedTask("here");
    expect(tasks.get("here")?.status).toBe("open");
  });

  describe("two users of one remote computer", () => {
    const hardware = "b".repeat(64);
    let orders = 0;
    const placed = (computerId: string, compared: readonly string[] = []) =>
      placementSnapshotSchema.parse({
        version: 1,
        at: Date.now(),
        computerId,
        computerName: computerId,
        physicalComputerId: hardware,
        orderId: `order-${++orders}`,
        demand: { cpu: 0.5, memoryBytes: 2 * GIB },
        model: { provider: "fm-mock", id: "mock-1" },
        acceptedFallback: false,
        requirements: { tools: [] },
        candidateCount: Math.max(1, compared.length),
        candidates: compared.map((id) => ({
          computerId: id,
          name: id,
          physicalComputerId: hardware,
          rejections: [],
          missingTools: [],
          reading: { status: "unknown", reason: "missing" },
          factsAgeMs: 0,
          capacity: null,
          reserved: { cpu: 0, memoryBytes: 0 },
          remaining: null,
          model: null,
          preferenceRank: null,
        })),
      });

    /** A project on Automatic, which picks the second user, with one crewmate allowed at once. */
    function twoUsers(
      compared: readonly string[] = [],
      known: Record<string, string> = {},
      whileRouting: (tasks: TaskService) => void = () => {},
      whileAsking: () => Promise<void> = async () => {},
    ) {
      const read = new Map<string, string>();
      const crewLimit: CrewLimit = { ...NO_CREW_LIMIT, builders: 1 };
      const work = scratchDir("infinitary-crew-limit-work-");
      const crewmate = fakeCrewmate();
      const h = setup(crewmate, {
        routedModel: { provider: "fm-mock", id: "mock-1" },
        crewLimit: () => crewLimit,
        machines: {
          computers: () => ["first-user", "second-user"],
          accountOf: () => undefined,
          ready: () => true,
          nameOf: (id: string) => id,
          placeOf: (id: string) => ({ who: id, where: `on ${id}` }),
          signInWait: () => undefined,
          signInsOf: async () => {
            whileRouting(h.tasks);
            return undefined;
          },
          served: async () => ({ accounts: new Map([["fm-mock", "acct-there"]]) }),
          folders: () => ({
            work,
            sessions: join(work, "sessions"),
            evidence: join(work, "evidence"),
            temp: join(work, "temp"),
          }),
          takesCheckDeclarations: () => true,
          prepare: async (_computer: string, id: string) => ({ cwd: work, branch: `fm/${id}` }),
          checkedOut: async () => null,
          factories: () => ({
            pi: { backend: "pi", controlProfile: PI_CONTROL_PROFILE, open: async () => crewmate },
          }),
          install: async () => ({ outcome: "skipped" }),
        } as unknown as CrewMachines,
        automatic: {
          choose: async (record) => {
            h.tasks.placement.commitPlacement(record.id, () => placed("second-user", compared));
            return {
              computerId: "second-user",
              routed: { choice: { provider: "fm-mock", id: "mock-1" }, bucket: "high", rule: "R8" },
            };
          },
          hardwareOf: (id) => read.get(id),
          readHardware: async (ids) => {
            await whileAsking();
            for (const id of ids) if (known[id]) read.set(id, known[id]);
          },
        },
      });
      const ledger = seedProject(h.db, {
        id: "ledger",
        name: "ledger",
        path: scratchDir("infinitary-crew-limit-hardware-"),
        origin: "https://github.com/o/ledger.git",
        runsOn: AUTOMATIC_COMPUTER,
      });
      return { ...h, crewmate, crewLimit, ledger };
    }
    const waitsFor = (computer: string) => ({
      status: "open",
      startPolicy: "when-ready",
      shape: {
        placement_wait: {
          said: { m: "placeCrewLimitWait", a: { count: "1", computer } },
        },
      },
    });
    const waitsForSecondUser = waitsFor("second-user");

    it("share one limit when Automatic chose both", async () => {
      const h = twoUsers();
      running(h.tasks, "first-user-builder", { repoId: h.ledger.id });
      h.tasks.placement.commitPlacement("first-user-builder", () => placed("first-user"));
      queued(h.tasks, "second-user-builder", { repoId: h.ledger.id });
      await h.supervisor.starts.dispatchQueuedTask("second-user-builder");
      expect(h.tasks.get("second-user-builder")).toMatchObject(waitsForSecondUser);
    });

    it("share one limit when the captain named one and Automatic, which compared both, chose the other", async () => {
      const h = twoUsers(["first-user", "second-user"]);
      running(h.tasks, "first-user-builder", { repoId: h.ledger.id, deviceId: "first-user" });
      queued(h.tasks, "second-user-builder", { repoId: h.ledger.id });
      await h.supervisor.starts.dispatchQueuedTask("second-user-builder");
      expect(h.tasks.get("second-user-builder")).toMatchObject(waitsForSecondUser);
    });

    it("share one limit when the captain named both, by the hardware each reads as the start is counted", async () => {
      const h = twoUsers([], { "first-user": hardware, "second-user": hardware });
      running(h.tasks, "first-user-builder", { repoId: h.ledger.id, deviceId: "first-user" });
      queued(h.tasks, "second-user-builder", {
        repoId: h.ledger.id,
        shape: { kind: "fix", runs_on_ask: "second-user" },
      });
      await h.supervisor.starts.dispatchQueuedTask("second-user-builder");
      expect(h.tasks.get("second-user-builder")).toMatchObject(waitsForSecondUser);
    });

    it("start one of two builders the captain named at once, one for each user", async () => {
      const h = twoUsers([], { "first-user": hardware, "second-user": hardware });
      for (const user of ["first-user", "second-user"])
        queued(h.tasks, `${user}-builder`, {
          repoId: h.ledger.id,
          shape: { kind: "fix", runs_on_ask: user },
        });
      await Promise.all([
        h.supervisor.starts.dispatchQueuedTask("first-user-builder"),
        h.supervisor.starts.dispatchQueuedTask("second-user-builder"),
      ]);
      await tick();
      const [seated, held] =
        h.tasks.get("first-user-builder")?.status === "active"
          ? ["first-user", "second-user"]
          : ["second-user", "first-user"];
      expect(h.tasks.get(`${seated}-builder`)?.status).toBe("active");
      expect(h.tasks.get(`${held}-builder`)).toMatchObject(waitsFor(held));
    });

    it("share one limit when the first user's crewmate goes back to work while the second user's start routes", async () => {
      const h = twoUsers([], { "first-user": hardware, "second-user": hardware }, (tasks) =>
        tasks.turns.setActivity("first-user-builder", "running"),
      );
      running(h.tasks, "first-user-builder", { repoId: h.ledger.id, deviceId: "first-user" });
      h.tasks.turns.setActivity("first-user-builder", "idle");
      queued(h.tasks, "second-user-builder", {
        repoId: h.ledger.id,
        shape: { kind: "fix", runs_on_ask: "second-user" },
      });
      await h.supervisor.starts.dispatchQueuedTask("second-user-builder");
      expect(h.tasks.get("second-user-builder")).toMatchObject(waitsForSecondUser);
    });

    it("share one limit when the first user's crewmate takes a message while the second user's computer is asked which hardware it is", async () => {
      let sent: Promise<unknown> | undefined;
      const h = twoUsers(
        [],
        { "first-user": hardware, "second-user": hardware },
        undefined,
        async () => {
          sent ??= h.supervisor.steer.steerFromCrewmateTab("first-user-builder", "Go on.");
          await sent;
          await tick();
        },
      );
      for (const user of ["first-user", "second-user"])
        queued(h.tasks, `${user}-builder`, {
          repoId: h.ledger.id,
          shape: { kind: "fix", runs_on_ask: user },
        });
      // With no limit, the first start asks no computer which hardware it is.
      h.crewLimit.builders = null;
      await h.supervisor.starts.dispatchQueuedTask("first-user-builder");
      await endTurn(h.crewmate, "first-user-builder", "Done for now.");
      expect(h.tasks.get("first-user-builder")?.activity).toBe("idle");
      h.crewLimit.builders = 1;
      await h.supervisor.starts.dispatchQueuedTask("second-user-builder");
      expect(h.tasks.get("first-user-builder")?.activity).toBe("running");
      expect(h.tasks.get("second-user-builder")).toMatchObject(waitsForSecondUser);
    });
  });

  it("holds the captain's Start now while this computer runs its limit", async () => {
    const { supervisor, tasks } = harness({ builders: 1 });
    running(tasks, "a");
    queued(tasks, "b");
    await supervisor.starts.startQueuedNow("b", { audience: "captain", direct: true });
    expect(tasks.get("b")).toMatchObject({ status: "open", startPolicy: "when-ready" });
    expect(tasks.get("b")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeCrewLimitWaitHere", a: { count: "1" } },
    });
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

  it("fits Automatic to each computer's memory, two builders and one review on 24 GB", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate(), {
      crewLimit: () => AUTOMATIC_CREW_LIMIT,
      memoryOf: (deviceId) => (deviceId === null ? 24 * GIB : undefined),
    });
    running(tasks, "a");
    queued(tasks, "b");
    queued(tasks, "c");
    running(tasks, "review", { shape: REVIEW });
    queued(tasks, "next-review", { shape: REVIEW });
    await supervisor.starts.dispatchQueuedTask("b");
    await supervisor.starts.dispatchQueuedTask("c");
    await supervisor.starts.dispatchQueuedTask("next-review");
    expect(tasks.get("b")?.status).toBe("active");
    expect(tasks.get("c")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeCrewLimitWaitHere", a: { count: "2" } },
    });
    expect(tasks.get("next-review")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeReviewLimitWaitHere", a: { count: "1" } },
    });
  });

  it.each([
    { where: "another computer's own memory", device: "mini", home: 128 * GIB, there: 16 * GIB },
    {
      where: "this computer's memory for another user on it",
      device: "other-user",
      home: 16 * GIB,
      there: undefined,
    },
  ])("fits Automatic to $where", async ({ device, home, there }) => {
    const h = setup(fakeCrewmate(), {
      crewLimit: () => AUTOMATIC_CREW_LIMIT,
      memoryOf: (deviceId) => (deviceId === null ? home : there),
      onThisMac: (deviceId) => deviceId === "other-user",
      machines: {
        computers: () => [],
        accountOf: () => undefined,
        ready: () => true,
        nameOf: (id: string) => id,
      } as unknown as CrewMachines,
      automatic: {
        choose: async () => ({
          computerId: device,
          routed: { choice: { provider: "fm-mock", id: "mock-1" }, bucket: "high", rule: "R8" },
        }),
      },
    });
    const ledger = seedProject(h.db, {
      id: "ledger",
      name: "ledger",
      path: scratchDir("infinitary-crew-limit-memory-"),
      origin: "https://github.com/o/ledger.git",
      runsOn: AUTOMATIC_COMPUTER,
    });
    running(h.tasks, "a", { repoId: ledger.id, deviceId: device });
    running(h.tasks, "b", { repoId: ledger.id, deviceId: device });
    queued(h.tasks, "c", { repoId: ledger.id });
    await h.supervisor.starts.dispatchQueuedTask("c");
    expect(h.tasks.get("c")?.shape?.placement_wait).toMatchObject({
      said: { m: "placeCrewLimitWait", a: { count: "2", computer: device } },
    });
  });

  it("holds nothing on Automatic while a computer's memory is unknown", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate(), {
      crewLimit: () => AUTOMATIC_CREW_LIMIT,
      memoryOf: () => undefined,
    });
    for (const id of ["a", "b", "c", "d"]) running(tasks, id);
    queued(tasks, "e");
    await supervisor.starts.dispatchQueuedTask("e");
    expect(tasks.get("e")?.status).toBe("active");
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
