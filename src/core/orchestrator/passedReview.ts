import { offeringKey, parseOfferingKey } from "@shared/modelSlots";
import type { RouteOptions, Router } from "../routing/router";
import type { InboxRow } from "../storage/inboxStore";
import type { TaskDelivery, TaskRecord } from "../storage/taskRecords";
import { briefCarriesPictures } from "./crewBrief";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import type { ReviewBriefFacts } from "./reviewBrief";
import { reviewCoversHead } from "./reviewCarry";
import { type RoundWhy, roundModelLine } from "./switchLines";
import { innerFactsOf, rowAttachments } from "./wakes";

/**
 * The cheaper model that reads a change again after a pass that still covers
 * it (docs/routing.md, "A round after a pass"): for its live proof, or at a
 * commit that only took in the base.
 */
export const PASSED_REVIEW_MODEL = "openai-codex/gpt-6.2-sol";

/**
 * Whether the builder's newest verdict is a pass whose code the version just
 * read still holds: the same commit, or the same change by content. An equal
 * line count alone never counts, and neither does a change that could not be
 * read.
 */
export function passStands(
  delivery: TaskDelivery | null | undefined,
  facts: Pick<ReviewBriefFacts, "headSha" | "changeReading">,
): boolean {
  if (reviewCoversHead(delivery, facts.headSha)) return true;
  return (
    delivery?.reviewVerdict === "pass" &&
    facts.changeReading !== undefined &&
    facts.changeReading === delivery.reviewChange
  );
}

type ReviewerReading = ReturnType<Router["reviewerModels"]>;

/** Never while its allowance is spent, nearly spent or on credits, though the ladder would still use it. */
function passedModelServes(reading: ReviewerReading): boolean {
  const model = reading.models.find((entry) => offeringKey(entry.ref) === PASSED_REVIEW_MODEL);
  return !!model && !model.miss && model.band !== "near_floor" && model.band !== "credits";
}

/**
 * The cheaper model for such a round, or undefined where the usual reviewer
 * reads it. It only takes the place of another model of its own provider, so
 * the provider routing chose for independence or allowance stands.
 */
export function passedReviewModel(reading: ReviewerReading | undefined): string | undefined {
  const usual = reading?.usual.result.choice;
  if (usual?.provider !== parseOfferingKey(PASSED_REVIEW_MODEL).provider) return undefined;
  return reading && passedModelServes(reading) ? PASSED_REVIEW_MODEL : undefined;
}

function modelAsked(review: TaskRecord): boolean {
  const shape = review.shape;
  return Boolean(
    shape?.override_model_id || shape?.review_model || shape?.premium_ask || shape?.level_ask,
  );
}

/** Whether `rows` bring pictures that the open review's model is known not to read. */
export function picturesUnread(
  core: CrewCore,
  reviewId: string,
  rows: readonly InboxRow[],
): boolean {
  const model = core.options.tasks.get(reviewId)?.model;
  return (
    !!model &&
    rowAttachments(rows).length > 0 &&
    core.options.router?.readsNoPictures(parseOfferingKey(model)) === true
  );
}

/**
 * Whether an open review's waiting rows must first look at which model reads
 * them (`moveRound`): on the cheaper model always, since any turn takes the
 * builder's newest commit; on any model that cannot read their pictures; on
 * another model of the cheaper one's provider only when the builder returns
 * its work after a pass.
 */
export function roundLooksFirst(
  core: CrewCore,
  review: TaskRecord | undefined,
  rows: readonly InboxRow[],
): boolean {
  const builder = core.reviewBuilderOf(review);
  if (!review?.model || !builder || !core.options.router || modelAsked(review)) return false;
  if (review.model === PASSED_REVIEW_MODEL || picturesUnread(core, review.id, rows)) return true;
  if (builder.delivery?.reviewVerdict !== "pass") return false;
  if (parseOfferingKey(review.model).provider !== parseOfferingKey(PASSED_REVIEW_MODEL).provider)
    return false;
  return rows.some((row) => {
    const facts = innerFactsOf(row.facts);
    return facts?.kind === "review-handoff" && facts.stage === "reread";
  });
}

/**
 * Moves an open review, between turns, to the model that reads the rows `due`
 * answers: the cheaper one while the pass stands and it may serve, else the
 * usual reviewer. What changes while a conversation opens is looked at again,
 * and the record names only the model settled on. Answers the crewmate the
 * rows go to, or undefined when another turn, move or close took the task
 * meanwhile.
 */
export async function moveRound(
  core: CrewCore,
  task: TaskRuntime,
  due: () => readonly InboxRow[],
): Promise<TaskRuntime | undefined> {
  const before = core.options.tasks.get(task.id)?.model;
  let next: TaskRuntime | undefined = task;
  let why: RoundWhy | undefined;
  try {
    for (let again = true; next && again; ) {
      const review = core.options.tasks.get(task.id);
      const builder = core.reviewBuilderOf(review);
      if (!review || !builder) return next;
      const avoidProvider = core.options.router?.servedProvider(builder.id);
      const rows = due();
      const images =
        rowAttachments(rows).length > 0 ||
        briefCarriesPictures(core.options.tasks, task.id, review.shape ?? undefined);
      const route = { ...(avoidProvider ? { avoidProvider } : {}), images };
      const reason = await roundMove(core, review, builder, route, rows);
      if (reason) {
        // Pictures that came while the round's first move opened are not why it left its model.
        why = reason === "pictures" ? (why ?? reason) : reason;
        next = await core.moves.moveReview(
          next,
          route,
          reason === "passed" ? PASSED_REVIEW_MODEL : undefined,
        );
      }
      again =
        (reason === "passed" && core.options.tasks.get(task.id)?.model === PASSED_REVIEW_MODEL) ||
        (!images && picturesUnread(core, task.id, due()));
    }
    return next;
  } finally {
    const review = core.options.tasks.get(task.id);
    if (
      next &&
      why &&
      review?.model &&
      review.model !== before &&
      !picturesUnread(core, task.id, due())
    )
      core.options.tasks.note(
        task.id,
        roundModelLine(core.turns.modelName(parseOfferingKey(review.model)), why),
        { news: true },
      );
  }
}

/** Why the review leaves its model for this round, or undefined when it stays. */
async function roundMove(
  core: CrewCore,
  review: TaskRecord,
  builder: TaskRecord,
  route: Pick<RouteOptions, "avoidProvider" | "images">,
  rows: readonly InboxRow[],
): Promise<RoundWhy | undefined> {
  const onPassedModel = review.model === PASSED_REVIEW_MODEL;
  if (passStands(builder.delivery, await core.reviews.reviewFacts(builder))) {
    const reading = await core.placement.reviewerModels(
      review.prompt,
      core.starts.queuedShape(review),
      review.deviceId ?? null,
      { ...route, taskId: review.id },
    );
    if (onPassedModel) return !reading || passedModelServes(reading) ? undefined : "unserved";
    if (passedReviewModel(reading)) return "passed";
  } else if (onPassedModel) return "changed";
  return picturesUnread(core, review.id, rows) ? "pictures" : undefined;
}
