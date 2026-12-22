/**
 * Issue #15, phase 1, clause 7: while this computer's own policy requires
 * hook answers, each change the home makes to a task's working copy asks
 * the organization's hooks first, as a `WorkingCopy` call naming the
 * operation, the task, the project without any sign-in and the branch, null
 * while none is named; a refusal changes nothing and says why. A start makes
 * no working copy and no branch; a close keeps the copy and its branch.
 * With the choice off the hook never runs. Real git, a real hook script at
 * an absolute path, and the crew's real start and close.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EffectivePolicy } from "@shared/managedPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkingCopyHooks } from "../hooks/workingCopyHooks";

// Integration budget (docs/test-cohorts.md): real git for a project, a start
// and a close, and a real hook per change.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const REFUSAL = "The guard holds working copies today.";
/** Where the project lives, as its folder names it, with a sign-in in the address. */
const SIGNED_IN_ORIGIN = "https://builder:not-a-real-token@github.com/o/meter.git";

/**
 * The home's organization hook, installed as an administrator installs one:
 * it writes each call it reads to a log, and refuses with exit 2 while
 * `verdict` says so.
 */
function installedGuard() {
  const installed = scratchDir("infinitary-home-copy-hooks-");
  const log = join(installed, "calls.log");
  const verdict = join(installed, "verdict");
  const guard = join(installed, "guard.sh");
  writeFileSync(log, "");
  writeFileSync(verdict, "deny");
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      `input=$(cat); printf '%s\\n' "$input" >> '${log}'`,
      `if [ "$(cat '${verdict}')" = deny ]; then echo '${REFUSAL}' >&2; exit 2; fi`,
      "exit 0",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
  let required: EffectivePolicy["requireHookAnswers"] = "everywhere";
  return {
    hooks: new WorkingCopyHooks({
      policy: () => ({
        requireHookAnswers: required,
        hooks: {
          PreToolUse: [{ matcher: "WorkingCopy", hooks: [{ type: "command", command: guard }] }],
        },
      }),
      platform: process.platform,
    }),
    allow: () => writeFileSync(verdict, "allow"),
    deny: () => writeFileSync(verdict, "deny"),
    off: () => {
      required = undefined;
    },
    calls: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(
          (line) => JSON.parse(line) as { tool_name: string; tool_input: Record<string, unknown> },
        ),
  };
}

/** The crew over a real project whose folder names `SIGNED_IN_ORIGIN`, asking `guard` before each change. */
async function home(guard: ReturnType<typeof installedGuard>) {
  const h = setup(fakeCrewmate(), {
    realWorkspace: true,
    copyHooks: { hooks: guard.hooks, taskFolder: () => scratchDir("infinitary-task-folder-") },
  });
  const project = gitRepo("meter");
  const bare = scratchDir("infinitary-origin-");
  execFileSync("git", ["init", "--bare", "--quiet", bare]);
  execFileSync("git", ["-C", project.dir, "remote", "add", "origin", SIGNED_IN_ORIGIN]);
  execFileSync("git", ["-C", project.dir, "config", `url.${bare}.insteadOf`, SIGNED_IN_ORIGIN]);
  execFileSync("git", ["-C", project.dir, "push", "--quiet", "origin", "main"]);
  const { repo } = await h.repos.setup({ kind: "adopt", path: project.dir, name: "meter" });
  h.repos.configure(repo.id, { delivery: "direct-pr", rigor: "quick" });
  const branches = () =>
    execFileSync("git", ["-C", project.dir, "branch", "--format=%(refname:short)"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
  const start = async () => {
    const { taskId, started } = await h.supervisor.intake.commission({
      title: "Ship the meter",
      intent: intentOf("Ship the meter fix"),
      repoId: repo.id,
    });
    await started;
    await tick();
    return taskId;
  };
  return { ...h, project, branches, start };
}

describe("the home's working-copy changes while hook answers are required", () => {
  it("starts no working copy and no branch when the hook refuses, naming its words", async () => {
    const guard = installedGuard();
    const h = await home(guard);

    const taskId = await h.start();

    expect(guard.calls()).toMatchObject([
      {
        hook_event_name: "PreToolUse",
        session_id: taskId,
        tool_name: "WorkingCopy",
        tool_input: {
          operation: "prepare",
          task: taskId,
          repository: "https://github.com/o/meter.git",
          branch: null,
        },
      },
    ]);
    expect(h.tasks.get(taskId)).toMatchObject({ worktreeDir: "", branch: "" });
    expect(h.workspace.listWorktreeDirs()).toEqual([]);
    expect(h.branches()).toEqual(["main"]);
    const said = h.tasks
      .timeline(taskId)
      .filter((event) => event.text.startsWith("could not start"))
      .map((event) => event.text);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(REFUSAL);
  });

  it("keeps a closed task's working copy and branch when the hook refuses their removal", async () => {
    const guard = installedGuard();
    guard.allow();
    const h = await home(guard);
    const taskId = await h.start();
    const { worktreeDir, branch } = h.tasks.get(taskId) ?? {};
    if (!worktreeDir || !branch) throw new Error("no working copy");
    writeFileSync(join(worktreeDir, "meter.ts"), "export const meter = 1;\n");
    guard.deny();

    await h.supervisor.settling.settle.settleTask(taskId, "discard", true, "captain");
    await tick();

    // The start's copy and its first turn's dependency install asked first.
    expect(guard.calls().map((call) => call.tool_input.operation)).toEqual([
      "prepare",
      "install",
      "retire",
    ]);
    expect(guard.calls()[2]?.tool_input).toEqual({
      operation: "retire",
      task: taskId,
      repository: "https://github.com/o/meter.git",
      branch,
    });
    expect(h.tasks.get(taskId)?.status).toBe("dropped");
    expect(readFileSync(join(worktreeDir, "meter.ts"), "utf8")).toBe("export const meter = 1;\n");
    expect(h.branches()).toContain(branch);
    expect(
      h.tasks.timeline(taskId).filter((event) => event.text.startsWith("working copy kept")),
    ).toMatchObject([{ data: { kept: true, reason: expect.stringContaining(REFUSAL) } }]);
  });

  it("asks nothing while the requirement is off, whatever hook matches", async () => {
    const guard = installedGuard();
    guard.off();
    const h = await home(guard);

    const taskId = await h.start();

    expect(guard.calls()).toEqual([]);
    const worktreeDir = h.tasks.get(taskId)?.worktreeDir;
    expect(worktreeDir && existsSync(worktreeDir)).toBe(true);
  });
});
