import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PolicyHooks } from "@shared/managedPolicy";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { beforeCall, type CrewHooks } from "./hookStep";
import { organizationRuns } from "./organizationHooks";
import { WorkingCopyHooks, WorkingCopyRefused } from "./workingCopyHooks";

/**
 * Issue #15, phase 1, on Windows itself, where hooks run through cmd.exe
 * (docs/hooks.md, "Required hook answers"): with `requireHookAnswers` set to
 * `windows`, a covering organization hook's clean answer lets a call run and
 * its exit 2 stops it; a hook whose program cmd.exe cannot find answers
 * exit 1, which stops the call rather than letting it run; a hook written
 * for another system, such as a guard installed at a POSIX path, is not run
 * and covers nothing, so the call stops; and a working copy's change asks
 * the hook first as a `WorkingCopy` call. Each hook is a real batch file at
 * an absolute path, as an administrator installs one. Only Windows runs
 * cmd.exe.
 */

const REFUSAL = "The guard holds this today.";

describe.runIf(process.platform === "win32")("required hook answers on Windows", () => {
  // Made in a hook: vitest runs a skipped suite's body to collect it, and a
  // folder made there outlives the file's cleanup.
  let installed = "";
  let work = "";
  beforeAll(() => {
    installed = scratchDir("inf-required-windows-");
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

  const preToolUse = (command: string, matcher = "Bash"): PolicyHooks => ({
    PreToolUse: [{ matcher, hooks: [{ type: "command", command }] }],
  });

  function crew(policy: PolicyHooks): CrewHooks {
    return {
      runs: () => organizationRuns(policy),
      required: () => true,
      context: { copies: undefined, owner: "task-1", platform: "win32" },
      sessionId: () => "session-1",
    };
  }

  async function bash(policy: PolicyHooks) {
    const { stop } = await beforeCall(crew(policy), "claude", work, "Bash", {
      command: "git push",
    });
    return stop;
  }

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

  it("stops a call whose hook's program cmd.exe cannot find, which answers exit 1", async () => {
    const missing = join(installed, "missing", "guard.exe");

    expect(await bash(preToolUse(missing))).toMatchObject({ answer: "deny" });
  });

  it("does not run a hook written for another system, so the call it alone covers stops", async () => {
    const ran = join(installed, "ran.log");
    const here = batch(`echo ran>> "${ran}"`, "exit /b 0");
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
    const log = join(installed, "calls.log");
    const verdict = join(installed, "verdict");
    writeFileSync(log, "");
    writeFileSync(verdict, "deny");
    const guard = batch(
      `findstr "^" >> "${log}"`,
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
    const calls = readFileSync(log, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { tool_name: string; tool_input: unknown });
    expect(calls).toMatchObject([
      { tool_name: "WorkingCopy", tool_input: call },
      { tool_name: "WorkingCopy", tool_input: { ...call, operation: "seed" } },
    ]);
  });
});
