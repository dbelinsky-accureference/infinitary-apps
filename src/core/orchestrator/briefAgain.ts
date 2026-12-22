import type { InboxRow } from "../storage/inboxStore";
import type { CrewCore } from "./crewCore";
import { BRIEF_PICTURES_LINE, leadingFirst, oneRequestOfRows, type TypedWake } from "./wakes";

/**
 * A turn's lane with the brief's own row placed, when a quit or crash put that row back and a
 * renewed conversation's reason this turn carries serves the brief whole: its words would go
 * twice (docs/review-handoffs.md). Plain words are spent unsent. A row with pictures, which only
 * it holds, goes for them alone under `BRIEF_PICTURES_LINE`, once their copies read back; until
 * then it waits on the lane in those words, as any message whose picture is unavailable waits
 * (docs/inbox.md). `found` says the brief's row was placed, so the turn composes its words again.
 */
export function placeBriefAgain(
  core: CrewCore,
  taskId: string,
  carried: readonly InboxRow[],
  inboxIds: readonly number[],
  rows: readonly InboxRow[] | undefined,
): { found: boolean; turnRows: readonly InboxRow[] | undefined; laneIds: number[] } {
  const again = briefAgain(core, taskId, carried, inboxIds, rows);
  if (again !== undefined && again.pictures === undefined) core.options.inbox.ack([again.id]);
  const inTurn = again !== undefined && inboxIds.includes(again.id);
  const pictured =
    again?.pictures && !core.facts.rowPictures(taskId, [again.pictures]).blocked
      ? again.pictures
      : undefined;
  if (again?.pictures && !pictured) {
    if (inTurn) core.options.inbox.reparkUndelivered([again.id]);
    core.options.inbox.revise(again.id, { facts: again.pictures.facts });
  }
  if (pictured && !inTurn) core.options.inbox.markDelivered([pictured.id]);
  const others = rows?.filter((row) => row.id !== again?.id);
  // In the order the turn reads them (`leadingFirst`), so the cut for one model request's
  // pictures here, and one frame of a link's in `CrewTurns.turnInWords`, leave out only rows read
  // after a renewed conversation's reason, which always rides its first turn. The brief's pictures
  // ride next and count against that request with the turn's other rows: the rows past them wait,
  // whole, for the next turn (`oneRequestOfRows`).
  const turnRows = pictured
    ? oneRequestOfRows(leadingFirst([pictured, ...(others ?? [])]))
    : others && leadingFirst(others);
  const deferred = (others ?? []).filter((row) => !turnRows?.includes(row)).map((row) => row.id);
  if (deferred.length > 0) core.options.inbox.reparkUndelivered(deferred);
  return {
    found: again !== undefined,
    turnRows,
    laneIds: [
      ...(pictured ? [pictured.id] : []),
      ...inboxIds.filter((id) => id !== again?.id && !deferred.includes(id)),
    ],
  };
}

/**
 * The brief's own row, when the turn carries a restart that serves the brief. One in this turn's
 * words is left out only when the turn's rows can compose them again.
 */
function briefAgain(
  core: CrewCore,
  taskId: string,
  carried: readonly InboxRow[],
  inboxIds: readonly number[],
  rows: readonly InboxRow[] | undefined,
): { id: number; pictures?: InboxRow & TypedWake } | undefined {
  if (
    !carried.some(
      (row) => row.facts?.kind === "conversation-restart" && row.facts.brief !== undefined,
    )
  )
    return undefined;
  const id = core.options.tasks.turns.briefRow(taskId);
  const row = id === undefined ? undefined : core.options.inbox.get(id);
  if (!row) return undefined;
  const inTurn = inboxIds.includes(row.id);
  if (inTurn && !rows?.some((each) => each.id === row.id)) return undefined;
  if (row.facts === undefined) return { id: row.id };
  if (row.facts.kind !== "attachments-kept" || typeof row.facts.guidance !== "string")
    return undefined;
  // One another turn already took is that turn's to send.
  if (!inTurn && row.deliveredAt !== null) return undefined;
  return {
    id: row.id,
    pictures: { ...row, facts: { ...row.facts, guidance: BRIEF_PICTURES_LINE } },
  };
}
