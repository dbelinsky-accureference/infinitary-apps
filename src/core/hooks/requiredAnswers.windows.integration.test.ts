import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PolicyHooks } from "@shared/managedPolicy";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { beforeCall, type CrewHooks } from "./hookStep";
import { organizationRuns } from "./organizationHooks";
import { WorkingCopyHooks, WorkingCopyRefused } from "./workingCopyHooks";

/**
 * Issue #15, phase 1, on Windows itself, where hooks run through cmd.exe
 * (docs/hooks.md, "Required hook answers" and "A hook for another system"):
 * with `requireHookAnswers` set to `windows`, a covering organization hook's
 * clean answer lets a call run and its exit 2 stops it; a program cmd.exe
 * cannot find answers exit 1, which stops the call while answers are
 * required and only notes it while they are not; a line that falls back to
 * another program after one cmd.exe cannot find runs it, and its answer
 * decides; a hook at a share's path, an interpreter given switches and a
 * script with forward slashes all run here; a line naming programs for
 * both systems stops every call it covers, even beside a clean hook for
 * this system; a hook written for another system is not run and covers
 * nothing; and a working copy's change asks
 * the hook first as a `WorkingCopy` call. Each hook is a real program at an
 * absolute path, as an administrator installs one. Only Windows runs
 * cmd.exe.
 */

const REFUSAL = "The guard holds this today.";

describe.runIf(process.platform === "win32")("required hook answers on Windows", () => {
  // Made in a hook: vitest runs a skipped suite's body to collect it, and a
  // folder made there outlives the file's cleanup.
  let installed = "";
  let work = "";
  beforeAll(() => {
    // Its long form: a share's path reads the folder by its real name.
    installed = realpathSync.native(scratchDir("inf-required-windows-"));
    work = join(installed, "work");
    mkdirSync(work, { recursive: true });
  });

  let named = 0;
  /** A batch file under `installed` with `lines` after `@echo off`. */
  function batch(...lines: string[]): string {
    named += 1;
    const path = join(installed, `hook-${named}.cmd`);
    writeFileSync(path, ["@echo off", ...lines, ""].join("\r\n"));
    return path;
  }

  /** A log under `installed`, and the lines written to it so far. */
  function log(name: string) {
    const path = join(installed, `${name}.log`);
    writeFileSync(path, "");
    return {
      path,
      lines: () => readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean),
    };
  }

  const preToolUse = (command: string, matcher = "Bash"): PolicyHooks => ({
    PreToolUse: [{ matcher, hooks: [{ type: "command", command }] }],
  });

  function crew(policy: PolicyHooks, required: boolean): CrewHooks {
    return {
      runs: () => organizationRuns(policy),
      required: () => required,
      context: { copies: undefined, owner: "task-1", platform: "win32" },
      sessionId: () => "session-1",
    };
  }

  /** What the hook step answers before a crewmate's `git push`. */
  const push = (policy: PolicyHooks, required = true) =>
    beforeCall(crew(policy, required), "claude", work, "Bash", { command: "git push" });

  const bash = async (policy: PolicyHooks) => (await push(policy)).stop;

  it("runs a call its hook allows in JSON and stops one its hook refuses with exit 2", async () => {
    const allows = batch(
      'echo {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}',
    );
    const refuses = batch(`echo ${REFUSAL} 1>&2`, "exit /b 2");

    expect(await bash(preToolUse(allows))).toBeUndefined();
    expect(await bash(preToolUse(refuses))).toMatchObject({
      answer: "deny",
      words: expect.stringContaining(REFUSAL),
    });
  });

  it("stops a call whose hook's program cmd.exe cannot find, by its exit 1, and only notes it while answers are not required", async () => {
    const missing = join(installed, "missing", "guard.exe");
    const hook = `Organization policy: ${missing}`;

    const off = await push(preToolUse(missing), false);
    expect(off.stop).toBeUndefined();
    expect(off.notes).toEqual([expect.stringMatching(/^Organization policy: .+: .+/)]);
    // cmd.exe's own words for the program it could not find.
    const said = off.notes[0]?.slice(`${hook}: `.length);

    expect((await push(preToolUse(missing))).stop).toEqual({
      answer: "deny",
      hook,
      words: `${hook}: it exited with code 1: ${said}`,
    });
  });

  it("runs the program a line falls back to after one cmd.exe cannot find, and its answer decides", async () => {
    const missing = join(installed, "missing", "guard.exe");
    const ran = log("fallback");
    const refuses = batch(`echo refuses>> "${ran.path}"`, `echo ${REFUSAL} 1>&2`, "exit /b 2");
    const allows = batch(`echo allows>> "${ran.path}"`, "exit /b 0");

    expect(await bash(preToolUse(`"${missing}" || "${refuses}"`))).toMatchObject({
      answer: "deny",
      words: expect.stringContaining(REFUSAL),
    });
    expect(await bash(preToolUse(`"${missing}" || "${allows}"`))).toBeUndefined();
    expect(ran.lines()).toEqual(["refuses", "allows"]);
  });

  it("runs a hook installed at a share's path", async () => {
    const ran = log("share");
    const local = batch(`echo ran>> "${ran.path}"`, "exit /b 0");
    // The same file through the drive's administrative share on this computer.
    const share = `\\\\localhost\\${local.slice(0, 1)}$${local.slice(2)}`;

    expect(await bash(preToolUse(`"${share}"`))).toBeUndefined();
    expect(ran.lines()).toEqual(["ran"]);
  });

  it("runs an interpreter given switches and a script with forward slashes, and reads its answer", async () => {
    const ran = log("interpreter");
    const script = join(installed, "guard.js");
    writeFileSync(
      script,
      [
        'const input = JSON.parse(require("node:fs").readFileSync(0, "utf8"));',
        `require("node:fs").appendFileSync(${JSON.stringify(ran.path)}, input.tool_name + "\\n");`,
        `console.log(JSON.stringify({ decision: "block", reason: ${JSON.stringify(REFUSAL)} }));`,
      ].join("\n"),
    );
    const shell = batch(`echo cmd>> "${ran.path}"`, "exit /b 0");
    const comspec =
      process.env.ComSpec ?? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");

    expect(
      await bash(preToolUse(`"${process.execPath}" --no-warnings ${script.replace(/\\/g, "/")}`)),
    ).toMatchObject({ answer: "deny", words: expect.stringContaining(REFUSAL) });
    expect(await bash(preToolUse(`"${comspec}" /d /c "${shell}"`))).toBeUndefined();
    expect(ran.lines()).toEqual(["Bash", "cmd"]);
  });

  it("stops every call a line naming programs for both systems covers, without running it, even beside a clean hook for this system", async () => {
    const ran = log("mixed");
    const script = join(installed, "mixed.js");
    writeFileSync(
      script,
      `require("node:fs").appendFileSync(${JSON.stringify(ran.path)}, "ran\\n");`,
    );
    const policy: PolicyHooks = {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            { type: "command", command: batch("exit /b 0") },
            {
              type: "command",
              command: `"${process.execPath}" "${script}" && /opt/company/hooks/guard`,
            },
          ],
        },
      ],
    };

    expect(await bash(policy)).toMatchObject({
      answer: "deny",
      words: expect.stringContaining("it runs programs written for more than one system"),
    });
    expect(ran.lines()).toEqual([]);
  });

  it("does not run a hook written for another system, so the call it alone covers stops", async () => {
    const here = batch("exit /b 0");
    const policy: PolicyHooks = {
      PreToolUse: [
        { matcher: "Bash", hooks: [{ type: "command", command: "/etc/company/hooks/guard" }] },
        { matcher: "Read", hooks: [{ type: "command", command: here }] },
      ],
    };

    expect(await bash(policy)).toMatchObject({
      answer: "deny",
      words: expect.stringContaining("no organization hook written for this computer covers Bash"),
    });
  });

  it("asks the hook before a working copy changes, and its refusal stops the change", async () => {
    const calls = log("calls");
    const verdict = join(installed, "verdict");
    writeFileSync(verdict, "deny");
    const guard = batch(
      `findstr "^" >> "${calls.path}"`,
      `set /p VERDICT=<"${verdict}"`,
      `if "%VERDICT%"=="deny" (echo ${REFUSAL} 1>&2 & exit /b 2)`,
      "exit /b 0",
    );
    const hooks = new WorkingCopyHooks({
      policy: () => ({ requireHookAnswers: "windows", hooks: preToolUse(guard, "WorkingCopy") }),
      platform: "win32",
    });
    const call = { operation: "prepare", task: "task-1", repository: null, branch: null };

    const refused = await hooks.check(async () => ({ call, cwd: work })).catch((caught) => caught);
    writeFileSync(verdict, "allow");
    await hooks.check(async () => ({ call: { ...call, operation: "seed" }, cwd: work }));

    expect(refused).toBeInstanceOf(WorkingCopyRefused);
    expect((refused as Error).message).toContain(REFUSAL);
    expect(
      calls.lines().map((line) => JSON.parse(line) as { tool_name: string; tool_input: unknown }),
    ).toMatchObject([
      { tool_name: "WorkingCopy", tool_input: call },
      { tool_name: "WorkingCopy", tool_input: { ...call, operation: "seed" } },
    ]);
  });
});
