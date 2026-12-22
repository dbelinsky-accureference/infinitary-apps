import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EffectivePolicy } from "@shared/managedPolicy";
import { WorkingCopyHooks } from "../../src/core/hooks/workingCopyHooks";
import type { CopyHooks } from "../../src/core/workspace/copyHooks";
import { scratchDir } from "./scratchDirs";

/** One call the hook read on its standard input. */
export type GuardCall = { tool_name: string; tool_input: Record<string, unknown>; cwd: string };

/**
 * An organization's `WorkingCopy` hook, installed as an administrator
 * installs one: a shell script at an absolute path, under a policy that
 * requires hook answers everywhere. It logs each call it reads and, while it
 * refuses, exits 2 with `refusal` on its error output. The words live in a
 * file the script prints, so they may hold any character and several lines.
 */
export function installedCopyGuard(refusal: string, { refusing = false } = {}) {
  const installed = scratchDir("infinitary-copy-guard-");
  const log = join(installed, "calls.log");
  const verdict = join(installed, "verdict");
  const words = join(installed, "refusal");
  const guard = join(installed, "guard.sh");
  writeFileSync(log, "");
  writeFileSync(words, `${refusal}\n`);
  const refuse = (on: boolean) => writeFileSync(verdict, on ? "deny" : "allow");
  refuse(refusing);
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      `input=$(cat); printf '%s\\n' "$input" >> '${log}'`,
      `if [ "$(cat '${verdict}')" = deny ]; then cat '${words}' >&2; exit 2; fi`,
      "exit 0",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
  let required: EffectivePolicy["requireHookAnswers"] = "everywhere";
  const hooks = new WorkingCopyHooks({
    policy: () => ({
      requireHookAnswers: required,
      hooks: {
        PreToolUse: [{ matcher: "WorkingCopy", hooks: [{ type: "command", command: guard }] }],
      },
    }),
    platform: process.platform,
  });
  const taskFolder = scratchDir("infinitary-copy-guard-task-");
  const copyHooks: CopyHooks = { hooks, taskFolder: () => taskFolder };
  return {
    hooks,
    copyHooks,
    refuse,
    require: (choice: EffectivePolicy["requireHookAnswers"]) => {
      required = choice;
    },
    /** Each call the hook read, in order. */
    calls: (): GuardCall[] =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as GuardCall),
  };
}
