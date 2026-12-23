import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { copiesThere, THERE } from "../../../tests/helpers/copiesThere";
import { installedCopyGuard } from "../../../tests/helpers/hookGuard";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import type { TaskRecord } from "../storage/taskRecords";
import { commitOf } from "../workspace/bundles";
import { askCopyHooks } from "../workspace/copyHooks";
import { git } from "../workspace/git";
import { keptRefFor, WorkspaceService } from "../workspace/workspaceService";

/**
 * Issue #15, phase 1, clauses 6 and 7: while the home's own policy requires
 * hook answers, the home asks its organization's hooks before a placed
 * task's work comes into the project's clone here (`bring-home`) and before
 * a closed placed task's copy there goes with its branch here (`retire`),
 * and the computer that runs work asks its own before it saves or deletes
 * that copy. A refusal on either computer moves no ref here and keeps the
 * copy there with its work; a refused retire says so once, and a refused
 * bring at a turn's end once until one goes through. Real git on both
 * computers, a real hook script at an absolute path on each, and the
 * computer's own order handler.
 */

// Integration budget (docs/test-cohorts.md): real git on both computers and a real hook per change.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const REFUSAL = "The guard holds the project clone today.";
const THERE_REFUSAL = "The guard holds working copies on this computer today.";
const TASK = "t-placed";

/** The note a copy the hooks keep takes: the catalog's line with their words, the whole refusal beside it. */
const keptBy = (words: string) => ({
  text: expect.any(String),
  data: {
    said: { m: "taskCopyKeptHooksRefused", a: { words } },
    feedLine: true,
    kept: true,
    reason: expect.stringContaining(words),
  },
});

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
  const thereGuard = installedCopyGuard(THERE_REFUSAL);
  let recorded = true;
  const record: Partial<TaskRecord> = {
    id: TASK,
    deviceId: THERE,
    repoId: "r-meter",
    branch,
    status: "active",
    workspaceState: "present",
  };
  const notes: { text: string; data?: unknown }[] = [];
  const events: unknown[] = [];
  // The home's own default-branch fetch, as the product hands it over.
  const workspace = new WorkspaceService(
    appPathsFor(scratchDir("infinitary-placed-copy-hooks-home-")),
    {
      pool: false,
    },
  );
  const placed = copiesThere({
    dataDir,
    copies,
    hooks: thereGuard.hooks,
    projects: ["r-meter"],
    records: (taskId) => (taskId === TASK && recorded ? record : undefined),
    broadcast: (event) => events.push(event),
    home: {
      repoDir: home,
      askBeforeChange: (change) => askCopyHooks(guard.copyHooks, change),
      refreshDefaultBranch: (repoDir) => workspace.dispatchBase(repoDir),
      note: (_taskId, text, noted) => notes.push({ text, data: noted.data }),
    },
  });
  return {
    origin,
    seed,
    home,
    there: dir,
    main,
    branch,
    head,
    copies,
    guard,
    thereGuard,
    placed,
    notes,
    events,
    /** Each hook's words as a refusal carries them, named by its command. */
    words: `Organization policy: ${guard.command}: ${REFUSAL}`,
    thereWords: `Organization policy: ${thereGuard.command}: ${THERE_REFUSAL}`,
    close: () => {
      record.status = "done";
    },
    /** This Mac no longer records the task, as after a purge: its copy there is a leftover. */
    forget: () => {
      recorded = false;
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

    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("refused");
    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("refused");
    expect(t.copies.has(TASK)).toBe(true);
    expect(await t.homeBranch()).toBe(t.head);
    expect(await commitOf(t.home, keptRefFor(TASK))).toBeNull();
    expect(t.notes).toEqual([keptBy(t.words)]);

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

  it.each(["retire", "bring-home"])(
    "refuses the person's discard with the hook's words, keeping a closed task's copy there and its branch here, when the home's hook refuses its %s",
    async (operation) => {
      const t = await placedTask();
      await t.placed.bringBranchHome(TASK);
      t.close();
      t.guard.refuse(true, operation);

      await expect(t.placed.discard(TASK)).rejects.toThrow(REFUSAL);
      expect(t.copies.has(TASK)).toBe(true);
      expect(await t.homeBranch()).toBe(t.head);
      expect(t.notes).toEqual([keptBy(t.words)]);

      t.guard.refuse(false);
      expect(await t.placed.discard(TASK)).toBe("removed");
      expect(t.copies.has(TASK)).toBe(false);
      expect(await t.homeBranch()).toBeNull();
    },
  );

  it("notes once that the work was not brought here when the home's hook refuses a bring at a turn's end, until one goes through", async () => {
    const t = await placedTask();
    t.guard.refuse(true);
    await t.placed.bringBranchHome(TASK);
    await t.placed.bringBranchHome(TASK);
    const notBrought = {
      text: expect.any(String),
      data: {
        said: { m: "taskWorkHomeHooksRefused", a: { words: t.words } },
        feedLine: true,
        reason: expect.stringContaining(REFUSAL),
      },
    };
    expect(t.notes).toEqual([notBrought]);

    t.guard.refuse(false);
    await t.placed.bringBranchHome(TASK);
    expect(await t.homeBranch()).toBe(t.head);
    writeFileSync(join(t.there, "header.html"), "<header>meter</header>\n");
    await commitAll(t.there, "feat: add the meter's header");
    t.guard.refuse(true);
    await t.placed.bringBranchHome(TASK);
    expect(await t.homeBranch()).toBe(t.head);
    expect(t.notes).toEqual([notBrought, notBrought]);
  });

  it.each(["keep", "retire"])(
    "keeps a closed task's copy there and its branch here when that computer's hook refuses its %s, and says so once",
    async (operation) => {
      const t = await placedTask();
      await t.placed.bringBranchHome(TASK);
      t.close();
      t.thereGuard.refuse(true, operation);

      expect(await t.placed.retire(TASK, { noteKept: true })).toBe("refused");
      expect(await t.placed.retire(TASK, { noteKept: true })).toBe("refused");
      expect(t.copies.has(TASK)).toBe(true);
      expect(await t.homeBranch()).toBe(t.head);
      expect(t.notes).toEqual([keptBy(t.thereWords)]);

      t.thereGuard.refuse(false);
      expect(await t.placed.retire(TASK, { noteKept: true })).toBe("removed");
      expect(t.copies.has(TASK)).toBe(false);
      expect(await t.homeBranch()).toBeNull();
      expect(t.thereGuard.calls().map((call) => call.tool_input.operation)).toEqual(
        operation === "keep"
          ? ["keep", "keep", "keep", "retire"]
          : ["keep", "retire", "keep", "retire", "keep", "retire"],
      );
    },
  );

  it.each(["keep", "retire"])(
    "refuses the person's discard with the hook's words, keeping a closed task's copy there, when that computer's hook refuses its %s",
    async (operation) => {
      const t = await placedTask();
      await t.placed.bringBranchHome(TASK);
      t.close();
      t.thereGuard.refuse(true, operation);

      await expect(t.placed.discard(TASK)).rejects.toThrow(THERE_REFUSAL);
      expect(t.copies.has(TASK)).toBe(true);
      expect(await t.homeBranch()).toBe(t.head);
      expect(t.notes).toEqual([keptBy(t.thereWords)]);

      t.thereGuard.refuse(false);
      expect(await t.placed.discard(TASK)).toBe("removed");
      expect(t.copies.has(TASK)).toBe(false);
    },
  );

  it("answers a copy that computer's hook keeps apart from a failed save when a contact retires it, and notes it once with the hook's words", async () => {
    const t = await placedTask();
    await t.placed.bringBranchHome(TASK);
    t.close();
    t.thereGuard.refuse(true, "retire");

    // A contact retires a closed task's copy without `noteKept`, and names
    // only the copies it answers `kept` as ones whose work could not be saved.
    expect(await t.placed.retire(TASK)).toBe("refused");
    expect(await t.placed.retire(TASK)).toBe("refused");
    expect(t.copies.has(TASK)).toBe(true);
    expect(t.notes).toEqual([keptBy(t.thereWords)]);

    t.thereGuard.refuse(false);
    expect(await t.placed.retire(TASK)).toBe("removed");
    expect(t.copies.has(TASK)).toBe(false);
  });

  it("keeps a leftover copy whose clean-up that computer's hook refuses, and says so once in the feed with the hook's words", async () => {
    const t = await placedTask();
    t.forget();
    t.thereGuard.refuse(true, "retire");

    await t.placed.retireLeftover(THERE, TASK);
    await t.placed.retireLeftover(THERE, TASK);
    expect(t.copies.has(TASK)).toBe(true);
    expect(t.events).toEqual([
      {
        type: "firstmate_note",
        text: expect.any(String),
        said: {
          m: "feedComputerLeftoverHooksRefused",
          a: { name: "Mac mini", branch: t.branch, words: t.thereWords },
        },
        taskId: TASK,
      },
    ]);

    t.thereGuard.refuse(false);
    await t.placed.retireLeftover(THERE, TASK);
    expect(t.copies.has(TASK)).toBe(false);
    expect(t.events).toHaveLength(1);
  });

  it("names the branch a leftover copy has there when the home asks before its work comes here", async () => {
    const t = await placedTask();
    t.forget();
    t.guard.refuse(true);

    await t.placed.retireLeftover(THERE, TASK);
    expect(t.copies.has(TASK)).toBe(true);
    expect(await commitOf(t.home, keptRefFor(TASK))).toBeNull();

    t.guard.refuse(false);
    await t.placed.retireLeftover(THERE, TASK);
    expect(t.copies.has(TASK)).toBe(false);
    const kept = await commitOf(t.home, keptRefFor(TASK));
    await git(t.home, ["merge-base", "--is-ancestor", t.head, kept ?? ""]);

    const bringHome = {
      operation: "bring-home",
      task: TASK,
      repository: t.origin,
      branch: t.branch,
    };
    expect(t.guard.calls().map((call) => call.tool_input)).toEqual([bringHome, bringHome]);
  });

  it("names the branch a leftover left there when its folder is gone and the home asks before its work comes here", async () => {
    const t = await placedTask();
    t.forget();
    const repo = await git(t.there, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    await git(repo, ["worktree", "remove", "--force", t.there]);
    t.guard.refuse(true);

    await t.placed.retireLeftover(THERE, TASK);
    expect(await commitOf(t.home, keptRefFor(TASK))).toBeNull();
    expect(await commitOf(repo, `refs/heads/${t.branch}`)).toBe(t.head);
    expect(t.guard.calls().map((call) => call.tool_input)).toEqual([
      { operation: "bring-home", task: TASK, repository: t.origin, branch: t.branch },
    ]);
  });

  it("keeps a closed task's copy there and saves nothing here when the home's hook refuses its kept work coming here after allowing its retire", async () => {
    const t = await placedTask();
    t.close();
    t.guard.refuse(true, "bring-home");

    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("refused");
    expect(t.copies.has(TASK)).toBe(true);
    expect(await commitOf(t.home, keptRefFor(TASK))).toBeNull();
    expect(t.notes).toEqual([keptBy(t.words)]);

    t.guard.refuse(false);
    expect(await t.placed.retire(TASK, { noteKept: true })).toBe("removed");
    expect(t.copies.has(TASK)).toBe(false);
    const kept = await commitOf(t.home, keptRefFor(TASK));
    await git(t.home, ["merge-base", "--is-ancestor", t.head, kept ?? ""]);
    expect(t.guard.calls().map((call) => call.tool_input.operation)).toEqual([
      "retire",
      "bring-home",
      "retire",
      "bring-home",
    ]);
  });

  it("moves nothing here when that computer's hook refuses moving a task's work off it, and moves it once the hook allows", async () => {
    const t = await placedTask();
    const pack = join(scratchDir("infinitary-placed-move-"), "move.pack");
    t.thereGuard.refuse(true, "move-out");

    await expect(t.placed.moveOut(THERE, TASK, "1", pack)).rejects.toThrow(THERE_REFUSAL);
    expect(await t.homeBranch()).toBeNull();
    expect(existsSync(pack)).toBe(false);
    expect(t.copies.has(TASK)).toBe(true);
    expect(await git(t.there, ["rev-parse", "HEAD"])).toBe(t.head);

    t.thereGuard.refuse(false);
    expect(await t.placed.moveOut(THERE, TASK, "2", pack)).toMatchObject({
      head: t.head,
      branch: t.branch,
    });
    expect(await t.homeBranch()).toBe(t.head);
    expect(existsSync(pack)).toBe(true);
  });

  it("hands starting work to that computer, whose checkout holds a commit this Mac lacks, only once its hook allows it", async () => {
    const t = await placedTask();
    await git(t.home, ["checkout", "-q", "-b", "inf/meter-header"]);
    writeFileSync(join(t.home, "header.html"), "<header>meter</header>\n");
    const source = await commitAll(t.home, "feat: add the meter's header");
    await git(t.home, ["checkout", "-q", "main"]);
    const repo = await git(t.there, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const refsThere = () => git(repo, ["for-each-ref", "--format=%(refname) %(objectname)"]);
    const before = await refsThere();
    t.thereGuard.refuse(true, "source-ref");

    await expect(
      t.placed.sourceRef(THERE, TASK, "r-meter", "source-1", "inf/meter-header"),
    ).rejects.toThrow(THERE_REFUSAL);
    expect(await refsThere()).toBe(before);
    expect(await git(t.there, ["rev-parse", "HEAD"])).toBe(t.head);

    t.thereGuard.refuse(false);
    const to = await t.placed.sourceRef(THERE, TASK, "r-meter", "source-1", "inf/meter-header");
    expect(await git(repo, ["rev-parse", to])).toBe(source);
    expect(await git(t.there, ["rev-parse", "HEAD"])).toBe(t.head);
  });

  it("fetches the default branch a new working copy there started from before handing it starting work, refused and then allowed by that computer's hook", async () => {
    const t = await placedTask();
    writeFileSync(join(t.seed, "CHANGELOG.md"), "# changes\n");
    const ahead = await commitAll(t.seed, "docs: start the meter's changes");
    await git(t.seed, ["push", "--quiet", "origin", "HEAD:main"]);
    await git(t.home, ["checkout", "-q", "-b", "inf/meter-header"]);
    writeFileSync(join(t.home, "header.html"), "<header>meter</header>\n");
    const source = await commitAll(t.home, "feat: add the meter's header");
    await git(t.home, ["checkout", "-q", "main"]);
    const { dir } = await t.copies.prepare("t-ahead", { origin: t.origin });
    expect(await git(dir, ["rev-parse", "HEAD"])).toBe(ahead);
    expect(await commitOf(t.home, ahead)).toBeNull();
    const repo = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    t.thereGuard.refuse(true, "source-ref");

    await expect(
      t.placed.sourceRef(THERE, "t-ahead", "r-meter", "source-2", "inf/meter-header"),
    ).rejects.toThrow(THERE_REFUSAL);
    await expect(
      git(repo, ["rev-parse", "--verify", "--quiet", "refs/infinitary/sources/t-ahead-source-2"]),
    ).rejects.toThrow();

    t.thereGuard.refuse(false);
    const to = await t.placed.sourceRef(
      THERE,
      "t-ahead",
      "r-meter",
      "source-3",
      "inf/meter-header",
    );
    expect(await git(repo, ["rev-parse", to])).toBe(source);
    // The home fetched what that computer started from, so the bundle could leave it out.
    expect(await commitOf(t.home, "refs/remotes/origin/main")).toBe(ahead);
    expect(await git(dir, ["rev-parse", "HEAD"])).toBe(ahead);
  });
});
