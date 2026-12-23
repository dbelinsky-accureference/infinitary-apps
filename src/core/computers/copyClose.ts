import { englishOf, said } from "@shared/i18n/said";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { type KeptWork, keptWorkWords } from "../workspace/workspaceService";
import type { CopyRetirement } from "./copies";

/** What a closed task's copy retirement keeps in step on the task record. */
export type CopyCloseRecord = Pick<TaskService, "get" | "note"> & {
  placement: Pick<TaskService["placement"], "markWorkspaceRemoved" | "releasePlacement">;
};

/**
 * The record names a working copy of its task's: here by its folder, or on
 * the computer that runs it, where its folder is that computer's own.
 */
export function recordsCopy(record: Pick<TaskRecord, "worktreeDir" | "deviceId">): boolean {
  return Boolean(record.worktreeDir || record.deviceId);
}

export type ClosedCopy =
  | { outcome: "removed" }
  /** It stays as it was, and `reason` says why; the record still names it. */
  | { outcome: "kept"; reason: string }
  /** The record no longer names a copy: another close removed it meanwhile. */
  | { outcome: "none" };

/**
 * A closed task's working copy goes by the one rule (`retireCopy`, through
 * `retire`) wherever it is, and the task record follows the same way on
 * every computer: removed, with a quiet note naming what was saved first;
 * kept, with a feed line unless `noteKept` is false. `discard`, the
 * person's own discard, removes a copy the rule kept. `there` names the
 * computer that runs work holding it, which the note names and whose
 * placement ends with its copy.
 */
export async function retireClosedCopy(
  tasks: CopyCloseRecord,
  taskId: string,
  retire: () => Promise<CopyRetirement>,
  options: {
    discard?: () => Promise<void>;
    noteKept?: boolean;
    there?: { deviceId: string; name: string };
  } = {},
): Promise<ClosedCopy> {
  const retired = await retire();
  if (retired.outcome !== "removed") {
    const reason =
      retired.outcome === "kept"
        ? retired.reason
        : // i18n-exempt: a reason kept in the note's data and the log, never drawn
          "its work has nowhere at the home to be kept";
    if (options.discard) {
      await options.discard();
      releaseThere(tasks, taskId, options.there);
      tasks.placement.markWorkspaceRemoved(taskId);
      return { outcome: "removed" };
    }
    // Git was awaited: a concurrent close may have removed it meanwhile.
    if (tasks.get(taskId)?.workspaceState !== "present") return { outcome: "none" };
    if (options.noteKept !== false)
      tasks.note(
        taskId,
        "working copy kept - its work could not be saved first; discard to remove it",
        {
          news: true,
          feed: true,
          data: { kept: true, reason },
        },
      );
    return { outcome: "kept", reason };
  }
  releaseThere(tasks, taskId, options.there);
  const record = tasks.get(taskId);
  if (record?.workspaceState === "present") tasks.placement.markWorkspaceRemoved(taskId);
  if (retired.kept) noteSaved(tasks, taskId, retired.kept, options.there);
  return { outcome: "removed" };
}

/** A refusal by the organization's hooks, as `WorkingCopyRefused` carries it. */
type HooksRefusal = { message: string; words: string };

/**
 * A copy the organization's hooks refused to retire stays with its work and
 * its branch, and the feed and the task's Activity say so with the hooks'
 * words (docs/hooks.md, "Working-copy calls").
 */
export function noteKeptByHooks(
  tasks: Pick<TaskService, "note">,
  taskId: string,
  refused: HooksRefusal,
): void {
  const fact = said("taskCopyKeptHooksRefused", { words: refused.words });
  tasks.note(taskId, englishOf(fact), {
    news: true,
    feed: true,
    data: { said: fact, feedLine: true, kept: true, reason: refused.message },
  });
}

/**
 * A task's work the organization's hooks refused to bring to this computer
 * stays where it is, and the feed and the task's Activity say so with the
 * hooks' words (docs/hooks.md, "Working-copy calls").
 */
export function noteNotBroughtByHooks(
  tasks: Pick<TaskService, "note">,
  taskId: string,
  refused: HooksRefusal,
): void {
  const fact = said("taskWorkHomeHooksRefused", { words: refused.words });
  tasks.note(taskId, englishOf(fact), {
    news: true,
    feed: true,
    data: { said: fact, feedLine: true, reason: refused.message },
  });
}

/** A copy there that goes ends the task's placement on that computer with it. */
function releaseThere(
  tasks: CopyCloseRecord,
  taskId: string,
  there: { deviceId: string; name: string } | undefined,
): void {
  const placement = tasks.get(taskId)?.placement;
  if (there && placement)
    tasks.placement.releasePlacement(taskId, placement.snapshot.orderId, "ended");
}

function noteSaved(
  tasks: CopyCloseRecord,
  taskId: string,
  kept: KeptWork,
  there: { deviceId: string; name: string } | undefined,
): void {
  tasks.note(
    taskId,
    there
      ? `working copy on ${there.name} removed - ${keptWorkWords(kept)} saved here first`
      : `working copy removed - ${keptWorkWords(kept)} saved first`,
    { news: false, data: { saved: kept, ...(there ? { device: there.deviceId } : {}) } },
  );
}
