import type { ChangeRecord } from "@shared/change";
import {
  type HostedPresentationDestination,
  hostedPresentation,
  presentationFormat,
} from "@shared/presentationDestination";
import { type Forge, presentationBodyLimit, presentationLines } from "../forge";
import { withReviewLog } from "../forge/reviewLog";
import { storyLedgers } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { type ReviewHistoryReader, reviewHistory, reviewLogRounds } from "./reviewHistory";

type Lane = { running: Promise<void>; waiting?: Promise<void> };

/**
 * The Review log rewrites of each task's pull requests (docs/forge.md, "The
 * Review log"). Per task one runs and at most one waits: a rewrite asked for
 * while one runs joins the waiting one, which reads the history and the
 * description once the running one ends, so no round or answer recorded
 * meanwhile is lost.
 */
export class ReviewLogRefresh {
  private readonly lanes = new Map<string, Lane>();

  constructor(
    private readonly options: {
      tasks: Pick<TaskService, "get" | "changesFor"> & ReviewHistoryReader;
      /** Runs `write` in the task's story lane once no story operation holds it. */
      queued: (taskId: string, write: () => Promise<void>) => Promise<void>;
    },
  ) {}

  refresh(taskId: string, forge: Forge): Promise<void> {
    const lane = this.lanes.get(taskId);
    if (!lane) return this.start(taskId, forge);
    const next = () => this.start(taskId, forge);
    lane.waiting ??= lane.running.then(next, next);
    return lane.waiting;
  }

  private start(taskId: string, forge: Forge): Promise<void> {
    const running: Promise<void> = this.options
      .queued(taskId, () => this.write(taskId, forge))
      .finally(() => {
        const lane = this.lanes.get(taskId);
        if (lane?.running === running && !lane.waiting) this.lanes.delete(taskId);
      });
    this.lanes.set(taskId, { running });
    return running;
  }

  private async write(taskId: string, forge: Forge): Promise<void> {
    if (forge.storyInComment || !forge.updateChangeBody) return;
    const record = this.options.tasks.get(taskId);
    if (!record) return;
    for (const ledger of storyLedgers(record.delivery)) {
      const published = ledger.published;
      const story = ledger.revisions.find((saved) => saved.revision === published?.revision);
      const destination = story?.destination;
      if (!published || !destination || ledger.forkNumber !== undefined) continue;
      if (!hostedPresentation(destination)) continue;
      const branch = ledger.branch ?? record.branch;
      const change = await forge.changeFor(branch);
      if (!change || change.number !== published.number) continue;
      const now = presentationLines(change.body ?? "");
      const body = withReviewRounds(this.options.tasks, taskId, now, destination, {
        branch,
        head: published.head,
      });
      if (body !== now) await forge.updateChangeBody(change, body);
    }
  }
}

/** The change a Review log is written on: its branch, and the version its story was published at. */
export type ReviewLogChange = { branch: string; head: string };

/**
 * `body` with the review rounds of the task `taskId` on `change` as its pull
 * request's Review log (docs/forge.md, "The Review log"), within the host's
 * limit. Until the task has a recorded round, a log a person wrote stays.
 */
export function withReviewRounds(
  reader: ReviewHistoryReader & {
    changesFor(id: string): readonly Pick<ChangeRecord, "head" | "versions">[];
  },
  taskId: string,
  body: string,
  destination: HostedPresentationDestination,
  change: ReviewLogChange,
): string {
  const builder = reader.resolve(taskId);
  if (!builder) return body;
  const history = reviewHistory(reader, builder);
  if (!history.some((entry) => entry.kind === "round")) return body;
  const format = presentationFormat(destination);
  const rounds = reviewLogRounds(history, roundOf(builder, reader.changesFor(taskId), change));
  return withReviewLog(body, rounds, format, presentationBodyLimit(format));
}

/**
 * Whether a round is one of `change`'s (primitives/changes.md). A round is
 * the change's of the branch its review read, kept on its verdict, while
 * that change carries a published story. Otherwise, as for a round saved
 * before verdicts kept that branch, it goes by the version it read: to the
 * one change holding that version, counting the version `change`'s story was
 * published at; and where several hold it, or none yet, as when it was read
 * in the builder's working copy before a push, to the branch it read, else
 * to the task's own change.
 */
function roundOf(
  builder: Pick<TaskRecord, "branch">,
  changes: readonly Pick<ChangeRecord, "head" | "versions">[],
  change: ReviewLogChange,
): (round: { head?: string; branch?: string }) => boolean {
  const holders = new Map<string, Set<string>>();
  const hold = (head: string, branch: string) =>
    holders.set(head, (holders.get(head) ?? new Set()).add(branch));
  for (const each of changes)
    for (const version of each.versions) hold(version.head, each.head.branch);
  hold(change.head, change.branch);
  const told = new Set(
    changes
      .filter((each) => each.versions.some((version) => version.story?.published))
      .map((each) => each.head.branch),
  ).add(change.branch);
  return ({ head, branch }) => {
    const read = (branch ?? builder.branch) === change.branch;
    if (branch !== undefined && told.has(branch)) return read;
    const held = head === undefined ? undefined : holders.get(head);
    if (!held) return read;
    return held.has(change.branch) && (held.size === 1 || read);
  };
}
