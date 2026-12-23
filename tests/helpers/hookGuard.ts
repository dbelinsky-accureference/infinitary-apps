import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type EffectivePolicy, NO_POLICY } from "@shared/managedPolicy";
import { WorkingCopyHooks } from "../../src/core/hooks/workingCopyHooks";
import type { CopyHooks } from "../../src/core/workspace/copyHooks";
import { scratchDir } from "./scratchDirs";

/** One call the hook read on its standard input. */
export type GuardCall = { tool_name: string; tool_input: Record<string, unknown>; cwd: string };

/**
 * An organization's hook program, installed as an administrator installs
 * one: a shell script at an absolute path (`command`). It logs each call it
 * reads and, while it refuses, exits `exit` with `refusal` on its error
 * output: every call, or with `operation` only a `WorkingCopy` call naming
 * it. The words live in a file the script prints, so they may hold any
 * character and several lines.
 */
export function installedGuard(refusal: string, { refusing = false, exit = 2 } = {}) {
  const installed = scratchDir("infinitary-guard-");
  const log = join(installed, "calls.log");
  const verdict = join(installed, "verdict");
  const words = join(installed, "refusal");
  const command = join(installed, "guard.sh");
  writeFileSync(log, "");
  writeFileSync(words, `${refusal}\n`);
  const refuse = (on: boolean, operation?: string) =>
    writeFileSync(verdict, on ? `deny${operation ? ` "operation":"${operation}"` : ""}` : "allow");
  refuse(refusing);
  writeFileSync(
    command,
    [
      "#!/bin/sh",
      `input=$(cat); printf '%s\\n' "$input" >> '${log}'`,
      `verdict=$(cat '${verdict}')`,
      `case "$verdict" in deny) refused=1 ;; "deny "*) case "$input" in *"\${verdict#deny }"*) refused=1 ;; esac ;; esac`,
      `if [ -n "$refused" ]; then cat '${words}' >&2; exit ${exit}; fi`,
      "exit 0",
    ].join("\n"),
  );
  chmodSync(command, 0o755);
  return {
    command,
    refuse,
    /** Each call the hook read, in order. */
    calls: (): GuardCall[] =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as GuardCall),
  };
}

/**
 * `installedGuard` as the organization's `WorkingCopy` hook, under a policy
 * that requires hook answers everywhere, refusing with exit 2. `policy` is
 * that policy whole, as a computer reads its own.
 */
export function installedCopyGuard(refusal: string, { refusing = false } = {}) {
  const guard = installedGuard(refusal, { refusing });
  let required: EffectivePolicy["requireHookAnswers"] = "everywhere";
  const policy = (): EffectivePolicy => ({
    ...NO_POLICY,
    requireHookAnswers: required,
    hooks: {
      PreToolUse: [
        { matcher: "WorkingCopy", hooks: [{ type: "command", command: guard.command }] },
      ],
    },
  });
  const hooks = new WorkingCopyHooks({ policy, platform: process.platform });
  const taskFolder = scratchDir("infinitary-copy-guard-task-");
  const copyHooks: CopyHooks = { hooks, taskFolder: () => taskFolder };
  return {
    hooks,
    copyHooks,
    policy,
    /** The hook's command, which names it in a refusal's words. */
    command: guard.command,
    refuse: guard.refuse,
    require: (choice: EffectivePolicy["requireHookAnswers"]) => {
      required = choice;
    },
    calls: guard.calls,
  };
}
