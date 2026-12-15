import { z } from "zod";

/** The most crewmates of one kind that run at once; a person sets a handful, never hundreds. */
export const crewCountSchema = z.number().int().positive().max(99);

/**
 * The app's limit on running crewmates (docs/task-graph.md, "A limit on
 * running crewmates"), which each computer gets on its own: `builders` caps
 * every crewmate that is not a review, `reviews` caps reviews in a pool of
 * their own. Null is no limit.
 */
export const crewLimitSchema = z.strictObject({
  builders: crewCountSchema.nullable(),
  reviews: crewCountSchema.nullable(),
});
export type CrewLimit = z.infer<typeof crewLimitSchema>;

export const NO_CREW_LIMIT: CrewLimit = { builders: null, reviews: null };

/** The numbers Settings offers; a number the first mate set that is not among them is offered too. */
export const CREW_LIMIT_CHOICES: readonly number[] = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20];
