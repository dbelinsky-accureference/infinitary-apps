import { Worker } from "node:worker_threads";
import type { ProcessReading } from "./processResources";

/** The host configuration a row is worked out with. */
export type ProcHost = { pageSize: number; ticks?: number };

/**
 * The parser's code, as plain JavaScript the reading thread evaluates, like
 * `outboxWriter.ts`'s: it needs no built file of its own, and no build tool's
 * helper can reach into it.
 */
const PARSE = String.raw`
function linuxProcessName(stat) {
  const start = stat.indexOf("(");
  const end = stat.lastIndexOf(")");
  return start >= 0 && end > start ? stat.slice(start + 1, end) : undefined;
}
function linuxProcess(pid, stat, statm, pageSize, ticks, bootMs) {
  const end = stat.lastIndexOf(")");
  if (end < 0) return undefined;
  const fields = stat.slice(end + 1).trim().split(/\s+/);
  const state = fields[0] ?? "";
  const parent = Number(fields[1]);
  const group = Number(fields[2]);
  const born = fields[19];
  const pages = Number(statm.trim().split(/\s+/)[1]);
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    !Number.isSafeInteger(parent) ||
    parent < 0 ||
    !Number.isSafeInteger(group) ||
    group < 0 ||
    !born ||
    !/^\d+$/.test(born) ||
    !Number.isSafeInteger(pages) ||
    pages < 0
  )
    return undefined;
  const row = { pid, parent, group, started: "linux:" + born, residentBytes: pages * pageSize };
  // utime and stime, in the host's clock ticks rather than ps's whole-second TIME.
  const user = Number(fields[11]);
  const system = Number(fields[12]);
  if (
    ticks > 0 &&
    Number.isSafeInteger(user) &&
    user >= 0 &&
    Number.isSafeInteger(system) &&
    system >= 0
  ) {
    row.cpuMs = ((user + system) * 1000) / ticks;
    if (bootMs !== undefined) row.bornMs = bootMs + (Number(born) * 1000) / ticks;
  }
  if (state.includes("Z") || state.includes("X")) row.exited = true;
  if (state.includes("T") || state.includes("t")) row.stopped = true;
  return row;
}
`;

/**
 * One program's row from its /proc/PID/stat and /proc/PID/statm, with the
 * meanings `ps -axo pid,ppid,pgid,time,rss,lstart,stat` gives: resident pages
 * from statm, as ps reads them (stat's own count can read lower on a recent
 * kernel), at the host's page size; and its birth as the boot-relative tick (`linux:<tick>`),
 * placed on the wall clock through `bootMs`. Without the host's clock ticks
 * its processor time and wall-clock birth are unknown; a stat it cannot parse
 * leaves the program out.
 */
export function linuxProcess(
  pid: number,
  stat: string,
  statm: string,
  pageSize: number,
  ticks: number | undefined,
  bootMs: number | undefined,
): ProcessReading | undefined {
  // i18n-exempt: the parser's own source, which no person reads
  const parse = new Function(`${PARSE}\nreturn linuxProcess;`)();
  return parse(pid, stat, statm, pageSize, ticks, bootMs);
}

/**
 * Linux's process table, read and parsed in one synchronous pass over /proc on
 * a thread of its own (docs/helper.md, "Running tasks’ resource use"). A read
 * on the app's main thread would wait for a turn of that thread at every file,
 * which on a busy helper stretches a table of 800 programs to tens of seconds,
 * and parsing a few thousand programs there pauses it; here the pass takes as
 * long as the files do, whatever the main thread is doing.
 *
 * The thread reads each numbered folder's `stat`, its `statm` and its `cwd`
 * link, one file at a time so a large table cannot exhaust file descriptors,
 * and `/proc/uptime` once. Nothing else is read, never a program's arguments or
 * environment.
 */
const PROC_PASS = `${PARSE}
const { parentPort } = require("node:worker_threads");
const { readdirSync, readFileSync, readlinkSync } = require("node:fs");
const clock = () => Number(process.hrtime.bigint()) / 1e6;
parentPort.on("message", ({ id, pageSize, ticks }) => {
  const began = clock();
  const beganWall = Date.now();
  // Linux birth ticks count from boot; /proc/uptime, read as the pass begins, places boot on the wall clock.
  let bootMs;
  try {
    const uptime = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]);
    if (uptime >= 0) bootMs = beganWall - uptime * 1000;
  } catch {}
  let entries;
  try {
    entries = readdirSync("/proc");
  } catch (error) {
    parentPort.postMessage({ id, failed: String(error) });
    return;
  }
  const rows = [];
  const folders = new Map();
  const names = new Map();
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue;
    let stat;
    let statm;
    try {
      stat = readFileSync("/proc/" + entry + "/stat", "utf8");
      statm = readFileSync("/proc/" + entry + "/statm", "utf8");
    } catch {
      continue;
    }
    const row = linuxProcess(Number(entry), stat, statm, pageSize, ticks, bootMs);
    if (!row) continue;
    rows.push(row);
    try {
      folders.set(row.pid, readlinkSync("/proc/" + entry + "/cwd").replace(/ \\(deleted\\)$/, ""));
    } catch {}
    const name = linuxProcessName(stat);
    if (name) names.set(row.pid, name);
  }
  parentPort.postMessage({ id, rows, folders, names, began, ended: clock(), beganWall });
});
`;

/** One pass's parsed table, and when it began and ended. */
export type ProcTable = {
  rows: ProcessReading[];
  /** Each readable program's working folder. */
  folders: Map<number, string>;
  /** Each program's name as `stat` lists it, cut at 15 characters. */
  names: Map<number, string>;
  /** Monotonic, on `performance.now()`'s scale in this thread. */
  began: number;
  ended: number;
  beganWall: number;
};

type Answer = { id: number; failed?: string } & Partial<ProcTable>;

/**
 * `process.hrtime` is one monotonic clock for every thread of the process,
 * unlike each thread's own `performance.timeOrigin`; this maps its reading
 * onto this thread's `performance.now()`.
 */
function onThisClock(hrMs: number): number {
  return hrMs - (Number(process.hrtime.bigint()) / 1e6 - performance.now());
}

class ProcThread {
  readonly worker = new Worker(PROC_PASS, { eval: true });
  private readonly waiting = new Map<number, (answer: Answer | undefined) => void>();
  private lastId = 0;

  constructor(private readonly lost: (thread: ProcThread) => void) {
    this.worker.on("message", (answer: Answer) => {
      this.waiting.get(answer.id)?.(answer);
      this.waiting.delete(answer.id);
    });
    const end = () => {
      this.lost(this);
      for (const settle of this.waiting.values()) settle(undefined);
      this.waiting.clear();
    };
    this.worker.on("error", end);
    this.worker.on("exit", end);
    // An idle reader never keeps the process alive; a pass under way does, through its timer.
    // Last: adding a "message" listener refs the worker's port again.
    this.worker.unref();
  }

  read(host: ProcHost, timeoutMs: number): Promise<Answer | undefined> {
    const id = ++this.lastId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        // A pass that does not end in time, such as one held by a program stuck in
        // the kernel, keeps its thread: the next pass starts on a new one.
        this.lost(this);
        void this.worker.terminate();
        resolve(undefined);
      }, timeoutMs);
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      this.worker.postMessage({ id, ...host });
    });
  }
}

let thread: ProcThread | undefined;

const forget = (lost: ProcThread) => {
  if (thread === lost) thread = undefined;
};

/** The process table, or undefined when /proc could not be listed or the pass took longer than `timeoutMs`. */
export async function readProcTable(
  timeoutMs: number,
  host: ProcHost,
): Promise<ProcTable | undefined> {
  let reader: ProcThread;
  try {
    thread ??= new ProcThread(forget);
    reader = thread;
  } catch {
    return undefined;
  }
  const answer = await reader.read(host, timeoutMs);
  if (
    !answer?.rows ||
    !answer.folders ||
    !answer.names ||
    answer.began === undefined ||
    answer.ended === undefined ||
    answer.beganWall === undefined
  )
    return undefined;
  return {
    rows: answer.rows,
    folders: answer.folders,
    names: answer.names,
    began: onThisClock(answer.began),
    ended: onThisClock(answer.ended),
    beganWall: answer.beganWall,
  };
}
