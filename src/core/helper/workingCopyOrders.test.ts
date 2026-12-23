import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { installedCopyGuard } from "../../../tests/helpers/hookGuard";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { WorkingCopyChannel } from "../hooks/workingCopyHooks";
import { StartFailure, startFailureReason } from "../orchestrator/startSettle";
import { PreparationFailed } from "../placed/placedCopies";
import { git } from "../workspace/git";
import { keptRefFor } from "../workspace/workspaceService";
import { PlacedTasks } from "./placedTasks";
import { WorkingCopies } from "./workingCopies";
import { type CopyingConversation, workingCopyOrder } from "./workingCopyOrders";

/**
 * Issue #15, phase 1, clauses 6 to 8: while the organization's
 * `requireHookAnswers` holds on a computer that runs work, each order that
 * changes a task's working copy there asks the organization's hooks first,
 * as a `WorkingCopy` call naming the operation, the task, the project
 * without any sign-in and the branch, null where not yet known; a refusal
 * changes nothing and its words reach the home; a read, and a saved answer
 * returned again, ask nothing; with the choice off nothing is asked. Real
 * git, a real hook script at an absolute path, and the computer's real
 * order handler.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const REFUSAL = "The guard holds working copies today.";
const REFUSAL_MORE = "Ask the platform team to lift the hold.";

/** A project where it lives, with one commit on `main`. */
async function project() {
  const root = scratchDir("infinitary-copy-hooks-project-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const seed = join(root, "seed");
  await git(root, ["clone", "--quiet", origin, seed]);
  writeFileSync(join(seed, "README.md"), "# website\n");
  await git(seed, ["add", "-A"]);
  await git(seed, [
    "-c",
    "user.name=Crewmate",
    "-c",
    "user.email=crew@localhost",
    "commit",
    "-q",
    "-m",
    "chore: start the website",
  ]);
  await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
  return { origin, main: await git(seed, ["rev-parse", "HEAD"]) };
}

/**
 * A computer that runs work, with an organization hook installed as an
 * administrator installs one, whose refusal takes two lines.
 */
function computer() {
  const dataDir = scratchDir("infinitary-copy-hooks-computer-");
  const guard = installedCopyGuard(`${REFUSAL}\n${REFUSAL_MORE}`);
  const copies = new WorkingCopies(dataDir, { pool: false });
  const tasks = new PlacedTasks(dataDir, copies.worktreesDir);
  const held = new Map<string, CopyingConversation>();
  const released: string[] = [];
  const host = {
    copies,
    tasks,
    hold: (task: string) => {
      let found = held.get(task);
      if (!found) {
        found = {
          task,
          state: { turn: 0, seq: 0, kept: 0, closed: false },
          session: null,
          opening: null,
          orders: new Map(),
          copying: new Map(),
        };
        held.set(task, found);
      }
      return found;
    },
    remember: (conversation: CopyingConversation, orderId: string, answer: unknown) =>
      conversation.orders.set(orderId, answer),
    busy: () => false,
    releaseConversation: async (conversation: CopyingConversation) => {
      released.push(conversation.task);
    },
    hooks: guard.hooks,
  };
  return {
    dataDir,
    copies,
    tasks,
    held,
    released,
    order: (channel: WorkingCopyChannel, request: object) =>
      workingCopyOrder(host, channel, [request]),
    refuse: guard.refuse,
    require: guard.require,
    calls: guard.calls,
    /** The hook's words as a refusal carries them: named by its command, its two lines on one. */
    words: `Organization policy: ${guard.command}: ${REFUSAL} ${REFUSAL_MORE}`,
  };
}

const failure = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => {
      throw new Error("expected the order to be refused");
    },
    (caught: Error) => caught.message,
  );

describe("a computer that runs work while its organization requires hook answers", () => {
  it("asks before a task's first working copy is made, and a refusal makes none and names the hook's reason", async () => {
    const at = computer();
    at.refuse(true);

    const answer = await at.order("inf:working-copy:prepare", {
      orderId: "prepare-1",
      task: "t-refused",
      project: { origin: "https://builder:not-a-password@example.invalid/acme/website.git" },
      branch: "inf/website-footer",
    });

    expect(answer).toEqual({
      refused: "preparation-failed",
      message: expect.stringContaining(REFUSAL),
    });
    const { message } = answer as { message: string };
    expect(message).toContain(
      "The organization's hooks refused the prepare of this task's working copy.",
    );
    // The home throws the reply as a preparation failure, which a start may wrap again.
    const reason = startFailureReason(
      new StartFailure(startFailureReason(new PreparationFailed(message))),
    );
    expect(reason).toContain(REFUSAL);
    expect(reason).toContain(REFUSAL_MORE);
    expect(at.copies.has("t-refused")).toBe(false);
    expect(existsSync(join(at.dataDir, "repos"))).toBe(false);
    const [call, ...more] = at.calls();
    expect(more).toEqual([]);
    expect(call).toMatchObject({
      hook_event_name: "PreToolUse",
      tool_name: "WorkingCopy",
      session_id: "t-refused",
      cwd: at.tasks.folders("t-refused").temp,
    });
    expect(call?.tool_input).toEqual({
      operation: "prepare",
      task: "t-refused",
      repository: "https://example.invalid/acme/website.git",
      branch: "inf/website-footer",
    });
    // No conversation is open yet, so no transcript is named.
    expect(call).not.toHaveProperty("transcript_path");
  });

  it("asks again on each retry of a preparation whose earlier try is unknown, and keeps it unknown with the reason", async () => {
    const at = computer();
    at.refuse(true);
    at.held.set("t-retry", {
      task: "t-retry",
      state: { turn: 0, seq: 0, kept: 0, closed: false },
      session: null,
      opening: null,
      orders: new Map([["prepare-2", { refused: "preparation-unknown" }]]),
      copying: new Map(),
    });
    const retry = () =>
      at.order("inf:working-copy:prepare", {
        orderId: "prepare-2",
        task: "t-retry",
        branch: "inf/website-footer",
      });

    expect(await retry()).toEqual({
      refused: "preparation-unknown",
      message: expect.stringContaining(REFUSAL),
    });
    expect(await retry()).toEqual({
      refused: "preparation-unknown",
      message: expect.stringContaining(REFUSAL),
    });
    expect(at.calls()).toHaveLength(2);
    expect(at.copies.has("t-retry")).toBe(false);
  });

  it("goes on once the hooks answer clean, and returns a saved answer again without asking", async () => {
    const { origin } = await project();
    const at = computer();
    const prepare = () =>
      at.order("inf:working-copy:prepare", {
        orderId: "prepare-3",
        task: "t-clean",
        project: { origin },
        branch: "inf/website-footer",
      });

    const made = await prepare();
    expect(made).toMatchObject({ branch: "inf/website-footer" });
    expect(at.copies.has("t-clean")).toBe(true);
    expect(await prepare()).toEqual(made);
    expect(at.calls().map((call) => call.tool_input)).toEqual([
      { operation: "prepare", task: "t-clean", repository: origin, branch: "inf/website-footer" },
    ]);
  });

  it("asks before every other change to a working copy, with its project and branch, and a refusal leaves it as it was", async () => {
    const { origin, main } = await project();
    const at = computer();
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-4",
      task: "t-guarded",
      project: { origin },
      branch: "inf/website-footer",
    });
    const dir = at.copies.dir("t-guarded");
    const head = await git(dir, ["rev-parse", "HEAD"]);
    const repo = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const artifact = Buffer.from("a run's artifact\n");
    const artifactPiece = {
      task: "t-guarded",
      runId: 7,
      artifactId: 9,
      size: artifact.length,
      sha256: createHash("sha256").update(artifact).digest("hex"),
      offset: 0,
      data: artifact.toString("base64"),
    };
    const adopt = {
      orderId: "adopt-1",
      task: "t-guarded",
      from: "inf/website-footer",
      to: "inf/website-rebuilt",
    };
    at.refuse(true);

    // A close's keep and retire answer the refusal by its kind, which the
    // home reads to keep the copy; the rest fail with its words.
    const answered = [
      ["inf:working-copy:keep", { orderId: "keep-1", task: "t-guarded" }],
      ["inf:working-copy:retire", { orderId: "retire-1", task: "t-guarded", kept: null }],
      [
        "inf:working-copy:retire",
        { orderId: "retire-2", task: "t-guarded", kept: null, discard: true },
      ],
    ] as const;
    expect(
      await failure(
        at.order("inf:working-copy:install", { orderId: "install-1", task: "t-guarded" }),
      ),
    ).toContain(REFUSAL);
    for (const [channel, request] of answered)
      expect(await at.order(channel, request), channel).toEqual({
        refused: "hooks",
        message: expect.stringContaining(REFUSAL),
        words: at.words,
      });
    const refused = [
      ["inf:working-copy:move-out", { orderId: "move-out-1", task: "t-guarded" }],
      ["inf:working-copy:revision", { task: "t-guarded", freshReading: true }],
      [
        "inf:working-copy:source-ref",
        {
          task: "t-guarded",
          name: "source-1.bundle",
          from: "refs/heads/main",
          to: "refs/infinitary/sources/source-1",
          sha: main,
          size: 1,
          sha256: "0".repeat(64),
        },
      ],
      ["inf:working-copy:artifact", artifactPiece],
    ] as const;
    for (const [channel, request] of refused)
      expect(await failure(at.order(channel, request)), channel).toContain(REFUSAL);
    expect(await failure(at.order("inf:working-copy:adopt-branch", adopt))).toContain(REFUSAL);

    const asked = (operation: string, branch = "inf/website-footer") => ({
      operation,
      task: "t-guarded",
      repository: origin,
      branch,
    });
    expect(at.calls().map((call) => call.tool_input)).toEqual([
      { operation: "prepare", task: "t-guarded", repository: origin, branch: "inf/website-footer" },
      asked("install"),
      asked("keep"),
      asked("retire"),
      asked("retire"),
      asked("move-out"),
      asked("revision"),
      asked("source-ref"),
      asked("artifact"),
      asked("adopt-branch", "inf/website-rebuilt"),
    ]);
    expect(
      at
        .calls()
        .slice(1)
        .every((call) => call.cwd === dir),
    ).toBe(true);
    // Nothing changed: the same checkout, branch and refs, no kept save, no
    // artifact, the conversation never let go, and nothing remembered.
    expect(at.copies.has("t-guarded")).toBe(true);
    expect(await git(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(await git(dir, ["symbolic-ref", "--short", "HEAD"])).toBe("inf/website-footer");
    await expect(
      git(repo, ["rev-parse", "--verify", "--quiet", keptRefFor("t-guarded")]),
    ).rejects.toThrow();
    await expect(
      git(repo, ["rev-parse", "--verify", "--quiet", "refs/infinitary/sources/source-1"]),
    ).rejects.toThrow();
    await expect(
      git(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/inf/website-rebuilt"]),
    ).rejects.toThrow();
    expect(existsSync(join(dir, ".infinitary-artifacts"))).toBe(false);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(at.released).toEqual([]);
    expect([...(at.held.get("t-guarded")?.orders.keys() ?? [])]).toEqual(["prepare-4"]);

    // Once the hook answers clean, the same orders ask again and go through.
    at.refuse(false);
    expect(
      await at.order("inf:working-copy:install", { orderId: "install-1", task: "t-guarded" }),
    ).toEqual({ outcome: "skipped" });
    expect(await at.order("inf:working-copy:artifact", artifactPiece)).toEqual({
      outcome: "written",
    });
    expect(existsSync(join(dir, ".infinitary-artifacts"))).toBe(true);
    // Work rebuilt on a branch of its own moves the task's mark there.
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-5",
      task: "t-rebuilt",
      project: { origin },
      branch: "website-footer",
    });
    await git(at.copies.dir("t-rebuilt"), ["checkout", "-q", "-b", "website-rebuilt"]);
    const moved = {
      orderId: "adopt-2",
      task: "t-rebuilt",
      from: "website-footer",
      to: "website-rebuilt",
    };
    at.refuse(true);
    expect(await failure(at.order("inf:working-copy:adopt-branch", moved))).toContain(REFUSAL);
    at.refuse(false);
    expect(await at.order("inf:working-copy:adopt-branch", moved)).toEqual({ ok: true });
    expect(
      at
        .calls()
        .slice(-5)
        .map((call) => call.tool_input.operation),
    ).toEqual(["install", "artifact", "prepare", "adopt-branch", "adopt-branch"]);
  });

  it("names the builder's project for a review's new working copy, and a left-over branch's project and branch for its retire", async () => {
    const { origin, main } = await project();
    const at = computer();
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-7",
      task: "t-builder",
      project: { origin },
      branch: "inf/website-footer",
    });
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-8",
      task: "t-left",
      project: { origin },
      branch: "inf/website-left",
    });
    // A removal cut short: the folder is gone and the task's branch stays.
    const left = at.copies.dir("t-left");
    const repo = await git(left, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    await git(repo, ["worktree", "remove", "--force", left]);
    at.refuse(true);

    const review = await at.order("inf:working-copy:prepare", {
      orderId: "prepare-9",
      task: "t-review",
      base: { task: "t-builder", headSha: main },
    });
    const retired = await at.order("inf:working-copy:retire", {
      orderId: "retire-3",
      task: "t-left",
      kept: null,
    });

    expect(review).toMatchObject({ refused: "preparation-failed" });
    expect(retired).toEqual({
      refused: "hooks",
      message: expect.stringContaining(REFUSAL),
      words: at.words,
    });
    expect(
      at
        .calls()
        .map((call) => call.tool_input)
        .slice(2),
    ).toEqual([
      { operation: "prepare", task: "t-review", repository: origin, branch: null },
      { operation: "retire", task: "t-left", repository: origin, branch: "inf/website-left" },
    ]);
    await expect(
      git(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/inf/website-left"]),
    ).resolves.not.toBe("");
  });

  it("asks again when a refused keep or retire comes again, and does it once the hook allows it", async () => {
    const { origin } = await project();
    const at = computer();
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-10",
      task: "t-closing",
      project: { origin },
      branch: "inf/website-closing",
    });
    const dir = at.copies.dir("t-closing");
    writeFileSync(join(dir, "footer.html"), "<footer>website</footer>\n");
    const repo = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const refusal = {
      refused: "hooks",
      message: expect.stringContaining(REFUSAL),
      words: at.words,
    };
    const keep = { orderId: "keep-2", task: "t-closing" };

    at.refuse(true);
    expect(await at.order("inf:working-copy:keep", keep)).toEqual(refusal);
    await expect(
      git(repo, ["rev-parse", "--verify", "--quiet", keptRefFor("t-closing")]),
    ).rejects.toThrow();
    at.refuse(false);
    const kept = await at.order("inf:working-copy:keep", keep);
    expect(kept).toEqual({ kept: expect.objectContaining({ sha: expect.any(String) }) });
    const sha = (kept as { kept: { sha: string } }).kept.sha;
    expect(await git(repo, ["rev-parse", keptRefFor("t-closing")])).toBe(sha);

    const retire = { orderId: "retire-4", task: "t-closing", kept: sha };
    at.refuse(true);
    expect(await at.order("inf:working-copy:retire", retire)).toEqual(refusal);
    expect(at.copies.has("t-closing")).toBe(true);
    at.refuse(false);
    expect(await at.order("inf:working-copy:retire", retire)).toEqual({ ok: true });
    expect(at.copies.has("t-closing")).toBe(false);
    expect(
      at
        .calls()
        .slice(1)
        .map((call) => call.tool_input.operation),
    ).toEqual(["keep", "keep", "retire", "retire"]);
  });

  it("asks before moved work or a seed makes a working copy or a workspace, and a refusal makes neither", async () => {
    const { origin, main } = await project();
    const at = computer();
    at.refuse(true);

    const moveIn = {
      orderId: "move-in-1",
      task: "t-moved",
      project: { origin },
      head: main,
      branch: "inf/website-moved",
    };
    const seed = { task: "t-seeded", sha: main };
    const moved = await failure(at.order("inf:working-copy:move-in", moveIn));
    const seeded = await failure(at.order("inf:working-copy:seed", seed));

    expect(moved).toContain(REFUSAL);
    expect(seeded).toContain(REFUSAL);
    expect(at.calls().map((call) => call.tool_input)).toEqual([
      { operation: "move-in", task: "t-moved", repository: origin, branch: "inf/website-moved" },
      { operation: "seed", task: "t-seeded", repository: null, branch: null },
    ]);
    expect(at.copies.has("t-moved")).toBe(false);
    expect(existsSync(join(at.dataDir, "default-workspace"))).toBe(false);

    // Once the hook answers clean, the same orders ask again and go on: the
    // move clones its project and names the commits it lacks, and the seed
    // makes the workspace and asks for the home's commit.
    at.refuse(false);
    expect(await at.order("inf:working-copy:move-in", moveIn)).toEqual({
      outcome: "need",
      have: [main],
    });
    expect(await at.order("inf:working-copy:seed", seed)).toEqual({ outcome: "need" });
    expect(existsSync(join(at.dataDir, "default-workspace"))).toBe(true);
    expect(
      at
        .calls()
        .slice(-2)
        .map((call) => call.tool_input.operation),
    ).toEqual(["move-in", "seed"]);
  });

  it("asks nothing for a read, even while every hook refuses", async () => {
    const { origin } = await project();
    const at = computer();
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-5",
      task: "t-read",
      project: { origin },
    });
    at.refuse(true);
    const asked = at.calls().length;

    expect(await at.order("inf:working-copy:status", { task: "t-read" })).toMatchObject({
      present: true,
    });
    expect(await at.order("inf:working-copy:check-files", { task: "t-read", files: [] })).toEqual({
      checks: [],
    });
    expect(
      await at.order("inf:working-copy:bundle", { task: "t-read", ref: "branch", have: [] }),
    ).toMatchObject({ sha: expect.any(String) });
    expect(at.calls()).toHaveLength(asked);
  });

  it("reads no project for a review's working copy with the choice off, and with it on reads only what the order does not name", async () => {
    const { origin, main } = await project();
    const at = computer();
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-11",
      task: "t-builder",
      project: { origin },
      branch: "inf/website-footer",
    });
    const named = vi.spyOn(at.copies, "named");
    at.require(null);

    expect(
      await at.order("inf:working-copy:prepare", {
        orderId: "prepare-12",
        task: "t-review",
        base: { task: "t-builder", headSha: main },
      }),
    ).toMatchObject({ dir: at.copies.dir("t-review") });
    expect(named).not.toHaveBeenCalled();

    at.require("everywhere");
    await at.order("inf:working-copy:prepare", {
      orderId: "prepare-13",
      task: "t-named",
      project: { origin },
      branch: "inf/website-named",
    });
    expect(named).not.toHaveBeenCalled();
    expect(
      at
        .calls()
        .map((call) => call.tool_input)
        .slice(1),
    ).toEqual([
      { operation: "prepare", task: "t-named", repository: origin, branch: "inf/website-named" },
    ]);
  });

  it("asks nothing with the choice off, so a refusing hook changes nothing", async () => {
    const { origin } = await project();
    const at = computer();
    at.require(null);
    at.refuse(true);

    expect(
      await at.order("inf:working-copy:prepare", {
        orderId: "prepare-6",
        task: "t-off",
        project: { origin },
      }),
    ).toMatchObject({ cloned: true });
    expect(at.calls()).toEqual([]);
  });
});
