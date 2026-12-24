import { rmSync } from "node:fs";
import { join } from "node:path";
import type { WorkShapeAsk } from "@shared/routingPolicy";
import { effectiveTaskPolicies } from "@shared/taskPolicies";
import type { SinceRead } from "@shared/work";
import { describe, expect, it, vi } from "vitest";
import careful from "../../../resources/runbooks/care/careful.json" with { type: "json" };
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { GUARD } from "../../../tests/helpers/planCards";
import { CREW_ROLE, writeRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { withCrewRole } from "../axi/crewRoleMode";
import { crewmateToolsFor } from "../pi/crewmateTaskTools";
import { FLEET_WORK } from "../prompts/fleetWork";
import { ROLE_BUILDER_WORDS, ROLE_PLAN_WORDS } from "../prompts/roleMechanics";
import { roleTools } from "../prompts/roleWords";
import { Runbooks } from "../runbooks/runbooks";
import type { SessionSpec } from "../session/session";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { SUPERVISOR_STEER } from "./crewRuntime";
import type { CrewSupervisor } from "./crewSupervisor";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { BUILDER_HANDOFF_WORDS, PLAN_AND_PREVIEW_WORDS, REVIEW_BRIEF_OPENING } from "./intentBrief";
import { type ReviewBriefFacts, reviewBriefParts } from "./reviewBrief";
import { renderReviewHandoff, reviewRead } from "./reviewHandoff";
import { renderWake, type WakeFacts } from "./wakes";

fakeCrewTimersEachTest();

const MECHANICS = "These instructions say how Infinitary works";
const PASSED = "15911c8f2a6d0e3b4c5a69788796a5b4c3d2e1f0";
const HEAD = "fbc93601d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7";
const REBASED = "2d0fa6b9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3";

const OWN_CAREFUL = "Run two rounds on careful work.";

/** The built-in sentences a role stands in place of, by the brief that holds them. */
const BUILT_IN = {
  rigor: "in the rigor guidance served with your instructions",
  plan: [PLAN_AND_PREVIEW_WORDS, "The card opens with the answer in a sentence"],
  build: [BUILDER_HANDOFF_WORDS, "in the rigor guidance served with your instructions"],
  review: [
    "Only comment on things that genuinely matter",
    'no generic advice like "add more tests"',
    "Do not report styling",
    "is the care guidance's",
  ],
};

/** The app's own sentences, as the captain or a crewmate could quote them. */
const QUOTED = [
  "Keep these lines as they are",
  ...Object.values(BUILT_IN).flat(),
  "Read only the difference after an earlier code pass.",
  `The branch was rewritten since ${HEAD}, as I said.`,
  "Judge the work from these facts and your delivery guidance",
].join("\n");

/** A home whose personal runbooks hold a crew role with a section of its own; it starts off. */
function home(
  role = true,
  crewmates: FakeCrewmate[] = [],
  build: Pick<CrewSupervisorOptions, "appToolCommands"> = {},
) {
  const personal = join(scratchDir("inf-crew-role-"), "runbooks");
  const dir = role
    ? writeRunbook(
        personal,
        "method",
        {
          roles: { crew: "worker.md" },
          crew: [{ file: "careful.md", when: { care: ["reviewed"] } }],
        },
        { "worker.md": CREW_ROLE, "careful.md": OWN_CAREFUL },
      )
    : "";
  const runbooks = new Runbooks(
    join(process.cwd(), "resources/runbooks"),
    new SettingsStore(openInMemoryDatabase()),
    () => [],
    personal,
  );
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { runbooks, crewmates, ...build });
  seedProject(h.db, {
    id: "meterlab",
    name: "Meterlab",
    path: scratchDir("inf-crew-role-project-"),
    origin: "https://github.com/octo/meterlab.git",
    delivery: "direct-pr",
  });
  const start = async (goal: string, shape: WorkShapeAsk = { kind: "fix" }) => {
    const { taskId } = await h.supervisor.intake.commission({
      title: goal.split("\n")[0] ?? "",
      intent: {
        ...intentOf(goal),
        ...(shape.kind === "plan" ? { constraints: [{ kind: "read-only" as const }] } : {}),
      },
      repoId: "meterlab",
      shape,
    });
    await tick();
    return taskId;
  };
  /** The policy notice a rise to Careful sends the task. */
  const raise = (taskId: string) => {
    const record = h.tasks.get(taskId);
    if (!record) throw new Error("The task was lost");
    const before = effectiveTaskPolicies(record, h.repos.get("meterlab"));
    h.tasks.updateFields(taskId, { policies: { rigor: "reviewed" } }, "captain");
    h.supervisor.policiesChanged(taskId, { rigor: "reviewed" }, before);
    return [...h.inbox.allFor(taskId), ...h.inbox.inFlight(taskId)]
      .filter((row) => row.facts?.kind === "task-policies-changed")
      .map(renderWake)
      .join("\n");
  };
  /** The task's instructions and first prompt at the next launch, which starts its conversation over. */
  const relaunch = async (
    taskId: string,
    wake = (next: CrewSupervisor): Promise<unknown> => next.steer.steerCrewmate(taskId, "carry on"),
  ) => {
    await h.supervisor.disposeAll();
    const next = fakeCrewmate({ renewal: { from: "earlier", changed: ["prompt"] } });
    let base = "";
    const open = async (spec: SessionSpec) => {
      base = spec.instructions.base;
      return next;
    };
    await wake(reboot(h, open, { runbooks, ...build }));
    await tick();
    return { base, prompt: next.promptCalls[0] ?? "" };
  };
  /** The same, once the task has reported. */
  const reopen = async (taskId: string, from = crewmate) => {
    await reportTurn(from, taskId, "Done so far.");
    return relaunch(taskId);
  };
  const bases = () => h.sessionSpecs.map((spec) => spec.instructions.base);
  return { personal, dir, runbooks, h, crewmate, start, raise, relaunch, reopen, bases };
}

describe("a crew role", () => {
  it("serves the mechanics, the role and the permitted sections from the next conversation", async () => {
    const { runbooks, h, start, bases } = home();
    await start("Load saved readings whole");
    runbooks.set("method", true);
    await start("Keep the unit on export", { kind: "fix", rigor_ask: "reviewed" });

    const [before, after] = bases();
    expect(before).toContain(FLEET_WORK);
    expect(before).not.toContain(CREW_ROLE);
    for (const text of [MECHANICS, CREW_ROLE, OWN_CAREFUL]) expect(after).toContain(text);
    for (const text of [FLEET_WORK, careful.trim()]) expect(after).not.toContain(text);

    // The report tool still finds the record's schema in the skill, without the procedure.
    const [builtIn, role] = h.sessionSpecs.map(
      (spec) => spec.runbookSkills?.find(({ name }) => name === "careful-change")?.files ?? {},
    );
    const page = (files: Record<string, string> = {}) =>
      Buffer.from(files["SKILL.md"] ?? "", "base64").toString();
    expect(page(builtIn)).toContain("Read before the first edit of any Careful task");
    expect(page(role)).toContain("Read before you write a validation record");
    expect(page(role)).not.toContain("before the first edit");
    expect(role?.["validation-shape.json"]).toBe(builtIn?.["validation-shape.json"]);
    expect(role?.["validation-shape.json"]).toBeTruthy();
  });

  it("reaches a conversation opened before it only as that conversation reopens", async () => {
    const { runbooks, crewmate, start, raise, reopen } = home();
    const taskId = await start("Load saved readings whole");
    runbooks.set("method", true);
    expect(raise(taskId)).toContain(careful.trim());
    expect(raise(taskId)).not.toContain(OWN_CAREFUL);
    expect(crewmate.promptCalls[0]).toContain(BUILT_IN.rigor);

    const { base, prompt } = await reopen(taskId);
    expect(base).toContain(CREW_ROLE);
    // The brief its first conversation read is carried in the words the new one reads.
    expect(prompt).toContain("Goal: Load saved readings whole");
    expect(prompt).not.toContain(BUILT_IN.rigor);
  });

  it("stays with a conversation opened under it after it is turned off, until that one reopens", async () => {
    const { runbooks, start, raise, reopen } = home();
    runbooks.set("method", true);
    const taskId = await start("Load saved readings whole");
    runbooks.set("method", false);
    const notice = raise(taskId);
    expect(notice).toContain("Current policies for");
    expect(notice).not.toContain(careful.trim());

    const { base, prompt } = await reopen(taskId);
    expect(base).toContain(FLEET_WORK);
    expect(base).not.toContain(CREW_ROLE);
    // The brief it carries over is the built-in one again.
    expect(prompt).toContain(BUILT_IN.rigor);
  });

  it("reads each wake in the words of its open conversation, in a running turn and between turns", async () => {
    const { runbooks, h, crewmate, start } = home();
    const wakes = async (taskId: string) => {
      const send = (facts: WakeFacts) =>
        h.supervisor.steer.steerInternal(taskId, { facts }, SUPERVISOR_STEER);
      const checks = { kind: "checks-settled", head: HEAD } as const;
      await send({ ...checks, outcome: "observed" });
      await send({ ...checks, outcome: "finished" });
      const during = crewmate.steer.mock.calls.slice(-2).join("\n");
      await reportTurn(crewmate, taskId, "Read them.");
      const stage = { kind: "review-handoff", from: "METE-1", head: HEAD, excerpt: "" } as const;
      await send({ ...stage, stage: "reread" });
      await tick();
      return { during, after: crewmate.promptCalls.at(-1) ?? "" };
    };
    const builtIn = await wakes(await start("Load saved readings whole"));
    expect(builtIn.during.split("your delivery guidance")).toHaveLength(3);
    expect(builtIn.after).toContain("Read only the difference after an earlier code pass.");
    runbooks.set("method", true);
    const role = await wakes(await start("Keep the unit on export"));
    expect(role.during).toContain("follow your role before offering a merge");
    expect(role.during).toContain("Judge the work from these facts and your role");
    expect(role.after).toContain("otherwise read the whole change again");
    expect(role.after).not.toContain("Read only the difference after an earlier code pass.");
  });

  it("reads a notice left on the lane in the words of the conversation that reopens for it", async () => {
    const swept = async (role: boolean) => {
      const { runbooks, h, crewmate, start, relaunch } = home();
      runbooks.set("method", !role);
      const taskId = await start("Load saved readings whole");
      runbooks.set("method", role);
      await reportTurn(crewmate, taskId, "Done so far.");
      const { prompt } = await relaunch(taskId, async (next) => {
        const facts = { kind: "checks-settled", head: HEAD, outcome: "finished" } as const;
        h.inbox.enqueue(taskId, { facts });
        await next.watch.sweepInbox(Date.now() + 100_000);
      });
      return prompt;
    };
    const role = await swept(true);
    expect(role).toContain("Judge the work from these facts and your role; offer its merge");
    expect(role).not.toContain("your delivery guidance");
    const builtIn = await swept(false);
    expect(builtIn).toContain("Judge the work from these facts and your delivery guidance;");
  });

  it("keeps the tool names a swept notice had before roles, with none on", async () => {
    const { h, crewmate, start, relaunch } = home(false, [], { appToolCommands: () => true });
    const taskId = await start("Load saved readings whole");
    await reportTurn(crewmate, taskId, "Done so far.");
    const { base, prompt } = await relaunch(taskId, async (next) => {
      const facts = { kind: "checks-settled", head: HEAD, outcome: "observed" } as const;
      h.inbox.enqueue(taskId, { facts });
      await next.watch.sweepInbox(Date.now() + 100_000);
    });
    expect(base).toContain("infinitary-change-axi check");
    // It names the tool, not the command its instructions list: the fork's issue #28.
    expect(prompt).toContain(
      "Read current facts with check_change and follow your delivery guidance before offering a merge.",
    );
  });

  it.each([
    ["the role's", true, OWN_CAREFUL, careful.trim()],
    ["the built-in", false, careful.trim(), OWN_CAREFUL],
  ])(
    "gives a conversation %s section when its task rises to Careful",
    async (_, on, own, other) => {
      const { runbooks, crewmate, start, raise, relaunch } = home();
      runbooks.set("method", on);
      const during = await start("Load saved readings whole");
      raise(during);
      await tick();
      const steered = crewmate.steer.mock.calls.flat().join("\n");
      await reportTurn(crewmate, during, "Done so far.");
      const between = await start("Keep the unit on export");
      await reportTurn(crewmate, between, "Done so far.");
      raise(between);
      const { prompt } = await relaunch(between);
      for (const served of [steered, prompt]) {
        expect(served).toContain("Current policies for");
        expect(served).toContain(own);
        expect(served).not.toContain(other);
      }
    },
  );

  it("leaves out of a saved policy notice the sections of the role it was not written beside", async () => {
    const saved = async (role: boolean) => {
      const { runbooks, crewmate, start, raise, relaunch } = home();
      runbooks.set("method", !role);
      const taskId = await start("Load saved readings whole");
      await reportTurn(crewmate, taskId, "Done so far.");
      expect(raise(taskId)).toContain(role ? careful.trim() : OWN_CAREFUL);
      runbooks.set("method", role);
      return relaunch(taskId);
    };
    const role = await saved(true);
    expect(role.prompt).toContain("Current policies for");
    expect(role.prompt).not.toContain(careful.trim());
    expect(role.base).toContain(OWN_CAREFUL);
    const builtIn = await saved(false);
    expect(builtIn.prompt).toContain("Current policies for");
    expect(builtIn.prompt).not.toContain(OWN_CAREFUL);
    expect(builtIn.base).toContain(careful.trim());
  });

  it("writes a policy notice for no role while the task has no conversation open", async () => {
    const { runbooks, h, crewmate, start, raise, relaunch } = home();
    runbooks.set("method", true);
    const taskId = await start("Load saved readings whole");
    await reportTurn(crewmate, taskId, "Done so far.");
    await h.supervisor.disposeAll();
    raise(taskId);
    runbooks.set("method", false);
    const { prompt } = await relaunch(taskId);
    expect(prompt).toContain("Current policies for");
    expect(prompt).not.toContain(OWN_CAREFUL);
  });

  it("takes no section of another role that replaces it", async () => {
    const { personal, runbooks, start, raise } = home();
    writeRunbook(
      personal,
      "other",
      {
        roles: { crew: "worker.md" },
        crew: [{ file: "careful.md", when: { care: ["reviewed"] } }],
      },
      { "worker.md": "# Other worker", "careful.md": "Run four rounds on careful work." },
    );
    runbooks.set("method", true);
    const taskId = await start("Load saved readings whole");
    runbooks.set("other", true);
    const notice = raise(taskId);
    expect(notice).toContain("Current policies for");
    expect(notice).not.toContain("Run four rounds on careful work.");
    expect(notice).not.toContain(careful.trim());
  });

  it("leaves what a person or a crewmate wrote as they wrote it, wherever it is served", async () => {
    const reviewer = fakeCrewmate();
    const { runbooks, h, crewmate, start, reopen } = home(true, [reviewer]);
    runbooks.set("method", true);
    const taskId = await start(QUOTED);
    expect(crewmate.promptCalls[0]).toContain(`Goal: ${QUOTED}`);
    await h.supervisor.steer.steerFromCrewmateTab(taskId, `While you work. ${QUOTED}`);
    expect(crewmate.steer.mock.calls.flat().join("\n")).toContain(`While you work. ${QUOTED}`);
    await reportTurn(crewmate, taskId, `My report. ${QUOTED}`);
    await h.supervisor.steer.steerFromCrewmateTab(taskId, `Between turns. ${QUOTED}`);
    await tick();
    expect(crewmate.promptCalls.at(-1)).toContain(`Between turns. ${QUOTED}`);

    vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
    await start("Review", { review_of: taskId });
    const assignment = reviewer.promptCalls[0] ?? "";
    expect(assignment).toContain(`My report. ${QUOTED}`);
    expect(assignment.split("Read the whole change again")).toHaveLength(1);
    expect((await reopen(taskId)).prompt).toContain(`Goal: ${QUOTED}`);
  });

  it("shows a planner's reason for a careful review beside a tick the captain makes", async () => {
    const { runbooks, h, crewmate, start } = home();
    const carefulTick = async (goal: string) => {
      const taskId = await start(goal, { kind: "plan" });
      const emit = h.sessionSpecs.at(-1)?.tools.find(({ name }) => name === "emit_card");
      const review = "It changes what every reading shows.";
      await emit?.run({
        title: goal,
        body: "<p>Add the guard.</p>",
        actions: [
          { id: "build", label: "Approve and build", default: true },
          { id: "drop", label: "Abandon" },
        ],
        parts: [{ ...GUARD, review }],
      } as never);
      crewmate.emit({ type: "turn_end", taskId });
      crewmate.finishPrompt();
      await tick();
      const card = h.cardStore.listOpen().find((open) => open.taskId === taskId);
      expect(card?.body).toContain(review);
      return card?.body.match(/<input type="checkbox" name="careful"[^>]*>/)?.[0];
    };
    expect(await carefulTick("Plan the unit")).toMatch(/ checked data-inf-recommended>$/);
    runbooks.set("method", true);
    expect(await carefulTick("Plan the import")).toBe(
      `<input type="checkbox" name="careful" value="${GUARD.id}">`,
    );
  });

  it("names no tool or field its tools do not have", async () => {
    const { runbooks, h, start } = home();
    runbooks.set("method", true);
    await start("Load saved readings whole");
    const spec = h.sessionSpecs.at(-1);
    const held = JSON.stringify([crewmateToolsFor("tools"), spec?.tools]);
    const said = [spec?.instructions.base, ROLE_PLAN_WORDS, ROLE_BUILDER_WORDS].join("\n");
    const names = new Set(said.match(/\b[a-z]+(?:_[a-z]+)+\b/g));
    expect(names.size).toBeGreaterThan(5);
    // A card reply's field and the app's note on its own source, which no tool's schema lists.
    const elsewhere = ["anything_else", "infinitary_source"];
    expect([...names].filter((name) => !held.includes(name)).sort()).toEqual(elsewhere);
  });

  it("describes its tools without the guidance it withholds", async () => {
    const { runbooks, h, start } = home();
    const described = () => JSON.stringify(h.sessionSpecs.at(-1)?.tools);
    const pointers = ["as your care guidance says", "ticked for a part with a review"];
    await start("Load saved readings whole");
    for (const pointer of pointers) expect(described()).toContain(pointer);
    runbooks.set("method", true);
    await start("Keep the unit on export");
    for (const pointer of pointers) expect(described()).not.toContain(pointer);
    // Every tool a crewmate can hold, the ones this task has no use for included.
    const withheld = /(care|delivery|rigor) guidance/;
    for (const words of ["tools", "commands"] as const) {
      const tools = crewmateToolsFor(words);
      expect(JSON.stringify(tools)).toContain("from your delivery guidance");
      expect(JSON.stringify(roleTools(tools))).not.toMatch(withheld);
    }
  });

  it("falls back to the built-in text at the next open when its file disappears", async () => {
    const { dir, runbooks, start, bases } = home();
    runbooks.set("method", true);
    await start("Load saved readings whole");
    rmSync(join(dir, "worker.md"));
    await start("Keep the unit on export", { kind: "fix", rigor_ask: "reviewed" });
    const [before, after] = bases();
    expect(before).toContain(CREW_ROLE);
    for (const text of [FLEET_WORK, careful.trim()]) expect(after).toContain(text);
    for (const text of [CREW_ROLE, OWN_CAREFUL]) expect(after).not.toContain(text);
  });
});

/**
 * The first prompts of a plan, a build on it and a review after an earlier
 * pass, then that review's next round and its first prompt once started over.
 */
async function briefs(role: "on" | "off" | "absent") {
  const [builder, reviewer] = [fakeCrewmate(), fakeCrewmate()];
  const { runbooks, h, crewmate, start, reopen } = home(role !== "absent", [builder, reviewer]);
  if (role === "on") runbooks.set("method", true);
  seedTask(h.tasks, {
    id: "unit-plan",
    title: "Plan the unit",
    status: "completed",
    outcome: "Keep the unit as a field beside each reading.",
    repoId: "meterlab",
    shape: { kind: "plan", deliverable: "answer" },
  });
  await start("Plan the import", { kind: "plan" });
  const built = await start("Export the unit", { kind: "fix", basis: "unit-plan" });
  await reportTurn(builder, built, "Exported the unit.");
  seedDelivery(h.tasks, built, { reviewVerdict: "pass", reviewSha: PASSED });
  vi.mocked(h.workspace.reviewChangeReading).mockImplementation(async (_dir, sha) => sha);
  vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
  const review = await start("Review", { review_of: built });
  await reportTurn(reviewer, review, "Read it.");
  vi.mocked(h.workspace.branchHead).mockResolvedValue(REBASED);
  await h.supervisor.steer.steerCrewmate(review, "Read the new head.");
  await tick();
  const masked = (text = "") =>
    [h.paths.crewmatesDir, built, review]
      .reduce((words, fact) => words.replaceAll(fact, "<>"), text)
      .replace(/This task was filed .*/, "Filed.");
  return {
    plan: masked(crewmate.promptCalls[0]),
    build: masked(builder.promptCalls[0]),
    review: masked(reviewer.promptCalls[0]),
    reread: masked(reviewer.promptCalls[1]),
    restarted: masked((await reopen(review, reviewer)).prompt),
  };
}

describe("the briefs beside a crew role", () => {
  it("say the mechanics where the built-in ones say how to work, and nothing else changes without it", async () => {
    const [absent, off, on] = [await briefs("absent"), await briefs("off"), await briefs("on")];
    expect(off).toEqual(absent);

    const { plan, build, review } = BUILT_IN;
    for (const text of plan) expect(absent.plan).toContain(text);
    for (const text of build) expect(absent.build).toContain(text);
    for (const text of review) expect(absent.review).toContain(text);
    for (const served of Object.values(on))
      for (const text of [...plan, ...build, ...review]) expect(served).not.toContain(text);

    expect(on.plan).toContain(ROLE_PLAN_WORDS);
    expect(on.build).toContain(ROLE_BUILDER_WORDS);
    expect(on.build).toContain("Rigor: ");
    // Each serves the assignment once, the restarted conversation's included.
    for (const served of [on.review, on.reread, on.restarted]) {
      expect(served.split(REVIEW_BRIEF_OPENING)).toHaveLength(2);
      expect(served).toContain("Read the whole change again");
    }
    expect(absent.review + absent.reread).not.toContain("Read the whole change again");
  });

  it("sends a reviewer over the whole change when the version it read is no longer there", () => {
    const facts = (headSha: string, sinceRead?: SinceRead) => ({
      builderTitle: "Export the unit",
      branch: "export-unit",
      headSha,
      builderReport: "Exported the unit.",
      changedFiles: ["src/meter.ts"],
      ...(sinceRead ? { sinceRead } : {}),
    });
    const built = (at: ReviewBriefFacts) => reviewBriefParts(intentOf("fix it"), "direct-pr", at);
    const read = reviewRead(built(facts(HEAD)), facts(HEAD));
    const handoff = (now: ReviewBriefFacts) =>
      withCrewRole(true, () =>
        renderReviewHandoff({
          built: built(now),
          facts: now,
          read,
          builder: "METE-1",
          reportCarried: true,
        }),
      );
    const since = { from: HEAD, commits: [], commitCount: 0, paths: [], pathCount: 0 };
    const again = "Read the whole change again.";
    expect(handoff(facts(REBASED, { ...since, ancestor: false }))).toContain(again);
    expect(handoff(facts(REBASED))).toContain(again);
    expect(handoff(facts(REBASED, { ...since, ancestor: true }))).not.toContain(again);
  });

  it("stores a review's assignment in the built-in words when a role's conversation starts it", async () => {
    const [builder, reviewer] = [fakeCrewmate(), fakeCrewmate()];
    const { runbooks, h, start, reopen } = home(true, [builder, reviewer]);
    runbooks.set("method", true);
    await start("Load saved readings whole");
    const built = await start("Export the unit");
    await reportTurn(builder, built, "Exported the unit.");
    vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
    const review = await withCrewRole(true, () => start("Review", { review_of: built }));
    const stored = h.tasks.get(review)?.prompt;
    for (const text of BUILT_IN.review) {
      expect(stored).toContain(text);
      expect(reviewer.promptCalls[0]).not.toContain(text);
    }
    runbooks.set("method", false);
    const { prompt } = await reopen(review, reviewer);
    for (const text of BUILT_IN.review) expect(prompt).toContain(text);
  });

  it("rewords a stored assignment when the builder's version can no longer be read", async () => {
    const [builder, reviewer] = [fakeCrewmate(), fakeCrewmate()];
    const { runbooks, h, start, relaunch } = home(true, [builder, reviewer]);
    runbooks.set("method", true);
    await start("Load saved readings whole");
    const built = await start(QUOTED);
    await reportTurn(builder, built, QUOTED);
    const opened = h.sessionSpecs.length;
    vi.mocked(h.workspace.branchHead).mockImplementation(async () =>
      h.sessionSpecs.length > opened ? null : HEAD,
    );
    const review = await start("Review", { review_of: built });
    const assignment = reviewer.promptCalls[0] ?? "";
    expect(assignment.split(REVIEW_BRIEF_OPENING)).toHaveLength(2);
    // The goal and the report, as they were written.
    expect(assignment.split(QUOTED)).toHaveLength(3);
    const own = assignment.replaceAll(QUOTED, "");
    expect(own).toContain(`Changed-file checklist at ${HEAD}`);
    expect(own).toContain("is your role's and the first mate's");
    for (const text of BUILT_IN.review) expect(own).not.toContain(text);

    runbooks.set("method", false);
    await endTurn(reviewer, review);
    const { prompt } = await relaunch(review);
    const builtIn = prompt.replaceAll(QUOTED, "");
    for (const text of BUILT_IN.review) expect(builtIn).toContain(text);
  });

  it("leaves an internal step's card to the role, with where its replies come", async () => {
    const { runbooks, crewmate, start } = home();
    const shape = { kind: "plan", internal_step: true } as const;
    runbooks.set("method", true);
    await start("Read the import log", shape);
    const brief = crewmate.promptCalls[0];
    expect(brief).not.toContain("opens with the answer in a sentence");
    expect(brief).not.toContain("Each figure carries");
    expect(brief).toContain("come to you there, not through the first mate.");
  });
});
