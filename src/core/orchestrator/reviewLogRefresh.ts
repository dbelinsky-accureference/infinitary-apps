import { hostedPresentation } from "@shared/presentationDestination";
import { type Forge, presentationLines } from "../forge";
import { storyLedgers } from "../storage/changeProjection";
import type { TaskService } from "../tasks/taskService";
import { type ReviewHistoryReader, withReviewRounds } from "./reviewHistory";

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
