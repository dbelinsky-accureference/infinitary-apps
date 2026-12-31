import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import type { HostChildProcess, HostChildSpawner } from "../host";
import type { StarterAnswer, StarterRequest, StartRequest, StreamName } from "./protocol";

/**
 * Where the app starts a program whose start must not hold its main thread
 * (docs/architecture.md §17, "Starting programs on Linux"). With a starter in
 * use (`startProcessesThrough`) the program is started by the starter process;
 * with none, or before one says it is ready, by this process itself.
 */

/** A start with no `shell`, `timeout` or `signal` of Node's: each caller ends its own program. */
export type StartOptions = {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  detached?: boolean;
  windowsHide?: boolean;
  stdio?: ["pipe" | "ignore", "pipe", "pipe"];
};

export type ProgramOutput = {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  destroy(): unknown;
};

export type ProgramInput = {
  on(event: "error", listener: (error: Error) => void): unknown;
  end(data?: string): unknown;
};

/**
 * The part of a `ChildProcess` the callers use. One difference: `pid` may be
 * undefined until `spawn` is heard (`whenStarted`), and a `kill` asked before
 * then ends the program, with its group when `detached`.
 */
export type StartedProcess = {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdin: ProgramInput | null;
  readonly stdout: ProgramOutput | null;
  readonly stderr: ProgramOutput | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(
    event: "exit" | "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  once(event: "spawn", listener: () => void): unknown;
  once(
    event: "exit" | "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
};

/** How many starter processes one run of the app may use before it starts its programs itself. */
export const STARTER_LAUNCHES = 4;

/** How long a program whose starter died has to end on SIGTERM before SIGKILL. */
export const ORPHAN_GRACE_MS = 2_000;

// i18n-exempt: served with a program's error output, to the model or the log.
export const STARTER_ENDED = "The process that started this program ended, so it was stopped.";

/**
 * Names one start in its program's environment, which whatever it starts
 * inherits: it finds a program whose starter died before telling its number.
 */
const START_MARK = "INFINITARY_START";

/** The processes whose environment holds `entry`. */
function holding(entry: string): number[] {
  return readdirSync("/proc")
    .map(Number)
    .filter((pid) => {
      if (!Number.isInteger(pid)) return false;
      try {
        return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(entry);
      } catch {
        // Ended, or another user's.
        return false;
      }
    });
}

/** The process group of `pid`, or undefined once it has ended. */
function groupOf(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // After the name, which may itself hold spaces: state, parent, group.
    const group = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
    // Negated, 1 and 0 would name far more than one group.
    return group > 1 ? group : undefined;
  } catch {
    return undefined;
  }
}

function signalIfRunning(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

class Output extends EventEmitter {
  private dropped = false;
  constructor(private readonly drop: () => void) {
    super();
  }
  take(chunk: Uint8Array): void {
    if (!this.dropped)
      this.emit("data", Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }
  destroy(): void {
    if (this.dropped) return;
    this.dropped = true;
    this.drop();
  }
}

class Started extends EventEmitter implements StartedProcess {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin: ProgramInput | null;
  readonly stdout: Output;
  readonly stderr: Output;
  private orphaned = false;
  private closed = false;

  constructor(
    private readonly id: number,
    private readonly detached: boolean,
    piped: boolean,
    private readonly mark: string,
    private readonly send: (request: StarterRequest) => void,
  ) {
    super();
    const output = (stream: StreamName) =>
      new Output(() => this.send({ type: "drop", id, stream }));
    this.stdout = output("stdout");
    this.stderr = output("stderr");
    this.stdin = piped
      ? { on: () => undefined, end: (data) => this.send({ type: "input", id, data }) }
      : null;
  }

  private get ended(): boolean {
    return this.exitCode !== null || this.signalCode !== null;
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.ended || this.closed) return false;
    if (!this.orphaned) this.send({ type: "kill", id: this.id, signal });
    else this.signalOrphan(signal);
    return true;
  }

  hear(answer: Exclude<StarterAnswer, { type: "ready" }>): void {
    switch (answer.type) {
      case "started":
        this.pid = answer.pid;
        this.emit("spawn");
        return;
      case "output":
        this[answer.stream].take(answer.chunk);
        this.send({ type: "taken", id: this.id, bytes: answer.chunk.byteLength });
        return;
      case "error":
        this.emit("error", Object.assign(new Error(answer.error.message), answer.error));
        return;
      case "exit":
        this.exitCode = answer.code;
        this.signalCode = answer.signal;
        this.emit("exit", answer.code, answer.signal);
        return;
      case "close":
        this.close(answer.code, answer.signal);
    }
  }

  /**
   * The starter died before this program closed. Nothing can read it or report
   * its end, so it is stopped with what is left of its group and reported as
   * interrupted, even when the program itself had already ended: its output may
   * be cut short. A caller is never told it closed before it was signalled for
   * good, or told twice that it exited.
   */
  orphan(): void {
    this.orphaned = true;
    this.stderr.take(Buffer.from(`${STARTER_ENDED}\n`));
    if (this.pid === undefined) {
      // It may be running with no number heard. It is not started again.
      for (const pid of holding(`${START_MARK}=${this.mark}`)) {
        // A start with a group of its own is ended by group, which also ends
        // what has no mark or began after the search.
        const group = this.detached ? groupOf(pid) : undefined;
        signalIfRunning(group === undefined ? pid : -group, "SIGKILL");
      }
      this.emit("error", new Error(STARTER_ENDED));
      this.close(null, null);
      return;
    }
    // Once a program without a group of its own has ended, its number is not its own.
    if (this.ended && !this.detached) {
      this.close(null, "SIGKILL");
      return;
    }
    this.signalOrphan("SIGTERM");
    setTimeout(() => {
      this.signalOrphan("SIGKILL");
      if (!this.ended) {
        this.signalCode = "SIGKILL";
        this.emit("exit", null, this.signalCode);
      }
      this.close(null, "SIGKILL");
    }, ORPHAN_GRACE_MS);
  }

  private signalOrphan(signal: NodeJS.Signals): void {
    if (this.pid !== undefined) signalIfRunning(this.detached ? -this.pid : this.pid, signal);
  }

  private close(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close", code, signal);
  }
}

/**
 * One starter process and the programs it runs. A starter that dies is
 * replaced at the next start, up to `STARTER_LAUNCHES` in all.
 */
export class ProcessStarter {
  private helper: HostChildProcess | undefined;
  private ready = false;
  private closed = false;
  private launches = 0;
  private nextId = 0;
  private readonly programs = new Map<number, Started>();

  constructor(
    private readonly spawner: HostChildSpawner,
    private readonly log: (line: string) => void = (line) => console.warn(line),
  ) {
    this.launch();
  }

  /** The program started by the starter, or undefined when it cannot take one now. */
  start(request: StartRequest): StartedProcess | undefined {
    if (!this.helper) this.launch();
    if (!this.ready) return undefined;
    this.nextId += 1;
    const id = this.nextId;
    const mark = randomUUID();
    const program = new Started(id, request.detached, request.stdin === "pipe", mark, (message) =>
      this.helper?.postMessage(message),
    );
    this.programs.set(id, program);
    program.once("close", () => this.programs.delete(id));
    this.helper?.postMessage({
      type: "start",
      id,
      ...request,
      env: { ...request.env, [START_MARK]: mark },
    } satisfies StarterRequest);
    return program;
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    this.helper?.kill();
  }

  private launch(): void {
    if (this.closed || this.launches >= STARTER_LAUNCHES) return;
    this.launches += 1;
    let helper: HostChildProcess;
    try {
      helper = this.spawner.spawn();
    } catch (error) {
      this.log(`[starter] could not start: ${String(error)}`);
      return;
    }
    this.helper = helper;
    helper.onMessage((message) => {
      const answer = message as StarterAnswer;
      if (answer.type === "ready") this.ready = true;
      else this.programs.get(answer.id)?.hear(answer);
    });
    helper.onExit((code) => {
      if (this.helper !== helper) return;
      this.helper = undefined;
      this.ready = false;
      if (!this.closed)
        this.log(`[starter] ended with ${code}, with ${this.programs.size} programs running`);
      const orphans = [...this.programs.values()];
      this.programs.clear();
      for (const program of orphans) program.orphan();
    });
  }
}

let starter: ProcessStarter | undefined;

/** Starts a starter process and sends this process's starts to it; answers how to stop. */
export function startProcessesThrough(
  spawner: HostChildSpawner,
  log?: (line: string) => void,
): () => void {
  const used = new ProcessStarter(spawner, log);
  starter = used;
  return () => {
    if (starter === used) starter = undefined;
    used.close();
  };
}

export function startProcess(
  file: string,
  args: readonly string[],
  options: StartOptions,
): StartedProcess {
  const started = starter?.start({
    file,
    args,
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    detached: options.detached ?? false,
    stdin: options.stdio?.[0] ?? "pipe",
  });
  // Node's `ChildProcess` emits everything `StartedProcess` names; its own
  // overloads are only wider.
  return started ?? (spawn(file, args, options) as unknown as StartedProcess);
}

/** Runs `run` with the program's number as soon as it is known; never for one that did not start. */
export function whenStarted(child: StartedProcess, run: (pid: number) => void): void {
  if (child.pid !== undefined) run(child.pid);
  else
    child.once("spawn", () => {
      if (child.pid !== undefined) run(child.pid);
    });
}

/** Resolves once the program's number is known, or it has ended without one. */
export function pidKnown(child: StartedProcess): Promise<void> {
  if (child.pid !== undefined || child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  return new Promise((resolve) => {
    child.once("spawn", () => resolve());
    child.once("close", () => resolve());
  });
}
