import { type ChildProcess, spawn } from "node:child_process";
import type { StarterAnswer, StarterRequest, StreamName } from "./protocol";

/**
 * The starter process's entry (docs/architecture.md §17, "Starting programs
 * on Linux"): a small process that starts the app's programs, so the copy of
 * the starting process that Linux makes at each start is of this one, never
 * of the app's main process.
 *
 * It runs under Electron's `utilityProcess` in the app and under a plain
 * `fork` in tests. It imports nothing but Node itself and the protocol's
 * types, so a test forks it as it stands.
 */

/** The most output of one program on its way to the app before this process stops reading it. */
const UNTAKEN_MAX = 1024 * 1024;

type Port = {
  send: (answer: StarterAnswer) => void;
  listen: (listener: (request: StarterRequest) => void) => void;
};

function parentPort(): Port {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    return {
      send: (answer) => electronPort.postMessage(answer),
      listen: (listener) =>
        electronPort.on("message", (event) => listener(event.data as StarterRequest)),
    };
  }
  const send = process.send?.bind(process);
  if (!send) throw new Error("the starter process has no parent to answer");
  process.on("disconnect", () => process.exit(0));
  return {
    send: (answer) => {
      // A parent that is gone hears nothing; `disconnect` ends this process.
      if (process.connected) send(answer, undefined, undefined, () => {});
    },
    listen: (listener) => process.on("message", (message) => listener(message as StarterRequest)),
  };
}

const port = parentPort();
const running = new Map<number, { child: ChildProcess; detached: boolean; untaken: number }>();

function start(request: Extract<StarterRequest, { type: "start" }>): void {
  const { id, detached } = request;
  let child: ChildProcess;
  try {
    child = spawn(request.file, request.args, {
      cwd: request.cwd,
      env: request.env,
      detached,
      windowsHide: true,
      stdio: [request.stdin, "pipe", "pipe"],
    });
  } catch (caught) {
    const { message, code } = caught as NodeJS.ErrnoException;
    port.send({ type: "error", id, error: { message, code } });
    port.send({ type: "close", id, code: null, signal: null });
    return;
  }
  const entry = { child, detached, untaken: 0 };
  running.set(id, entry);
  if (child.pid !== undefined) port.send({ type: "started", id, pid: child.pid });
  // A program that ended before it read all of its input breaks the pipe; its exit says why.
  child.stdin?.on("error", () => {});
  for (const stream of ["stdout", "stderr"] as const satisfies readonly StreamName[]) {
    child[stream]?.on("data", (chunk: Buffer) => {
      entry.untaken += chunk.length;
      port.send({ type: "output", id, stream, chunk });
      if (entry.untaken > UNTAKEN_MAX) {
        child.stdout?.pause();
        child.stderr?.pause();
      }
    });
  }
  child.on("error", (error: NodeJS.ErrnoException) => {
    const { message, code, errno, syscall, path } = error;
    port.send({ type: "error", id, error: { message, code, errno, syscall, path } });
  });
  child.on("exit", (code, signal) => port.send({ type: "exit", id, code, signal }));
  child.on("close", (code, signal) => {
    running.delete(id);
    port.send({ type: "close", id, code, signal });
  });
}

function kill(id: number, signal: NodeJS.Signals): void {
  const entry = running.get(id);
  if (!entry || entry.child.exitCode !== null || entry.child.signalCode !== null) return;
  // The app signals a group itself once it knows the program's number; a stop
  // that reaches here first must end the whole group too.
  try {
    if (entry.detached && entry.child.pid !== undefined) process.kill(-entry.child.pid, signal);
    else entry.child.kill(signal);
  } catch {
    entry.child.kill(signal);
  }
}

// A Ctrl-C in the terminal that started the app reaches the app, which ends
// this process when it quits; ending on it here would stop programs that lead
// a group of their own so the Ctrl-C would not reach them.
process.on("SIGINT", () => {});
process.on("SIGHUP", () => {});

port.listen((request) => {
  switch (request.type) {
    case "start":
      start(request);
      return;
    case "input":
      running.get(request.id)?.child.stdin?.end(request.data);
      return;
    case "kill":
      kill(request.id, request.signal);
      return;
    case "taken": {
      const entry = running.get(request.id);
      if (!entry) return;
      entry.untaken -= request.bytes;
      if (entry.untaken <= UNTAKEN_MAX) {
        entry.child.stdout?.resume();
        entry.child.stderr?.resume();
      }
      return;
    }
    case "drop":
      running.get(request.id)?.child[request.stream]?.destroy();
  }
});
port.send({ type: "ready" });
