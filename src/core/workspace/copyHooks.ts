import { existsSync } from "node:fs";
import { repositoryId, type WorkingCopyHooks } from "../hooks/workingCopyHooks";
import { git } from "./git";

/**
 * The organization's hooks of this computer's own policy, asked before the
 * app changes a task's working copy, branch or clone here, and the folder the
 * app keeps for a task with no working copy yet. A computer that runs work
 * asks them where each order arrives instead (`../helper/workingCopyOrders.ts`).
 */
export type CopyHooks = {
  hooks: Pick<WorkingCopyHooks, "check">;
  taskFolder: (taskId: string) => string;
};

/** One change the app makes to a task's working copy, its branch or its project's clone here. */
export type CopyChange = {
  /** The change as a hook reads it, such as `prepare` or `land`. */
  operation: string;
  taskId: string;
  repoDir?: string | null;
  branch?: string | null;
  /** Where the hook runs, while it still exists. */
  cwd?: string | null;
};

/** The working copy, branch and clone a task record names. */
export type CopyRecord = {
  id: string;
  repoDir?: string | null;
  branch?: string | null;
  worktreeDir?: string | null;
};

/** The change `operation` makes to the working copy, branch and clone a task record names. */
export const recordChange = (operation: string, record: CopyRecord): CopyChange => ({
  operation,
  taskId: record.id,
  repoDir: record.repoDir,
  branch: record.branch,
  cwd: record.worktreeDir,
});

/**
 * Asks the organization's hooks before the first effect of one change
 * (docs/hooks.md, "Working-copy calls"). Resolves at once with no hooks to
 * ask or while this computer's policy requires no hook answers; otherwise
 * throws `WorkingCopyRefused` in the hooks' words, before anything changed.
 */
export async function askCopyHooks(
  copyHooks: CopyHooks | undefined,
  change: CopyChange,
): Promise<void> {
  if (!copyHooks) return;
  await copyHooks.hooks.check(async () => {
    const origin =
      change.repoDir && existsSync(change.repoDir)
        ? await git(change.repoDir, ["config", "--get", "remote.origin.url"]).catch(() => "")
        : "";
    return {
      call: {
        operation: change.operation,
        task: change.taskId,
        repository: repositoryId(origin),
        branch: change.branch || null,
      },
      cwd: change.cwd && existsSync(change.cwd) ? change.cwd : copyHooks.taskFolder(change.taskId),
    };
  });
}
