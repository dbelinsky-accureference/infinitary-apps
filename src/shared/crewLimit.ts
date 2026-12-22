import { z } from "zod";

export const crewCountSchema = z.number().int().positive();

/** A pool's limit on each computer: a number, null for no limit, or what the computer's memory fits. */
export const computerCrewLimitSchema = crewCountSchema.nullable().or(z.literal("automatic"));
export type ComputerCrewLimit = z.infer<typeof computerCrewLimitSchema>;

/**
 * The limit on running crewmates (docs/task-graph.md, "A limit on running
 * crewmates"). `builders` caps every crewmate that is not a review and
 * `reviews` caps reviews in a pool of their own, each computer on its own.
 * `projects` caps a project's builders on every computer together, by the
 * project's id; a project absent from it has no limit.
 */
export const crewLimitSchema = z.strictObject({
  builders: computerCrewLimitSchema,
  reviews: computerCrewLimitSchema,
  projects: z.record(z.string().min(1), crewCountSchema).optional(),
});
export type CrewLimit = z.infer<typeof crewLimitSchema>;

/**
 * A change to the limit: a number left out stays, and each project named
 * is set, or cleared by null, while the others stay.
 */
export const crewLimitChangeSchema = z
  .strictObject({
    builders: computerCrewLimitSchema.optional(),
    reviews: computerCrewLimitSchema.optional(),
    projects: z.record(z.string().min(1), crewCountSchema.nullable()).optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), {
    // i18n-exempt: a tool answer served to the first mate
    message: "pass builders, reviews, projects, or several",
  });
export type CrewLimitChange = z.infer<typeof crewLimitChangeSchema>;

export const NO_CREW_LIMIT: CrewLimit = { builders: null, reviews: null };
export const AUTOMATIC_CREW_LIMIT: CrewLimit = { builders: "automatic", reviews: "automatic" };

const GIB = 1024 ** 3;
/**
 * Memory set aside per crewmate that is not a review. Its app, session and
 * heavy runs hold a few GB on average, but one build with its tests can peak
 * past 8 GB, and several crewmates build at once.
 */
const GIB_PER_BUILDER = 16;
/** Memory set aside per review, which reads more than it builds. */
const GIB_PER_REVIEW = 32;
const BUILDERS_FLOOR = 2;
const REVIEWS_FLOOR = 1;

/** What Automatic allows on a computer, by its memory rounded to whole GB as `taskBrowserLimit` rounds it. */
export function automaticCrewLimit(memoryBytes: number): { builders: number; reviews: number } {
  const gib = Math.round(memoryBytes / GIB);
  return {
    builders: Math.max(BUILDERS_FLOOR, Math.floor(gib / GIB_PER_BUILDER)),
    reviews: Math.max(REVIEWS_FLOOR, Math.floor(gib / GIB_PER_REVIEW)),
  };
}

/** The limit as Settings and the first mate read it, with what Automatic allows on the home's computer. */
export const crewLimitViewSchema = crewLimitSchema.extend({
  automatic: z.strictObject({ builders: crewCountSchema, reviews: crewCountSchema }),
});
export type CrewLimitView = z.infer<typeof crewLimitViewSchema>;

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
