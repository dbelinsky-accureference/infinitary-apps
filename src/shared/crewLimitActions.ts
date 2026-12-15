import { z } from "zod";
import type { ActionLine } from "./actions";
import { type CrewLimit, crewCountSchema } from "./crewLimit";

const count = (n: number | null, kind: string): string =>
  // i18n-exempt: part of an operation's saved title, written in English like every catalog line's done
  n === null ? `no limit on ${kind}` : `at most ${n} ${kind}`;

/**
 * The catalog line for the app's limit on running crewmates (docs/task-graph.md,
 * "A limit on running crewmates"): the same request Settings → Intelligence
 * sends, on the captain's ask.
 */
export const crewLimitLines = {
  "crew-limit": {
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:crew-limit:set",
    current: "inf:settings:crew-limit:get",
    value: z.strictObject({
      builders: crewCountSchema.nullable(),
      reviews: crewCountSchema.nullable(),
    }),
    line: "Set the app's limit on crewmates running at once when asked: builders caps every crewmate that is not a review, and reviews caps reviews in a pool of their own, each a whole number or null for no limit. Each computer gets the limit on its own. A start past it waits in line and starts by itself once one of its pool finishes; an idle crewmate holds no seat, and Start now does not pass it. A project's own limit is crewLimit in project-settings.",
    toRequest: (v) => [{ builders: v.builders, reviews: v.reviews }],
    readValue: (c) => c as CrewLimit,
    // i18n-exempt: an operation's saved title, written in English like every catalog line's done
    done: (v) =>
      `${count(v.builders as number | null, "crewmates")} and ${count(v.reviews as number | null, "reviews")} running on each computer`,
  },
} as const satisfies Record<string, ActionLine>;
