import { z } from "zod";

/** The most crewmates of one kind that run at once; a person sets a handful, never hundreds. */
export const crewCountSchema = z.number().int().positive().max(99);

/**
 * The limit on running crewmates (docs/task-graph.md, "A limit on running
 * crewmates"). `builders` caps every crewmate that is not a review and
 * `reviews` caps reviews in a pool of their own, each computer on its own;
 * null is no limit. `projects` caps a project's builders on every computer
 * together, by the project's id; a project absent from it has no limit.
 */
export const crewLimitSchema = z.strictObject({
  builders: crewCountSchema.nullable(),
  reviews: crewCountSchema.nullable(),
  projects: z.record(z.string().min(1), crewCountSchema).optional(),
});
export type CrewLimit = z.infer<typeof crewLimitSchema>;

/**
 * A change to the limit: a number left out stays, and each project named
 * is set, or cleared by null, while the others stay.
 */
export const crewLimitChangeSchema = z
  .strictObject({
    builders: crewCountSchema.nullable().optional(),
    reviews: crewCountSchema.nullable().optional(),
    projects: z.record(z.string().min(1), crewCountSchema.nullable()).optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), {
    // i18n-exempt: a tool answer served to the first mate
    message: "pass builders, reviews, projects, or several",
  });
export type CrewLimitChange = z.infer<typeof crewLimitChangeSchema>;

export const NO_CREW_LIMIT: CrewLimit = { builders: null, reviews: null };

export function changedCrewLimit(limit: CrewLimit, change: CrewLimitChange): CrewLimit {
  const projects = Object.entries({ ...limit.projects, ...change.projects }).filter(
    (entry): entry is [string, number] => entry[1] !== null,
  );
  return {
    builders: change.builders === undefined ? limit.builders : change.builders,
    reviews: change.reviews === undefined ? limit.reviews : change.reviews,
    ...(projects.length > 0 ? { projects: Object.fromEntries(projects) } : {}),
  };
}

/** The numbers Settings offers; a number the first mate set that is not among them is offered too. */
export const CREW_LIMIT_CHOICES: readonly number[] = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20];
