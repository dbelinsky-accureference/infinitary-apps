import type { EffectivePolicy } from "@shared/managedPolicy";
import { commandSystem, organizationCommandProblem } from "./hookCommand";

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
 * Whether a computer running `platform` refuses an organization's hook only
 * because it reads the other system's absolute paths as relative, as a Mac
 * or Linux reads `C:/Tools/guard.exe`, while that system reads the line whole.
 */
export function misreadHere(command: string, platform: NodeJS.Platform): boolean {
  const other = platform === "win32" ? "linux" : "win32";
  return (
    organizationCommandProblem(command, platform) !== undefined &&
    organizationCommandProblem(command, other) === undefined
  );
}
