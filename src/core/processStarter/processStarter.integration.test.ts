import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { runHook } from "../hooks/hookRunner";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { JobManager } from "../jobs/jobManager";
import { journalOomdStopped } from "../placed/crewMemory";
import { processRoots } from "../placed/processRoots";
import { forkChildProcess } from "../sql/forkChildProcess";
import { runGitProcess } from "../workspace/gitProcess";
import { STARTER_ENDED, startProcess, startProcessesThrough } from "./processStarter";
import type { StarterAnswer } from "./protocol";

/**
 * docs/architecture.md §17, "Starting programs on Linux": each caller keeps
 * what it had when the starter process starts its program. The starter here is
 * the built entry's source under Node's `fork`; `sh` and `/proc` are Linux's.
 */

const ENTRY = join(__dirname, "starterProcess.ts");
vi.setConfig({ testTimeout: 15_000 });
/** The output the starter holds untaken before it stops reading (docs/architecture.md §17). */
const HELD = 1024 * 1024;
const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
const git = (script: string, options: Partial<Parameters<typeof runGitProcess>[2]> = {}) =>
  runGitProcess("/bin/sh", ["-c", script], { env, maxBuffer: 16 * 1024 * 1024, ...options });

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllEnvs();
});

/** A starter in use, once it has said it is ready. */
async function starter() {
  const helpers: HostChildProcess[] = [];
  let ready = 0;
  /** Answers that stay on their way to the app, as when the starter dies before they arrive. */
  const unheard = new Set<StarterAnswer["type"]>();
  const forked = forkChildProcess(ENTRY);
  const spawner: HostChildSpawner = {
    spawn: () => {
      const helper = forked.spawn();
      helpers.push(helper);
      helper.onMessage((message) => {
        if ((message as StarterAnswer).type === "ready") ready += 1;
      });
      return {
        pid: helper.pid,
        postMessage: (message) => helper.postMessage(message),
        onMessage: (listener) =>
          helper.onMessage((message) => {
            if (!unheard.has((message as StarterAnswer).type)) listener(message);
          }),
        onExit: (listener) => helper.onExit(listener),
        kill: () => helper.kill(),
      };
    },
  };
  const logged: string[] = [];
  stops.push(startProcessesThrough(spawner, (line) => logged.push(line)));
  const readyAgain = (count: number) => vi.waitFor(() => expect(ready).toBe(count), 10_000);
  await readyAgain(1);
  return { helpers, logged, readyAgain, unheard, pid: () => String(helpers.at(-1)?.pid) };
}

/** Whether a process is still running; one that ended and waits to be reaped is not. */
function running(pid: number): boolean {
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

/** A script that writes its own child's number to a file and waits on it. */
function sleeper() {
  const file = join(scratchDir("inf-starter-"), "pid");
  return {
    script: `sleep 30 & echo $! > '${file}'; wait`,
    pid: () =>
      vi.waitFor(() => {
        const pid = Number(readFileSync(file, "utf8"));
        expect(pid).toBeGreaterThan(0);
        return pid;
      }, 10_000),
  };
}

/** A script that ends at once, leaving a child that holds its output. */
function leftBehind() {
  const dir = scratchDir("inf-starter-");
  const written = (name: string) =>
    vi.waitFor(() => {
      const pid = Number(readFileSync(join(dir, name), "utf8"));
      expect(pid).toBeGreaterThan(0);
      return pid;
    }, 10_000);
  return {
    script: `echo $$ > '${dir}/leader'; sleep 30 & echo $! > '${dir}/child'`,
    leader: () => written("leader"),
    pid: () => written("child"),
  };
}

/** A script that leaves a file behind once it runs, and waits. */
function marker() {
  const file = join(scratchDir("inf-starter-"), "ran");
  return { script: `echo > '${file}'; sleep 30`, ran: () => existsSync(file) };
}

/** Long enough for a program that was not held back to have run. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 500));

const gone = (pid: number) => vi.waitFor(() => expect(running(pid)).toBe(false), 10_000);

describe.skipIf(process.platform !== "linux")("programs the starter process starts", () => {
  it("starts git, a hook and a crew shell as its own children, not the app's", async () => {
    const { pid } = await starter();
    expect((await git("echo $PPID")).trim()).toBe(pid());

    const hook = await runHook(
      {
        id: "hook",
        name: "guard",
        event: "PreToolUse",
        matcher: "Bash",
        timeout: 30,
        parts: ["echo $PPID"],
        files: [],
      },
      {},
      { copies: undefined, cwd: scratchDir("inf-starter-"), owner: "task-1" },
    );
    expect(hook).toMatchObject({ ran: true, code: 0, stdout: `${pid()}\n` });

    const jobs = new JobManager({ onExit: () => {}, belowUi: false });
    const outcome = await jobs.run({ ownerId: "task-1", command: "echo $PPID", cwd: "/tmp" });
    expect(outcome).toEqual({ kind: "done", exitCode: 0, output: pid() });
  });

  it("reads the system journal through the starter", async () => {
    const { pid } = await starter();
    const bin = scratchDir("inf-starter-");
    // A stand-in journal that names a unit after the process that started it.
    writeFileSync(
      join(bin, "journalctl"),
      `#!/bin/sh\necho '{"MESSAGE_ID":"d989611b15e44c9dbf31e3c81256e4ed","USER_UNIT":"by-'$PPID'.scope"}'\nexit 1\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${env.PATH}`);
    const unit = `by-${pid()}.scope`;
    // What it printed counts though it failed, as a journal cut short does.
    await expect(journalOomdStopped([unit], bin)).resolves.toEqual([unit]);
  });

  it("starts a program itself until the starter says it is ready", async () => {
    stops.push(startProcessesThrough(forkChildProcess(ENTRY)));
    expect((await git("echo $PPID")).trim()).toBe(String(process.pid));
  });

  it("gives a program its input, folder, environment, output and exit code", async () => {
    await starter();
    await expect(git("cat", { input: "from the app" })).resolves.toBe("from the app");
    await expect(git("pwd")).resolves.toBe(`${process.cwd()}\n`);
    await expect(git('echo "$ONLY"', { env: { ...env, ONLY: "given" } })).resolves.toBe("given\n");
    await expect(git("echo out; echo err >&2; exit 3")).rejects.toMatchObject({
      code: 3,
      stdout: "out\n",
      stderr: "err\n",
    });
    await expect(runGitProcess("/no/such/git", [], { env, maxBuffer: 1024 })).rejects.toMatchObject(
      { code: "ENOENT" },
    );
  });

  it("carries output larger than it holds untaken", async () => {
    await starter();
    const size = 8 * HELD;
    await expect(git(`head -c ${size} /dev/zero`)).resolves.toHaveLength(size);
  });

  it("stops reading a program whose output the app does not take", async () => {
    const helper = forkChildProcess(ENTRY).spawn();
    stops.push(helper.kill);
    let bytes = 0;
    let exited = false;
    helper.onMessage((message) => {
      const answer = message as StarterAnswer;
      if (answer.type === "output") bytes += answer.chunk.byteLength;
      if (answer.type === "exit") exited = true;
      if (answer.type === "started") helper.postMessage({ type: "go", id: 1 });
      if (answer.type === "ready")
        helper.postMessage({
          type: "start",
          id: 1,
          file: "/bin/sh",
          args: ["-c", `head -c ${8 * HELD} /dev/zero`],
          cwd: "/",
          env,
          detached: false,
          stdin: "ignore",
        });
    });
    await vi.waitFor(() => expect(bytes).toBeGreaterThan(HELD), 10_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(bytes).toBeLessThan(2 * HELD);
    expect(exited).toBe(false);
    helper.postMessage({ type: "taken", id: 1, bytes: 8 * HELD });
    await vi.waitFor(() => expect(bytes).toBeGreaterThan(2 * HELD), 10_000);
  });

  it("ends a git and every program it started at its time limit and at an abort", async () => {
    const { unheard } = await starter();
    const timed = sleeper();
    const run = git(timed.script, { timeoutMs: 1_000 });
    const rejected = expect(run).rejects.toMatchObject({ killed: true });
    const child = await timed.pid();
    await rejected;
    await gone(child);

    // Aborted before the app knows the program's number: it never runs.
    unheard.add("started");
    const aborted = marker();
    const abort = new AbortController();
    const early = git(aborted.script, { signal: abort.signal });
    await settled();
    abort.abort();
    await expect(early).rejects.toMatchObject({ name: "AbortError" });
    expect(aborted.ran()).toBe(false);
  });

  it("ends what a program left behind when asked to stop after it exited", async () => {
    const helper = forkChildProcess(ENTRY).spawn();
    stops.push(helper.kill);
    const left = leftBehind();
    helper.onMessage((message) => {
      const answer = message as StarterAnswer;
      if (answer.type === "started") helper.postMessage({ type: "go", id: 1 });
      if (answer.type === "ready")
        helper.postMessage({
          type: "start",
          id: 1,
          file: "/bin/sh",
          args: ["-c", left.script],
          cwd: "/",
          env,
          detached: true,
          stdin: "ignore",
        });
    });
    const child = await left.pid();
    await gone(await left.leader());
    helper.postMessage({ type: "kill", id: 1, signal: "SIGTERM" });
    await gone(child);
  });

  it("records a crew shell's task while it runs, and stops it with its group", async () => {
    await starter();
    const jobs = new JobManager({ onExit: () => {}, belowUi: false });
    const sleeping = sleeper();
    const outcome = await jobs.run({
      ownerId: "task-7",
      command: sleeping.script,
      cwd: "/tmp",
      background: true,
    });
    if (outcome.kind !== "job") throw new Error("expected a background job");
    const child = await sleeping.pid();
    const owned = () => [...processRoots.read()].filter(([, owner]) => owner === "task-7");
    expect(owned()).toHaveLength(1);
    await expect(jobs.stopOwned("task-7", outcome.jobId)).resolves.toMatchObject({ groups: 1 });
    await gone(child);
    await vi.waitFor(() => expect(owned()).toEqual([]));
  });

  it("ends a shell stopped before the app knows its number", async () => {
    await starter();
    const jobs = new JobManager({ onExit: () => {}, belowUi: false });
    const run = jobs.run({ ownerId: "task-8", command: "sleep 30", cwd: "/tmp", background: true });
    // In the same turn as the start, so no answer from the starter has arrived.
    jobs.killForOwner("task-8");
    await run;
    await vi.waitFor(() => expect(jobs.hasRunningJobs("task-8")).toBe(false), 10_000);
  });

  it("stops the programs of a starter that died and starts the next with a new one", async () => {
    const { helpers, logged, readyAgain, pid } = await starter();
    const sleeping = sleeper();
    const run = git(sleeping.script, { timeoutMs: 60_000 });
    const rejected = expect(run).rejects.toMatchObject({
      signal: "SIGKILL",
      stderr: `${STARTER_ENDED}\n`,
    });
    const child = await sleeping.pid();
    process.kill(Number(pid()), "SIGKILL");
    await gone(child);
    await rejected;
    expect(logged).toHaveLength(1);

    // The next start launches a new starter, and starts that one itself.
    expect((await git("echo $PPID")).trim()).toBe(String(process.pid));
    await readyAgain(2);
    expect(helpers).toHaveLength(2);
    expect((await git("echo $PPID")).trim()).toBe(pid());
  });

  it("never reports a success for a program whose starter died while its output was open", async () => {
    const { pid } = await starter();
    const ends: (number | null)[] = [];
    const jobs = new JobManager({ onExit: (end) => ends.push(end.exitCode), belowUi: false });
    const left = leftBehind();
    await jobs.run({ ownerId: "task-9", command: left.script, cwd: "/tmp", background: true });
    const child = await left.pid();
    // The app has heard the shell end once it no longer counts it as the task's.
    await vi.waitFor(() => expect([...processRoots.read().values()]).not.toContain("task-9"));
    process.kill(Number(pid()), "SIGKILL");
    await gone(child);
    await vi.waitFor(() => expect(ends).toEqual([null]), 10_000);
  });

  it("never runs a program whose starter died before the app had its number", async () => {
    const { unheard, pid } = await starter();
    unheard.add("started");
    const held = marker();
    const run = git(held.script, { timeoutMs: 60_000 });
    const rejected = expect(run).rejects.toMatchObject({ message: STARTER_ENDED });
    await settled();
    expect(held.ran()).toBe(false);
    process.kill(Number(pid()), "SIGKILL");
    await rejected;
    await settled();
    expect(held.ran()).toBe(false);
  });

  it("keeps starting programs itself when no starter can be launched", async () => {
    stops.push(
      startProcessesThrough(
        {
          spawn: () => {
            throw new Error("no utility process");
          },
        },
        () => {},
      ),
    );
    expect((await git("echo $PPID")).trim()).toBe(String(process.pid));
    expect(startProcess("/bin/true", [], { env }).pid).toBeGreaterThan(0);
  });
});
