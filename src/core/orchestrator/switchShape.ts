import type { Slot } from "@shared/modelSlots";
import type { WorkShape } from "@shared/routingPolicy";
import type { MoveAsk } from "./crewRuntime";

/**
 * The shape a switch routes by: a named model pins it as R0 does, and a
 * level takes the app's pick there - Premium as a premium ask, another level
 * as `level_ask` - each dropping the other two; neither leaves the shape as
 * it is.
 */
export function switchedShape(
  shape: WorkShape,
  asked: { model?: string | undefined; level?: Slot | undefined },
): WorkShape {
  if (!asked.model && !asked.level) return shape;
  const { premium_ask: _premium, level_ask: _level, override_model_id: _named, ...rest } = shape;
  if (asked.model) return { ...rest, override_model_id: asked.model };
  return asked.level === "premium"
    ? { ...rest, premium_ask: true }
    : { ...rest, level_ask: asked.level };
}

/**
 * What a switch keeps on the task's shape, so a later repair or reopen
 * routes the same way: a named model as `override_model_id`, Premium as
 * `premium_ask`, another level as `level_ask`. A move with neither, such as
 * the sign-in card's Move, keeps the shape as it was.
 */
export function switchChoice(ask: MoveAsk): {
  choice?: Partial<Pick<WorkShape, "override_model_id" | "premium_ask" | "level_ask">>;
} {
  if (ask.model)
    return {
      choice: { override_model_id: ask.model, premium_ask: undefined, level_ask: undefined },
    };
  if (!ask.level) return {};
  return {
    choice: {
      override_model_id: undefined,
      premium_ask: ask.level === "premium" ? true : undefined,
      level_ask: ask.level === "premium" ? undefined : ask.level,
    },
  };
}
