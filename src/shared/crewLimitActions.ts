import type { ActionLine } from "./actions";
import {
  type ComputerCrewLimit,
  type CrewLimitChange,
  type CrewLimitView,
  crewLimitChangeSchema,
} from "./crewLimit";

const count = (limit: ComputerCrewLimit, kind: string): string =>
  // i18n-exempt: part of an operation's saved title, written in English like every catalog line's done
  limit === null
    ? `no limit on ${kind}`
    : limit === "automatic"
      ? `as many ${kind} as the memory fits`
      : `at most ${limit} ${kind}`;

export const crewLimitLines = {
  "crew-limit": {
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:crew-limit:set",
    current: "inf:settings:crew-limit:get",
    value: crewLimitChangeSchema,
    line: "Set the limit on crewmates running at once when asked: builders caps every crewmate that is not a review, and reviews caps reviews in a pool of their own, each computer on its own; projects maps a project's id, read in project-tags' current value (app_state area projects), to the most of its crewmates that are not reviews running at once, across its repositories and every computer together. Each is a whole number or null for no limit, and builders and reviews also take \"automatic\", the default, which goes by each computer's memory; automatic in the current value is what that allows on the first mate's own computer. A number left out stays, and a project left out of projects keeps its limit. A start past a limit waits in line and starts by itself once one of its pool finishes; an idle crewmate holds no seat, and Start now does not pass it.",
    toRequest: (v) => [v],
    readValue: (c) => c as CrewLimitView,
    done: (v) => {
      const change = v as CrewLimitChange;
      const projects = Object.keys(change.projects ?? {}).length;
      // i18n-exempt: an operation's saved title, written in English like every catalog line's done
      return [
        change.builders !== undefined && `${count(change.builders, "crewmates")} on each computer`,
        change.reviews !== undefined && `${count(change.reviews, "reviews")} on each computer`,
        projects > 0 && `the limit of ${projects === 1 ? "a project" : `${projects} projects`}`,
      ]
        .filter(Boolean)
        .join(", ");
    },
  },
} as const satisfies Record<string, ActionLine>;
