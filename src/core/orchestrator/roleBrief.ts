import { ROLE_BUILDER_WORDS, ROLE_PLAN_WORDS } from "../prompts/roleMechanics";
import type { TaskRuntime } from "./crewRuntime";
import { BUILDER_HANDOFF_WORDS, PLAN_AND_PREVIEW_WORDS } from "./intentBrief";

/** The reviewer's exception to every sentence that narrows its read to a difference. */
// i18n-exempt: served to the crewmate's model, never shown to a person
const WHOLE_CHANGE =
  "Read the whole change again, every path in the checklist included, when that version is not a reliable baseline: its history was squashed or rewritten, or its base cannot be verified. This holds even where a handoff asks for the difference only.";

/** Each built-in text of a brief or a wake that says how to work, and what stands there beside a crew role. */
// i18n-exempt: served to the crewmate's model, never shown to a person
const ROLE_WORDS: readonly (readonly [built: string | RegExp, role: string])[] = [
  [PLAN_AND_PREVIEW_WORDS, ROLE_PLAN_WORDS],
  [BUILDER_HANDOFF_WORDS, ROLE_BUILDER_WORDS],
  [" - what it asks is in the rigor guidance served with your instructions.", "."],
  // How an answer's card is laid out, up to the sentence on which card closes the task.
  [
    /The card opens with the answer in a sentence and then draws it[^\n]*? as its default\. (?=A card whose choice)/g,
    "",
  ],
  [
    /A card you show opens with the answer in a sentence and draws it[^\n]*? names what is inside\. (?=A card whose choice)/g,
    "The captain's replies to a card you show come to you there, not through the first mate. ",
  ],
  [
    'Only comment on things that genuinely matter. Be concise and actionable; no generic advice like "add more tests". Do not report styling, formatting, linting, compilation, or type-checking issues. ',
    "",
  ],
  [
    /(is not in this working copy, say so and review the whole change instead\.)/g,
    `$1 ${WHOLE_CHANGE}`,
  ],
  [
    /((?:The branch was rewritten since|The host could not read the commits since) [^\n]*)/g,
    "$1 Read the whole change again.",
  ],
  [
    "Read only the difference after an earlier code pass.",
    "Read only the difference after an earlier code pass whose version is still a reliable baseline; otherwise read the whole change again.",
  ],
  [
    "and follow your delivery guidance before offering a merge",
    "and follow your role before offering a merge",
  ],
  ["from these facts and your delivery guidance", "from these facts and your role"],
  ["is the care guidance's and the first mate's", "is your role's and the first mate's"],
];

/** A built-in text in the words that stand beside a crew role. */
export function roleBriefWords(text: string): string {
  return ROLE_WORDS.reduce((words, [built, role]) => words.replaceAll(built, role), text);
}

/**
 * What a turn or a steer carries, in the words its open conversation reads.
 * The record keeps the built-in text, so a conversation opened after the role
 * is turned off reads that text again. `crewRole.test.ts` fails when a
 * built-in text no longer holds what is replaced here.
 */
export function inRoleWords<Text extends string | undefined>(
  task: Pick<TaskRuntime, "crewRole"> | undefined,
  text: Text,
): Text | string {
  return text && task?.crewRole ? roleBriefWords(text) : text;
}
