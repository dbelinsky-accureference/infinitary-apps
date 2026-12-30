import { createHash } from "node:crypto";
import { z } from "zod";
import type { BriefPart } from "../orchestrator/intentBrief";
import { roleWords } from "../prompts/roleWords";

/**
 * The `briefed` receipt (`TaskService.recordBrief`) pins the brief a
 * crewmate's first turn served. Most of a grounded builder's
 * brief is report text copied off another task's timeline, and report
 * events are kept whole and never compacted, so the receipt stores each
 * whole copy as a reference to its event wherever the reference is the
 * smaller of the two, and the reader puts the text back.
 *
 * The stored text stays readable on its own: each referenced report is a
 * short stand-in naming the event and its task, so a reader that knows
 * nothing of references (an older build, an export) still reads where the
 * text is. The reference carries the text's hash, because event ids are
 * local to one database (an export reloads them renumbered): the reader
 * takes the named event when its text still hashes the same, else the one
 * report of that task that does.
 */

/** Where one referenced report sits in the stored text, and which it is. */
const receiptRefSchema = z.object({
  /** Offset of its stand-in in the stored text. */
  at: z.number().int().nonnegative(),
  /** Length of that stand-in. */
  length: z.number().int().nonnegative(),
  task: z.string(),
  event: z.number().int(),
  sha256: z.string(),
});
export type ReceiptRef = z.infer<typeof receiptRefSchema>;

/** Where a section the app wrote whole sits in the stored text (`HostSection`). */
const hostSpanSchema = receiptRefSchema.pick({ at: true, length: true });
export type HostSpan = z.infer<typeof hostSpanSchema>;

const receiptDataSchema = z.object({
  reports: z.array(receiptRefSchema).default([]),
  host: z.array(hostSpanSchema).default([]),
});

export function reportHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function standIn(taskId: string, eventId: number): string {
  return `[report event ${eventId} of task ${taskId}, kept on the record by reference]`;
}

/** What a `briefed` event stores for a brief served from these pieces. */
export function compactBrief(parts: readonly BriefPart[]): {
  text: string;
  refs: ReceiptRef[];
  host: HostSpan[];
} {
  let text = "";
  const refs: ReceiptRef[] = [];
  const host: HostSpan[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    if ("host" in part) {
      host.push({ at: text.length, length: part.host.length });
      text += part.host;
      continue;
    }
    const stand = standIn(part.taskId, part.eventId);
    const ref: ReceiptRef = {
      at: text.length,
      length: stand.length,
      task: part.taskId,
      event: part.eventId,
      sha256: reportHash(part.text),
    };
    // A short report costs less copied than referenced.
    if (stand.length + JSON.stringify(ref).length >= part.text.length) {
      text += part.text;
      continue;
    }
    refs.push(ref);
    text += stand;
  }
  return { text, refs, host };
}

/**
 * The brief a receipt served, whole: each reference replaced by its
 * report's text. A report no longer on the record leaves its stand-in,
 * which names it. With `role`, the sections the app wrote whole read in the
 * words beside a crew role; a receipt that marks none keeps the built-in ones.
 */
export function expandBrief(
  text: string,
  data: unknown,
  reportText: (ref: ReceiptRef) => string | undefined,
  role = false,
): string {
  const parsed = receiptDataSchema.safeParse(data);
  if (!parsed.success) return text;
  const { reports, host } = parsed.data;
  const spans = [
    ...reports.map((ref) => ({ ...ref, found: () => reportText(ref) })),
    ...(role ? host : []).map((span) => ({
      ...span,
      found: () => roleWords(text.slice(span.at, span.at + span.length)),
    })),
  ];
  let served = text;
  for (const { at, length, found } of spans.sort((a, b) => b.at - a.at)) {
    const put = found();
    if (put !== undefined) served = served.slice(0, at) + put + served.slice(at + length);
  }
  return served;
}
