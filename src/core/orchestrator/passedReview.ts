import { offeringKey, parseOfferingKey } from "@shared/modelSlots";
import type { Router } from "../routing/router";
import type { InboxRow } from "../storage/inboxStore";
import type { TaskDelivery, TaskRecord } from "../storage/taskRecords";
import { briefCarriesPictures } from "./crewBrief";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import type { ReviewBriefFacts } from "./reviewBrief";
import { reviewCoversHead } from "./reviewCarry";
import { innerFactsOf } from "./wakes";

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

/**
 * The cheaper model for such a round, or undefined where the usual reviewer
 * reads it. It only takes the place of another model of its own provider, so
 * the provider routing chose for independence or allowance stands, and never
 * while its own allowance is spent, nearly spent or on credits.
 */
export function passedReviewModel(
  reading: ReturnType<Router["reviewerModels"]> | undefined,
): string | undefined {
  const usual = reading?.usual.result.choice;
  if (usual?.provider !== parseOfferingKey(PASSED_REVIEW_MODEL).provider) return undefined;
  const model = reading?.models.find((entry) => offeringKey(entry.ref) === PASSED_REVIEW_MODEL);
  if (!model || model.miss) return undefined;
  const band = reading?.usual.candidates?.find(
    (fact) => offeringKey({ provider: fact.provider, id: fact.model }) === PASSED_REVIEW_MODEL,
  )?.band;
  return band === "near_floor" || band === "credits" ? undefined : PASSED_REVIEW_MODEL;
}

/** The review's shape names a model or level of someone's choosing, which every round keeps. */
function modelAsked(review: TaskRecord): boolean {
  const shape = review.shape;
  return Boolean(
    shape?.override_model_id || shape?.review_model || shape?.premium_ask || shape?.level_ask,
  );
}

/**
 * Whether an open review's waiting rows must first look at which model reads
 * them (`moveRound`): on the cheaper model always, since any turn takes the
 * builder's newest commit; on another model of its provider only when the
 * builder returns its work after a pass.
 */
export function roundLooksFirst(
  core: CrewCore,
  review: TaskRecord | undefined,
  rows: readonly InboxRow[],
): boolean {
  const builder = core.reviewBuilderOf(review);
  if (!review?.model || !builder || !core.options.router || modelAsked(review)) return false;
  if (review.model === PASSED_REVIEW_MODEL) return true;
  if (builder.delivery?.reviewVerdict !== "pass") return false;
  if (parseOfferingKey(review.model).provider !== parseOfferingKey(PASSED_REVIEW_MODEL).provider)
    return false;
  return rows.some((row) => {
    const facts = innerFactsOf(row.facts);
    return facts?.kind === "review-handoff" && facts.stage === "reread";
  });
}

/**
 * Moves an open review, between turns, to the model its next round reads on:
 * the cheaper one while the pass stands, else the usual reviewer. Answers the
 * crewmate the waiting rows go to, or undefined when another turn, move or
 * close took the task meanwhile.
 */
export async function moveRound(
  core: CrewCore,
  task: TaskRuntime,
): Promise<TaskRuntime | undefined> {
  const review = core.options.tasks.get(task.id);
  const builder = core.reviewBuilderOf(review);
  if (!review || !builder) return task;
  const passed = passStands(builder.delivery, await core.reviews.reviewFacts(builder));
  if (passed === (review.model === PASSED_REVIEW_MODEL)) return task;
  const avoidProvider = core.options.router?.servedProvider(builder.id);
  const route = {
    ...(avoidProvider ? { avoidProvider } : {}),
    images: briefCarriesPictures(core.options.tasks, task.id, review.shape ?? undefined),
  };
  if (!passed) return core.moves.moveReview(task, route);
  const reading = await core.placement.reviewerModels(
    review.prompt,
    core.starts.queuedShape(review),
    review.deviceId ?? null,
    { ...route, taskId: task.id },
  );
  const model = passedReviewModel(reading);
  return model ? core.moves.moveReview(task, route, model) : task;
}
