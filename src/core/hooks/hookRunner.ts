import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { HookRun } from "@shared/hooks";
import { hostEnv } from "../hostEnv";
import { processRoots } from "../placed/processRoots";
import { hostPlatform } from "../platform";
import { endWindowsTree } from "../tasks/windowsTree";
import { keptCopyPath, runLine } from "./hookCommand";
import type { HookEnd } from "./hookWire";

/**
 * Runs one approved hook (docs/hooks.md, "Where it runs"): its kept
 * copies' command line through the system shell, in the crewmate's working
 * copy, with Claude Code's input on standard input and
 * `CLAUDE_PROJECT_DIR` naming the working copy. It runs under its task's
 * process root, so stopping the task ends it, and past its time limit it is
 * killed and counts as not finished.
 */

/** The most a hook may print that is read, per stream. */
const OUTPUT_MAX = 64 * 1024;

export type HookRunContext = {
  /** The folder of kept copies on this computer, or undefined when none is kept here. */
  copies: string | undefined;
  cwd: string;
  /** The task the crewmate works on, which owns the hook's process. */
  owner: string;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
};

/**
 * One stream's first `OUTPUT_MAX` bytes, kept whole so a character split
 * across chunks decodes as one, and whether it printed more.
 */
function kept() {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  return {
    add: (chunk: Buffer) => {
      if (size >= OUTPUT_MAX) {
        over ||= chunk.length > 0;
        return;
      }
      const part = chunk.subarray(0, OUTPUT_MAX - size);
      over ||= part.length < chunk.length;
      chunks.push(part);
      size += part.length;
    },
    bytes: () => Buffer.concat(chunks),
    text: () => new TextDecoder("utf-8").decode(Buffer.concat(chunks)),
    cut: () => over,
  };
}

function utf8(bytes: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export async function runHook(
  hook: HookRun,
  input: Record<string, unknown>,
  context: HookRunContext,
): Promise<HookEnd> {
  if (hook.refuse !== undefined) return { ran: false, why: "start", detail: hook.refuse };
  const root = context.copies;
  const missing: string[] = [];
  const line = runLine(
    hook.parts,
    (index) => {
      const file = hook.files[index];
      if (!file || !root) {
        missing.push(file?.name ?? String(index));
        return undefined;
      }
      const path = keptCopyPath(root, file);
      if (!existsSync(path)) {
        missing.push(file.name);
        return undefined;
      }
      return path;
    },
    context.platform,
  );
  if (line === undefined) return { ran: false, why: "copy", detail: missing.join(", ") };
  return new Promise<HookEnd>((done) => {
    const stdout = kept();
    const stderr = kept();
    let settled = false;
    const finish = (end: HookEnd) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", onAbort);
      done(end);
    };
    const windows = (context.platform ?? hostPlatform()) === "win32";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(line, {
        shell: true,
        cwd: context.cwd,
        env: hostEnv({ CLAUDE_PROJECT_DIR: context.cwd }),
        stdio: ["pipe", "pipe", "pipe"],
        // Its own process group, so a hook ended early ends with every program it started.
        detached: !windows,
        windowsHide: true,
      });
    } catch (caught) {
      finish({
        ran: false,
        why: "start",
        detail: caught instanceof Error ? caught.message : String(caught),
      });
      return;
    }
    const release = child.pid !== undefined ? processRoots.add(child.pid, context.owner) : () => {};
    const end = () => {
      try {
        if (child.pid !== undefined && !windows) process.kill(-child.pid, "SIGKILL");
        else if (child.pid !== undefined) endWindowsTree(child.pid, () => child.kill("SIGKILL"));
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      end();
      // i18n-exempt: served to the crewmate model as why its call stopped.
      finish({ ran: false, why: "timeout", detail: `${hook.timeout} seconds` });
    }, hook.timeout * 1000);
    const onAbort = () => {
      end();
      // i18n-exempt: served to the crewmate model as why its call stopped.
      finish({ ran: false, why: "start", detail: "the call was cancelled" });
    };
    context.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", stdout.add);
    child.stderr?.on("data", stderr.add);
    child.on("error", (error) => {
      release();
      finish({ ran: false, why: "start", detail: error.message });
    });
    child.on("close", (code, signal) => {
      release();
      if (code === null)
        // i18n-exempt: served to the crewmate model as why its call stopped.
        finish({ ran: false, why: "start", detail: `it ended on ${signal ?? "a signal"}` });
      // The system shell answers 126 or 127 when the program cannot start or is not found.
      else if (code === 126 || code === 127)
        // i18n-exempt: served to the crewmate model as why its call stopped.
        finish({ ran: false, why: "start", detail: stderr.text().trim() || `exit ${code}` });
      else {
        const out = stdout.text();
        finish({
          ran: true,
          code,
          stdout: out,
          stderr: stderr.text(),
          ...(stdout.cut() ? { cut: true as const } : {}),
          ...(!stdout.cut() && !utf8(stdout.bytes()) ? { garbled: true as const } : {}),
        });
      }
    });
    // A hook that never reads its input closes the pipe early; that is no failure of the hook.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(input));
  });
}
