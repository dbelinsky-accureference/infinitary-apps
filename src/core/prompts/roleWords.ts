import { crewRoleServes } from "../axi/crewRoleMode";
import type { BoundTool } from "../session/tools";
import { ANSWER_CARD_AUTHORING, ANSWER_HANDOFF, BASIS_HANDOFF } from "./cardContract";
import { ROLE_BUILDER_WORDS, ROLE_PLAN_WORDS } from "./roleMechanics";

/** The reviewer's exception to every sentence that narrows its read to a difference. */
// i18n-exempt: served to the crewmate's model, never shown to a person
const WHOLE_CHANGE =
  "Read the whole change again, every path in the checklist included, when that version is not a reliable baseline: its history was squashed or rewritten, or its base cannot be verified. This holds even where a handoff asks for the difference only.";

/** Each built-in text that says how to work, and what stands there beside a crew role. */
// i18n-exempt: served to the crewmate's model, never shown to a person
const ROLE_WORDS: readonly (readonly [built: string | RegExp, role: string])[] = [
  [`Previews and plans: ${ANSWER_CARD_AUTHORING} ${ANSWER_HANDOFF}`, ROLE_PLAN_WORDS],
  [`Building on an answer: ${BASIS_HANDOFF}`, ROLE_BUILDER_WORDS],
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
  ["follow your delivery guidance before", "follow your role before"],
  ["these facts and your delivery guidance", "these facts and your role"],
  ["from your delivery guidance, not a host count", "from your role, not a host count"],
  ["is the care guidance's and the first mate's", "is your role's and the first mate's"],
  [", as your care guidance says.", "."],
  [
    "ticked for a part with a review;",
    "never ticked for the captain, with a part's review beside it;",
  ],
];

/**
 * Text the app wrote, in the words that stand beside a crew role. Never for
 * text that also holds a person's words, a report, a path or any other
 * evidence: a sentence quoted there would change with it.
 */
export function roleWords(host: string): string {
  return ROLE_WORDS.reduce((words, [built, role]) => words.replaceAll(built, role), host);
}

/** `roleWords` where the conversation reading `host` was opened under a crew role (`withCrewRole`). */
export function crewWords(host: string): string {
  return crewRoleServes() ? roleWords(host) : host;
}

type DescribedTool = Pick<BoundTool, "description" | "parameters">;

/** A crewmate's tools as a role's conversation reads them: only their descriptions differ. */
export function roleTools<Tool extends DescribedTool>(tools: readonly Tool[]): Tool[] {
  const worded = <Described extends object>(entry: Described): Described =>
    "description" in entry && typeof entry.description === "string"
      ? { ...entry, description: roleWords(entry.description) }
      : entry;
  return tools.map((tool) => {
    const fields = Object.entries(tool.parameters.properties).map(([name, field]) => [
      name,
      worded(field),
    ]);
    const parameters = { ...tool.parameters, properties: Object.fromEntries(fields) };
    return worded({ ...tool, parameters });
  });
}
