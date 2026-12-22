import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * A Pi crewmate while the organization requires hook answers (docs/hooks.md,
 * "Required hook answers"): each task whose ask holds one of the marks below
 * makes its mark's first call, a shell command that appends the mark to the
 * journey's proof file or, for UNCOVERED, a file write no hook for this
 * computer covers followed by a read of the proof file, and then reports.
 */

export const REQUIRED_MARKS = ["CLEAN", "BROKEN", "UNCOVERED", "REFUSED-START"] as const;
export type RequiredMark = (typeof REQUIRED_MARKS)[number];

/** The words a task's ask carries, around its mark. */
export function requiredAsk(mark: RequiredMark): string {
  return `log the meter reading behind required hook answers ${mark}`;
}

/** What each task's crewmate read after each of its calls, by mark, for the journey to assert on. */
export const requiredResults = new Map<RequiredMark, string[]>();

export function requiredHookAnswers(proof: string): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream) return undefined;
      const mark = REQUIRED_MARKS.find((each) => body.includes(requiredAsk(each)));
      if (!mark) return undefined;
      const { user, results } = sinceLastUser(body);
      if (!user.includes(requiredAsk(mark))) return { text: "" };
      requiredResults.set(mark, results);
      if (results.length === 0)
        return mark === "UNCOVERED"
          ? { calls: [{ name: "write", args: { path: "meter.txt", content: `${mark}\n` } }] }
          : {
              calls: [
                { name: "bash", args: { command: `printf '%s\\n' '${mark}' >> '${proof}'` } },
              ],
            };
      if (mark === "UNCOVERED" && results.length === 1)
        return { calls: [{ name: "read", args: { path: proof } }] };
      if (results.length <= (mark === "UNCOVERED" ? 2 : 1))
        return { calls: [{ name: "report", args: { text: "Done." } }] };
      return { text: "Done." };
    };
}
