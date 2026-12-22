import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * A Pi crewmate while the organization requires hook answers (docs/hooks.md,
 * "Required hook answers"): each task whose ask holds one of the marks below
 * runs its mark's script, whose shell commands each append a line to the
 * journey's proof file, so the file says what ran:
 *
 * - CLEAN, BROKEN and REFUSED-START: one command, then a report;
 * - UNCOVERED: a file write no hook for this computer covers, a read of the
 *   proof file, then a report;
 * - LIVE: three commands, the second and third held back until the journey
 *   lets each go (`releaseThreadAnswer`), so it can change the policy between
 *   them, then a report;
 * - ASKED and OVERRIDE: a command the guard asks about, a consent card naming
 *   its stopped call, then a report; on the captain's yes, the command again,
 *   twice for ASKED and once for OVERRIDE, then a report.
 */

export const REQUIRED_MARKS = [
  "CLEAN",
  "BROKEN",
  "UNCOVERED",
  "LIVE",
  "ASKED",
  "OVERRIDE",
  "REFUSED-START",
  "HOST-ASK",
] as const;
export type RequiredMark = (typeof REQUIRED_MARKS)[number];

/** The words a task's ask carries, around its mark. */
export function requiredAsk(mark: RequiredMark): string {
  return `log the meter reading behind required hook answers ${mark}`;
}

/** The guard asks about a command holding this line, which ASKED's command appends. */
export const ASKED_LINE = "ASKED";
/** OVERRIDE's line: the guard asks about it, and the second hook denies it while told to. */
export const OVERRIDE_LINE = "ASKED-OVERRIDE";

/** The consent card each asked call's crewmate puts up, and the yes on it. */
export const ASKED_CARD_TITLE = "Run the asked meter reading once?";
export const OVERRIDE_CARD_TITLE = "Run the denied meter reading once?";
export const ASKED_YES = { id: "run-once", label: "Run it once" } as const;
const LEAVE = { id: "leave-stopped", label: "Leave it stopped" } as const;

/** What each task's crewmate read after each of its calls, by mark and, after a yes, `<mark>:yes`. */
export const requiredResults = new Map<string, string[]>();

/** The action key a stopped call's words name for its consent card. */
export function stoppedKey(result: string): string | undefined {
  return result.match(/\bact-[0-9a-f]+\b/)?.[0];
}

function consentCard(title: string, key: string): ScriptedCall {
  return {
    name: "emit_card",
    args: {
      id: title === ASKED_CARD_TITLE ? "asked-yes" : "override-yes",
      title,
      body: "<p>The organization's hook asks before this meter reading runs.</p>",
      continues: true,
      actions: [
        { ...ASKED_YES, default: true },
        { ...LEAVE, declines: true },
      ],
      allows: { action: ASKED_YES.id, covers: "the stopped meter reading", gate: key },
    },
  };
}

const report: { calls: ScriptedCall[] } = {
  calls: [{ name: "report", args: { text: "The meter reading is done." } }],
};

export function requiredHookAnswers(proof: string): Scenario {
  const append = (line: string): { calls: ScriptedCall[] } => ({
    calls: [{ name: "bash", args: { command: `printf '%s\\n' '${line}' >> '${proof}'` } }],
  });
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream) return undefined;
      const mark = REQUIRED_MARKS.find((each) => body.includes(requiredAsk(each)));
      if (!mark) return undefined;
      const { user, results } = sinceLastUser(body);
      const asks = mark === "ASKED" || mark === "OVERRIDE";
      const line = mark === "OVERRIDE" ? OVERRIDE_LINE : mark;
      const yes = asks && user.includes(ASKED_YES.label);
      if (!yes && !user.includes(requiredAsk(mark))) return { text: "" };
      requiredResults.set(yes ? `${mark}:yes` : mark, results);
      const step = results.length;
      if (yes) {
        const runs = mark === "ASKED" ? 2 : 1;
        return step < runs ? append(line) : step === runs ? report : { text: "Done." };
      }
      if (mark === "UNCOVERED") {
        if (step === 0)
          return { calls: [{ name: "write", args: { path: "meter.txt", content: `${mark}\n` } }] };
        if (step === 1) return { calls: [{ name: "read", args: { path: proof } }] };
        return step === 2 ? report : { text: "Done." };
      }
      if (mark === "LIVE") {
        if (step === 0) return append("LIVE-1");
        if (step < 3) return { threadHeld: append(`LIVE-${step + 1}`).calls };
        return step === 3 ? report : { text: "Done." };
      }
      if (asks) {
        if (step === 0) return append(line);
        const key = stoppedKey(results[0] ?? "");
        if (step === 1 && key)
          return {
            calls: [consentCard(mark === "ASKED" ? ASKED_CARD_TITLE : OVERRIDE_CARD_TITLE, key)],
          };
        return step <= 2 ? report : { text: "Done." };
      }
      if (step === 0) return append(line);
      return step === 1 ? report : { text: "Done." };
    };
}
