import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NO_POLICY } from "@shared/managedPolicy";
import type { WorkShapeAsk } from "@shared/routingPolicy";
import { effectiveTaskPolicies, type TaskPolicyEdits } from "@shared/taskPolicies";
import { describe, expect, it, vi } from "vitest";
import careCarefulGuide from "../../../resources/runbooks/care/careful.json" with { type: "json" };
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { SUBAGENT, writeRoleRunbook, writeRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FLEET_WORK } from "../prompts/fleetWork";
import { Runbooks } from "../runbooks/runbooks";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import {
  BUILDER_HANDOFF_WORDS,
  PLAN_AND_PREVIEW_WORDS,
  QUICK_ANSWER_ACT_WORDS,
  QUICK_ANSWER_GENERAL_KNOWLEDGE_RAILS_WORDS,
  QUICK_ANSWER_GENERAL_KNOWLEDGE_WORDS,
  QUICK_ANSWER_LINE_RAILS_WORDS,
  QUICK_ANSWER_LINE_WORDS,
  QUICK_ANSWER_REACH_WORDS,
  ROLE_BUILDER_HANDOFF_WORDS,
  ROLE_PLAN_AND_PREVIEW_WORDS,
  type SpawnIntent,
} from "./intentBrief";
import { renderWake } from "./wakes";

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): a
// crew role reaches each crew conversation as it opens, in place of the built-in rules, and
// with no role serving the crew is served its built-in prompt byte for byte.

fakeCrewTimersEachTest();

/**
 * A home with a personal runbook folder, holding Forge's crew role when
 * `forge` is true; `personalOff` is a task computer whose own policy turns
 * the person's runbooks off there.
 */
function home(forge: boolean, personalOff = false) {
  const personal = join(scratchDir("inf-crew-roles-"), "runbooks");
  mkdirSync(personal, { recursive: true });
  const dir = forge ? writeRoleRunbook(personal, "forge", { crew: SUBAGENT }) : undefined;
  const runbooks = new Runbooks(
    join(process.cwd(), "resources/runbooks"),
    new SettingsStore(openInMemoryDatabase()),
    () => [],
    personal,
  );
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, {
    runbooks,
    ...(personalOff ? { policyOf: () => ({ ...NO_POLICY, disablePersonalResources: true }) } : {}),
  });
  seedProject(h.db, {
    id: "meterlab",
    name: "Meterlab",
    path: scratchDir("inf-crew-roles-project-"),
    origin: "https://github.com/octo/meterlab.git",
    delivery: "direct-pr",
  });
  const commission = async (
    title: string,
    shape: WorkShapeAsk = { kind: "fix" },
    intent: SpawnIntent = intentOf("a saved meter reading loses its unit"),
  ) => (await h.supervisor.intake.commission({ title, intent, repoId: "meterlab", shape })).taskId;
  /** The brief the conversation of the task whose goal is `goal` was first prompted with. */
  const brief = (goal: string) =>
    crewmate.promptCalls.find((text) => text.includes(`Goal: ${goal}`)) ?? "";
  /** The captain's policy edit and the notice it sends, as the app makes them. */
  const edit = (taskId: string, policies: TaskPolicyEdits) => {
    const record = h.tasks.get(taskId);
    if (!record) throw new Error("The task was lost");
    const before = effectiveTaskPolicies(record, h.repos.get("meterlab"));
    h.tasks.updateFields(taskId, { policies }, "captain");
    h.supervisor.policiesChanged(taskId, policies, before);
  };
  const notice = (taskId: string) =>
    [...h.inbox.allFor(taskId), ...h.inbox.inFlight(taskId)]
      .filter((row) => row.facts?.kind === "task-policies-changed")
      .map(renderWake)
      .at(-1) ?? "";
  return { personal, dir, runbooks, h, commission, brief, edit, notice };
}

/**
 * The prompt the first conversation of a fresh home opens with, after
 * `prepare`, with its task id and crew folder named alike in every home.
 */
async function firstPrompt(
  forge: boolean,
  prepare: (built: ReturnType<typeof home>) => void = () => {},
): Promise<string> {
  const built = home(forge);
  prepare(built);
  const taskId = await built.commission("Load saved readings whole");
  await vi.waitFor(() => expect(built.h.sessionSpecs).toHaveLength(1));
  const [spec] = built.h.sessionSpecs;
  if (!spec) throw new Error("No conversation opened");
  const crewRoot = spec.cwd.slice(0, spec.cwd.indexOf("/worktrees/"));
  return spec.instructions.base.replaceAll(crewRoot, "<crew>").replaceAll(taskId, "<task>");
}

describe('a crew role at a conversation\'s opening (docs/runbooks.md, "Roles")', () => {
  it("serves the role to a conversation opened after it is turned on, and the built-in rules to one opened before", async () => {
    const { runbooks, h, commission } = home(true);
    await commission("Load saved readings whole");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));
    runbooks.set("forge", true);
    await commission("Keep the unit on export");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));

    const [before, after] = h.sessionSpecs.map((spec) => spec.instructions.base);
    expect(before).toContain(FLEET_WORK);
    expect(before).not.toContain(SUBAGENT);
    expect(after).toContain(SUBAGENT);
    expect(after).not.toContain(FLEET_WORK);
    expect(h.specs.map((spec) => spec.role)).toEqual([undefined, SUBAGENT]);
  });

  it("serves the built-in prompt byte for byte with no role runbook, one turned off and a chosen one that cannot be read", async () => {
    const absent = await firstPrompt(false);
    const off = await firstPrompt(true);
    const failed = await firstPrompt(true, ({ dir, runbooks }) => {
      runbooks.set("forge", true);
      rmSync(join(dir ?? "", "roles/subagent.md"));
    });

    expect(absent).toContain(FLEET_WORK);
    expect(off).toBe(absent);
    expect(failed).toBe(absent);
  });

  it("keeps a task on the built-in rules where its computer's policy turns the person's runbooks off", async () => {
    const { runbooks, h, commission } = home(true, true);
    runbooks.set("forge", true);
    await commission("Keep the unit on export");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));
    const [opened] = h.sessionSpecs.map((spec) => spec.instructions.base);
    expect(opened).toContain(FLEET_WORK);
    expect(opened).not.toContain(SUBAGENT);
    expect(h.specs.map((spec) => spec.role)).toEqual([undefined]);
  });

  it("words an answer's brief and a builder's hand-over by the rules its conversation opens with", async () => {
    const { runbooks, h, commission, brief } = home(true);
    seedTask(h.tasks, {
      id: "unit-plan",
      title: "Plan keeping the unit on each reading",
      status: "completed",
      outcome: "Keep the unit as a field beside each reading's value, on export and import alike.",
      repoId: "meterlab",
      shape: { kind: "plan", deliverable: "answer" },
    });
    /** An answer task and a change built on the plan, each with a goal of its own. */
    const both = async (answer: string, change: string) => {
      await commission(
        answer,
        { kind: "research" },
        {
          ...intentOf(answer),
          constraints: [{ kind: "read-only" }],
        },
      );
      await commission(change, { kind: "fix", basis: "unit-plan" }, intentOf(change));
    };
    await both("Find where the unit is dropped on export", "Export the unit beside each reading");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));
    runbooks.set("forge", true);
    await both("Find where the unit is dropped on import", "Import the unit with each reading");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(4));

    const builtIn = {
      plan: brief("Find where the unit is dropped on export"),
      build: brief("Export the unit beside each reading"),
    };
    expect(builtIn.plan).toContain(PLAN_AND_PREVIEW_WORDS);
    expect(builtIn.build).toContain(BUILDER_HANDOFF_WORDS);

    const role = {
      plan: brief("Find where the unit is dropped on import"),
      build: brief("Import the unit with each reading"),
    };
    expect(role.plan).toContain(ROLE_PLAN_AND_PREVIEW_WORDS);
    expect(role.plan).not.toContain(PLAN_AND_PREVIEW_WORDS);
    // How an answer's card reads is the role's to say.
    expect(role.plan).not.toContain("The card opens with the answer in a sentence");
    expect(role.build).toContain(ROLE_BUILDER_HANDOFF_WORDS);
    expect(role.build).not.toContain(BUILDER_HANDOFF_WORDS);
  });

  it("words a quick answer's brief by the rules its conversation opens with, keeping its reach and hand-offs", async () => {
    const { runbooks, h, commission, brief } = home(true);
    const ask = (goal: string) =>
      commission(
        goal,
        { kind: "retrieval" },
        { ...intentOf(goal), constraints: [{ kind: "read-only" }] },
      );
    await ask("Say which file drops the unit on export");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));
    runbooks.set("forge", true);
    await ask("Say which file drops the unit on import");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));

    const builtIn = brief("Say which file drops the unit on export");
    expect(builtIn).toContain(QUICK_ANSWER_LINE_WORDS);
    expect(builtIn).toContain(QUICK_ANSWER_GENERAL_KNOWLEDGE_WORDS);
    const role = brief("Say which file drops the unit on import");
    for (const kept of [
      QUICK_ANSWER_REACH_WORDS,
      QUICK_ANSWER_ACT_WORDS,
      QUICK_ANSWER_LINE_RAILS_WORDS,
      QUICK_ANSWER_GENERAL_KNOWLEDGE_RAILS_WORDS,
    ])
      expect(role).toContain(kept);
    // How a quick answer's card and its replies are worded is the role's to say.
    for (const voice of ['begins "Quick answer."', "Not checked here:", "in one sentence"])
      expect(role).not.toContain(voice);
  });

  it("carries a policy notice's sections by the role its conversation opened with, not a switch turned since", async () => {
    const careful = careCarefulGuide.trim();
    const { runbooks, h, commission, edit, notice } = home(true);
    const builtIn = await commission("Load saved readings whole");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));
    runbooks.set("forge", true);
    const role = await commission("Keep the unit on export");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));

    // Opened on the built-in rules: raising care to Careful carries the built-in Careful section.
    edit(builtIn, { rigor: "reviewed" });
    await vi.waitFor(() => expect(notice(builtIn)).not.toBe(""));
    expect(notice(builtIn)).toContain(careful);

    // Opened under the role: turning it off later adds no built-in rules to its conversation.
    runbooks.set("forge", false);
    edit(role, { rigor: "reviewed" });
    await vi.waitFor(() => expect(notice(role)).not.toBe(""));
    expect(notice(role)).not.toContain(careful);
  });

  it("carries a policy notice's sections from the provider its conversation opened with, after a switch to another", async () => {
    const { personal, runbooks, h, commission, edit, notice } = home(false);
    const careful = {
      forge: "# Careful under Forge\n\nRun two review rounds before the merge card.",
      other: "# Careful under Other\n\nAsk the captain before each review round.",
    };
    for (const id of ["forge", "other"] as const)
      writeRunbook(
        personal,
        id,
        {
          roles: { crew: "subagent.md" },
          crew: [{ file: "careful.md", when: { care: ["reviewed"] } }],
        },
        { "subagent.md": `${SUBAGENT} (${id})`, "careful.md": careful[id] },
      );
    runbooks.set("forge", true);
    const task = await commission("Keep the unit on export");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));

    runbooks.set("forge", false);
    runbooks.set("other", true);
    edit(task, { rigor: "reviewed" });
    await vi.waitFor(() => expect(notice(task)).not.toBe(""));
    expect(notice(task)).toContain(careful.forge);
    expect(notice(task)).not.toContain(careful.other);
    expect(notice(task)).not.toContain(careCarefulGuide.trim());
  });
});
