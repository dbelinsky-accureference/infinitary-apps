import { renderKeptAppToolMentions } from "../axi/appToolWords";
import type { InboxRow } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";

type BriefTasks = Pick<TaskService, "timeline" | "servedBrief">;

function lastReceipt(tasks: BriefTasks, taskId: string) {
  return tasks
    .timeline(taskId)
    .filter((event) => event.kind === "briefed")
    .at(-1);
}

/** The lane row that carried the task's brief to its first turn. */
export function briefRow(tasks: BriefTasks, taskId: string): number | undefined {
  const data = lastReceipt(tasks, taskId)?.data as { row?: number } | null | undefined;
  return data?.row;
}

/** The review section a served brief opens with, in the words of the conversation it was served in. */
export function reviewSectionOf(review: TaskRecord, served: string | undefined) {
  return (["tools", "commands"] as const)
    .map((words) => renderKeptAppToolMentions(review.prompt, words))
    .find((section) => served?.startsWith(section));
}

/**
 * `rows` with the task's brief as a crew role's conversation reads it. The
 * record and the lane keep the built-in text, so a conversation opened after
 * the role is turned off reads that again. A `review`'s brief leaves out its
 * review section, which quotes the captain and the builder: the turn's
 * assignment carries it, written under the role (`refreshReview`).
 */
export function rowsInRoleWords<Row extends Pick<InboxRow, "id" | "text" | "facts">>(
  tasks: BriefTasks,
  taskId: string,
  rows: readonly Row[],
  review?: TaskRecord,
): Row[] {
  const receipt = lastReceipt(tasks, taskId);
  if (!receipt) return [...rows];
  const built = tasks.servedBrief(receipt);
  const role = tasks.servedBrief(receipt, true);
  // Nothing before the part a row holds is a section the app wrote whole.
  const worded = (part: string) =>
    built.endsWith(part) ? role.slice(built.length - part.length) : part;
  const section = review && reviewSectionOf(review, built);
  const first = (brief: string) => worded(brief.slice(section?.length ?? 0).trimStart());
  const row = briefRow(tasks, taskId);
  return rows.map((entry) => {
    const { facts } = entry;
    if (facts?.kind === "conversation-restart" && facts.brief)
      return { ...entry, facts: { ...facts, brief: worded(facts.brief) } };
    if (entry.id !== row) return entry;
    if (facts?.kind === "attachments-kept" && typeof facts.guidance === "string")
      return { ...entry, facts: { ...facts, guidance: first(facts.guidance) } };
    return entry.text ? { ...entry, text: first(entry.text) } : entry;
  });
}
