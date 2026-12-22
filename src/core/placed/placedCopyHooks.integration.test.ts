import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { copiesThere, THERE } from "../../../tests/helpers/copiesThere";
import { installedCopyGuard } from "../../../tests/helpers/copyGuard";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkingCopies } from "../helper/workingCopies";
import type { TaskRecord } from "../storage/taskRecords";
import { commitOf } from "../workspace/bundles";
import { askCopyHooks } from "../workspace/copyHooks";
import { git } from "../workspace/git";
import { keptRefFor } from "../workspace/workspaceService";

/**
 * Issue #15, phase 1, clause 7: while the home's own policy requires hook
 * answers, the home asks its organization's hooks before a placed task's
 * work comes into the project's clone here (`bring-home`) and before a
 * closed placed task's copy there goes with its branch here (`retire`). A
 * refusal moves no ref here and keeps the copy there with its work; a
 * refused retire says so once. Real git on both computers, a real hook
 * script at an absolute path, and the computer's own order handler.
 */

// Integration budget (docs/test-cohorts.md): real git on both computers and a real hook per change.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const REFUSAL = "The guard holds the project clone today.";
const TASK = "t-placed";

async function commitAll(dir: string, message: string): Promise<string> {
  await git(dir, ["add", "-A"]);
  await git(dir, [
    "-c",
    "user.name=Crewmate",
    "-c",
    "user.email=crew@localhost",
    "commit",
    "-q",
    "-m",
    message,
  ]);
  return git(dir, ["rev-parse", "HEAD"]);
}

/**
 * A project where it lives and the home's clone of it, and a task placed
 * on a computer that runs work, whose working copy there holds one commit
 * that never merged.
 */
async function placedTask() {
  const root = scratchDir("infinitary-placed-copy-hooks-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const seed = join(root, "seed");
  await git(root, ["clone", "--quiet", origin, seed]);
  writeFileSync(join(seed, "README.md"), "# meter\n");
  const main = await commitAll(seed, "chore: start the meter");
  await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
  const home = join(root, "home");
  await git(root, ["clone", "--quiet", origin, home]);

  const dataDir = scratchDir("infinitary-placed-copy-hooks-there-");
  const copies = new WorkingCopies(dataDir, { pool: false });
  const { dir } = await copies.prepare(TASK, { origin });
  const branch = await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  writeFileSync(join(dir, "footer.html"), "<footer>meter</footer>\n");
  const head = await commitAll(dir, "feat: add the meter's footer");

  const guard = installedCopyGuard(REFUSAL);
  const record: Partial<TaskRecord> = {
    id: TASK,
    deviceId: THERE,
    repoId: "r-meter",
    branch,
    status: "active",
    workspaceState: "present",
  };
  const notes: { text: string; data?: unknown }[] = [];
  const placed = copiesThere({
    dataDir,
    copies,
    records: (taskId) => (taskId === TASK ? record : undefined),
    home: {
      repoDir: home,
      askBeforeChange: (change) => askCopyHooks(guard.copyHooks, change),
      note: (_taskId, text, noted) => notes.push({ text, data: noted.data }),
    },
  });
  return {
    origin,
    home,
    there: dir,
    main,
    branch,
    head,
    copies,
    guard,
    placed,
    notes,
    close: () => {
      record.status = "done";
    },
    homeBranch: () => commitOf(home, `refs/heads/${branch}`),
  };
}

describe("a placed task's work at the home while hook answers are required", () => {
  it("comes into the project's clone here only once the home's hook answers", async () => {
    const t = await placedTask();
    t.guard.refuse(true);

    await t.placed.bringBranchHome(TASK);
    expect(await t.homeBranch()).toBeNull();
    await expect(t.placed.bringBranchHome(TASK, true)).rejects.toThrow(REFUSAL);
    expect(await t.homeBranch()).toBeNull();

    t.guard.refuse(false);
    await t.placed.bringBranchHome(TASK);
    expect(await t.homeBranch()).toBe(t.head);

    // The crewmate there dropped its commit: the home has the commit the
    // branch is at now, so no bundle crosses and only the ref would move.
    await git(t.there, ["reset", "--quiet", "--hard", t.main]);
    t.guard.refuse(true);
    await t.placed.bringBranchHome(TASK);
    expect(await t.homeBranch()).toBe(t.head);
    t.guard.refuse(false);
    await t.placed.bringBranchHome(TASK);
    expect(await t.homeBranch()).toBe(t.main);

    const bringHome = {
      operation: "bring-home",
      task: TASK,
      repository: t.origin,
      branch: t.branch,
    };
    expect(t.guard.calls().map((call) => call.tool_input)).toEqual([
      bringHome,
      bringHome,
      bringHome,
      bringHome,
      bringHome,
    ]);
  });

  it("keeps a closed task's copy there, its work and its branch here when the home's hook refuses its retire, and says so once", async () => {
    const t = await placedTask();
    await t.placed.bringBranchHome(TASK);
    t.close();
    t.guard.refuse(true);

    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("kept");
    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("kept");
    expect(t.copies.has(TASK)).toBe(true);
    expect(await t.homeBranch()).toBe(t.head);
    expect(await commitOf(t.home, keptRefFor(TASK))).toBeNull();
    expect(t.notes).toEqual([
      {
        text: expect.any(String),
        data: {
          said: { m: "taskCopyKeptHooksRefused" },
          kept: true,
          reason: expect.stringContaining(REFUSAL),
        },
      },
    ]);

    t.guard.refuse(false);
    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("removed");
    expect(t.copies.has(TASK)).toBe(false);
    expect(await t.homeBranch()).toBeNull();
    const kept = await commitOf(t.home, keptRefFor(TASK));
    expect(kept).not.toBeNull();
    await git(t.home, ["merge-base", "--is-ancestor", t.head, kept ?? ""]);

    const retire = { operation: "retire", task: TASK, repository: t.origin, branch: t.branch };
    const bringHome = {
      operation: "bring-home",
      task: TASK,
      repository: t.origin,
      branch: t.branch,
    };
    expect(
      t.guard
        .calls()
        .map((call) => call.tool_input)
        .slice(1),
    ).toEqual([retire, retire, retire, bringHome]);
  });

  it("keeps a closed task's copy there and its branch here when the home's hook refuses the person's discard", async () => {
    const t = await placedTask();
    await t.placed.bringBranchHome(TASK);
    t.close();
    t.guard.refuse(true);

    expect(await t.placed.discard(TASK)).toBe("kept");
    expect(t.copies.has(TASK)).toBe(true);
    expect(await t.homeBranch()).toBe(t.head);

    t.guard.refuse(false);
    expect(await t.placed.discard(TASK)).toBe("removed");
    expect(t.copies.has(TASK)).toBe(false);
    expect(await t.homeBranch()).toBeNull();
  });
});
