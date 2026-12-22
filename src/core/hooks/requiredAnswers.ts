import type { HookRun } from "@shared/hooks";
import type { EffectivePolicy } from "@shared/managedPolicy";
import { commandSystem } from "./hookCommand";

/**
 * Whether the organization requires hook answers on a computer running
 * `platform` (docs/hooks.md, "Required hook answers"): `everywhere`, or
 * `windows` on Windows. Read from the policy of the computer that runs the
 * call, at each call.
 */
export function requiresHookAnswers(
  policy: Pick<EffectivePolicy, "requireHookAnswers">,
  platform: NodeJS.Platform,
): boolean {
  const choice = policy.requireHookAnswers;
  return choice === "everywhere" || (choice === "windows" && platform === "win32");
}

/**
 * How a computer running `platform` takes an organization's hook while
 * answers are required (docs/hooks.md, "A hook for another system"): `runs`,
 * `other` when every program it names is written for the other system, so
 * it is never run or counted here, or `mixed` when it names programs for
 * both, so it stops every call it covers.
 */
export function hookSystemHere(
  command: string,
  platform: NodeJS.Platform,
): "runs" | "other" | "mixed" {
  const system = commandSystem(command);
  if (system === "mixed") return "mixed";
  if (system === "either") return "runs";
  return (system === "windows") === (platform === "win32") ? "runs" : "other";
}

/**
 * The organization's hooks a computer runs while answers are required:
 * one for the other system left out, whatever its refusal here, since this
 * computer never runs it, and one for both refused. The person's hooks are
 * as they were.
 */
export function requiredRuns(runs: readonly HookRun[], platform: NodeJS.Platform): HookRun[] {
  return runs.flatMap((hook) => {
    if (!hook.organization) return [hook];
    const command = typeof hook.parts[0] === "string" ? hook.parts[0] : "";
    const here = hookSystemHere(command, platform);
    if (here === "other") return [];
    if (here === "runs" || hook.refuse !== undefined) return [hook];
    return [{ ...hook, refuse: MIXED_REFUSAL }];
  });
}

// i18n-exempt: served to the crewmate's model, never shown
const MIXED_REFUSAL =
  "the organization's policy writes it in a way Infinitary cannot run while hook answers are required: it runs programs written for more than one system";
