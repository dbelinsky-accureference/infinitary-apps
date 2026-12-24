import { renderKeptAppToolMentions } from "../axi/appToolWords";
import type { InboxRow } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";

/** The review section a served brief opens with, in the words of the conversation it was served in. */
export function reviewSectionOf(review: TaskRecord, served: string | undefined) {
  return (["tools", "commands"] as const)
    .map((words) => renderKeptAppToolMentions(review.prompt, words))
    .find((section) => served?.startsWith(section));
}

/**
 * `lane` as a conversation under `role`, or under none, reads it. A policy
 * notice saved for one under another role loses its sections: this one opened
 * since, on the current policies' own. Under a role the task's brief is in its
 * words: the record and the lane keep the built-in text, so a conversation
 * opened after the role is turned off reads that again. A `review`'s brief
 * leaves out its review section, which quotes the captain and the builder: the
 * turn's assignment carries it, written under the role (`refreshReview`).
 */
export function rowsUnderRole<Row extends Pick<InboxRow, "id" | "text" | "facts">>(
  tasks: Pick<TaskService, "latestOfKind" | "servedBrief">,
  taskId: string,
  role: string | undefined,
  lane: readonly Row[],
  review?: TaskRecord,
): Row[] {
  const rows = lane.map((row) => {
    if (row.facts?.kind !== "task-policies-changed" || row.facts.role === role) return row;
    const { guidance: _another, ...facts } = row.facts;
    return { ...row, facts };
  });
  if (!role) return rows;
  const receipt = tasks.latestOfKind(taskId, "briefed");
  const opening = receipt?.data?.row;
  const carriesBrief = ({ id, facts }: Row) =>
    id === opening || (facts?.kind === "conversation-restart" && Boolean(facts.brief));
  if (!receipt || !rows.some(carriesBrief)) return rows;
  const built = tasks.servedBrief(receipt);
  const reworded = tasks.servedBrief(receipt, true);
  // Nothing before the part a row holds is a section the app wrote whole.
  const worded = (part: string) =>
    built.endsWith(part) ? reworded.slice(built.length - part.length) : part;
  const section = review && reviewSectionOf(review, built);
  const first = (brief: string) => worded(brief.slice(section?.length ?? 0).trimStart());
  return rows.map((entry) => {
    const { facts } = entry;
    if (facts?.kind === "conversation-restart" && facts.brief)
      return { ...entry, facts: { ...facts, brief: worded(facts.brief) } };
    if (entry.id !== opening) return entry;
    if (facts?.kind === "attachments-kept" && typeof facts.guidance === "string")
      return { ...entry, facts: { ...facts, guidance: first(facts.guidance) } };
    return entry.text ? { ...entry, text: first(entry.text) } : entry;
  });
}
