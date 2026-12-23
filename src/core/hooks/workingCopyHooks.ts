import { type HookRun, WORKING_COPY_TOOL } from "@shared/hooks";
import type { EffectivePolicy } from "@shared/managedPolicy";
import type { WorkOrderChannel } from "@shared/work";
import { beforeCall } from "./hookStep";
import { organizationRuns } from "./organizationHooks";
import { requiresHookAnswers } from "./requiredAnswers";

/**
 * The organization's hooks asked before the app itself changes a task's
 * working copy (docs/hooks.md, "Working-copy calls"): while hook answers are
 * required, each such change is a `WorkingCopy` call that a covering
 * organization hook for this system must answer clean first, as a
 * crewmate's call would be.
 */

export type WorkingCopyChannel = Extract<WorkOrderChannel, `inf:working-copy:${string}`>;

/**
 * Each working-copy order a computer that runs work answers, by whether it
 * changes the task's working copy, its refs or its project's clone. A
 * revision fetches the review's base, so it is a write.
 */
export const WORKING_COPY_ORDERS = {
  "inf:working-copy:status": "read",
  "inf:working-copy:check-files": "read",
  "inf:working-copy:read": "read",
  "inf:working-copy:bundle": "read",
  "inf:working-copy:prepare": "write",
  "inf:working-copy:source-ref": "write",
  "inf:working-copy:seed": "write",
  "inf:working-copy:install": "write",
  "inf:working-copy:artifact": "write",
  "inf:working-copy:keep": "write",
  "inf:working-copy:adopt-branch": "write",
  "inf:working-copy:retire": "write",
  "inf:working-copy:move-out": "write",
  "inf:working-copy:move-in": "write",
  "inf:working-copy:revision": "write",
} as const satisfies Record<WorkingCopyChannel, "read" | "write">;

export function isWorkingCopyChannel(channel: string): channel is WorkingCopyChannel {
  return Object.hasOwn(WORKING_COPY_ORDERS, channel);
}

/** What a `WorkingCopy` call names, null where the change does not know it yet. */
export type WorkingCopyCall = {
  /** The order's name, such as `prepare`, or the home's own change, such as `land`. */
  operation: string;
  task: string;
  /** The project's address with any sign-in taken out. */
  repository: string | null;
  branch: string | null;
};

/**
 * A change to a task's working copy the organization's hooks refused:
 * `message` is the whole refusal served to the first mate, and `words` the
 * hooks' own, which a note shown to a person fills into its own sentence.
 */
export class WorkingCopyRefused extends Error {
  constructor(
    message: string,
    readonly words: string,
  ) {
    super(message);
  }
}

/** A project's address as a hook reads it: any name or password an address carries taken out. */
export function repositoryId(origin: string | null | undefined): string | null {
  if (!origin) return null;
  try {
    const url = new URL(origin);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    // Git's short form, `git@host:owner/name`, carries no password.
    return origin;
  }
}

export type WorkingCopyHooksOptions = {
  /** This computer's own policy, read at each change. */
  policy: () => Pick<EffectivePolicy, "requireHookAnswers" | "hooks">;
  platform: NodeJS.Platform;
};

/**
 * Asks the organization's hooks of this computer's own policy before a
 * change to a task's working copy; the person's hooks are never asked.
 */
export class WorkingCopyHooks {
  constructor(private readonly options: WorkingCopyHooksOptions) {}

  /**
   * Resolves when the change may go on, and throws `WorkingCopyRefused`
   * with the hook's words when it may not. `change` names the call and a
   * folder the app keeps for the task, which the hook runs in and reads as
   * its project folder; it is read only while answers are required, so a
   * computer whose policy requires none reads no git and makes no folder.
   */
  async check(
    change: () => Promise<{ call: WorkingCopyCall; cwd: string }>,
    signal?: AbortSignal,
  ): Promise<void> {
    const policy = this.options.policy();
    if (!requiresHookAnswers(policy, this.options.platform)) return;
    const { call, cwd } = await change();
    const runs: readonly HookRun[] = organizationRuns(policy.hooks);
    const ran = await beforeCall(
      {
        runs: () => runs,
        required: () => true,
        context: { copies: undefined, owner: call.task, platform: this.options.platform },
        // A working copy's change comes before any conversation, so the task names it.
        sessionId: () => call.task,
      },
      "claude",
      cwd,
      WORKING_COPY_TOOL,
      call,
      signal ? { signal } : {},
    );
    if (!ran.stop) return;
    // One line, so every start and failure that keeps a message's first line keeps the hook's words.
    const words = ran.stop.words
      .split(/\s*\n\s*/)
      .filter(Boolean)
      .join(" ");
    // i18n-exempt: served to the first mate, which words it for the captain.
    const what = `The organization's hooks refused the ${call.operation} of this task's working copy.`;
    throw new WorkingCopyRefused(
      ran.stop.answer === "ask"
        ? // i18n-exempt: served to the first mate, which words it for the captain.
          `${what} ${words} No person can answer a hook's question about the app's own change to a working copy, so it does not go on.`
        : `${what} ${words}`,
      words,
    );
  }
}
