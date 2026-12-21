import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAIN_SESSION, SUBAGENT } from "../../../tests/helpers/roleRunbook";
import {
  CREWMATE_CARD_AUTHORING,
  CREWMATE_HANDOFF,
  cardReply,
  FIRSTMATE_CARD_AUTHORING,
  FIRSTMATE_HANDOFF,
} from "../prompts/cardContract";
import {
  FIRSTMATE_GUIDES,
  firstmateGuideNames,
  firstmateGuideText,
} from "../prompts/firstmateGuides";
import { FLEET_WORK } from "../prompts/fleetWork";
import { PUBLIC_WRITING } from "../prompts/publicWriting";
import { FIRSTMATE_RAILS } from "../prompts/roleRails";
import { deliveryGuide } from "../runbooks/fallback.generated";
import {
  buildCrewmateSystemPrompt,
  buildFirstmateRailsPrompt,
  buildFirstmateSystemPrompt,
  CREWMATE_TEST_DEFAULT,
  type CrewmateBackend,
  type CrewmateProcedureFacts,
  careGuideFor,
  crewmateBackendNote,
  FIRSTMATE_PERSONA,
  FIRSTMATE_PROMPT_CORE,
  firstmatePromptSha,
} from "./piResources";

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): under
// a role each seat keeps how the app works and loses the built-in judgment texts, and without
// one its prompt is the built-in one.

const RUNBOOK_TEXT = "Use the release checklist before every tag.\n\nRunbook resources: 0a1b2c.";
const KINDS: (CrewmateProcedureFacts | undefined)[] = [
  undefined,
  { delivery: "direct-pr", rigor: "reviewed" },
  { delivery: "local-only", rigor: "quick" },
  { delivery: "none", rigor: "none" },
];
const BACKENDS: (CrewmateBackend | undefined)[] = [undefined, "pi", "claude"];

/** A crewmate's prompt with realistic facts, a selected runbook's text, and `role` when given. */
function crewPrompt(
  backend: CrewmateBackend | undefined,
  procedure: CrewmateProcedureFacts | undefined,
  role?: string,
): string {
  return buildCrewmateSystemPrompt(
    backend,
    "/Users/person/Library/Application Support/infinitary/work/tasks/12345678/evidence",
    "/Users/person/Library/Application Support/infinitary/work/tasks/12345678/card-bodies",
    "America/Los_Angeles (UTC-08:00)",
    true,
    procedure,
    undefined,
    undefined,
    undefined,
    undefined,
    RUNBOOK_TEXT,
    undefined,
    undefined,
    { name: "English (en)" },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    role,
  );
}

/** The card attributes and classes a served text names, such as `data-inf-recommended` and `inf-mono`. */
function cardNames(text: string): Set<string> {
  return new Set(text.match(/\bdata-inf-[a-z-]+|\binf-[a-z]+(?:-[a-z]+)*\b|\binf\.[a-z]+/g) ?? []);
}

describe("a crew role's prompt", () => {
  for (const backend of BACKENDS)
    for (const procedure of KINDS) {
      const label = `${backend ?? "unplaced"} ${procedure ? `${procedure.delivery}/${procedure.rigor}` : "unknown"}`;
      it(`serves the rails, then the role, then the selected runbooks and the session's facts, and no built-in judgment: ${label}`, () => {
        const prompt = crewPrompt(backend, procedure, SUBAGENT);
        const rails = prompt.indexOf("A runbook's role, served after these instructions,");
        const role = prompt.indexOf(SUBAGENT);
        const runbooks = prompt.indexOf(RUNBOOK_TEXT);
        const language = prompt.indexOf("English (en)");
        expect(rails).toBeGreaterThan(-1);
        expect(rails).toBeLessThan(role);
        expect(role).toBeLessThan(runbooks);
        expect(runbooks).toBeLessThan(language);
        if (backend) expect(prompt).toContain(crewmateBackendNote(backend));
        for (const builtin of [
          FLEET_WORK,
          PUBLIC_WRITING,
          CREWMATE_TEST_DEFAULT,
          deliveryGuide.trim(),
          ...careGuideFor(procedure),
          CREWMATE_CARD_AUTHORING,
        ])
          expect(prompt).not.toContain(builtin);
        // The crew's hand-over is card fields and merge consent alone, so the rails keep it whole.
        expect(prompt).toContain(CREWMATE_HANDOFF);
      });
    }

  it("names every card attribute and class the built-in crew prompt names", () => {
    const builtin = cardNames(crewPrompt("claude", undefined));
    const role = cardNames(crewPrompt("claude", undefined, SUBAGENT));
    for (const name of ["data-inf-recommended", "data-inf-write-in", "inf-mono", "inf.action"])
      expect(builtin).toContain(name);
    expect([...builtin].filter((name) => !role.has(name))).toEqual([]);
  });

  it("serves the built-in prompt without a role", () => {
    for (const procedure of KINDS)
      expect(crewPrompt("pi", procedure, undefined)).toBe(crewPrompt("pi", procedure));
    expect(crewPrompt("pi", undefined)).toContain(FLEET_WORK);
  });
});

describe("a first mate role's prompt", () => {
  for (const backend of [undefined, "pi", "claude", "antigravity"] as const)
    it(`is the persona line, the rails and the tool-name rule its backend needs: ${backend ?? "unplaced"}`, () => {
      const builtin = buildFirstmateSystemPrompt(backend);
      // The built-in prompt without a backend carries no tool-name rule, so what follows it is the rule.
      const rule = builtin.slice(buildFirstmateSystemPrompt().length);
      const rails = buildFirstmateRailsPrompt(backend);
      expect(rails).toBe(`${FIRSTMATE_PERSONA}.\n\n${FIRSTMATE_RAILS}${rule}`);
      for (const text of [
        FIRSTMATE_PROMPT_CORE,
        FLEET_WORK,
        FIRSTMATE_CARD_AUTHORING,
        FIRSTMATE_HANDOFF,
      ])
        expect(rails).not.toContain(text);
      expect(firstmatePromptSha(backend, "rails")).toBe(
        createHash("sha256").update(rails).digest("hex"),
      );
      expect(firstmatePromptSha(backend, "rails")).not.toBe(firstmatePromptSha(backend));
    });

  it("names every card attribute and class the built-in prompt and guides name, in the rails or a guide it reads", () => {
    const guides = Object.values(FIRSTMATE_GUIDES).join("\n");
    const builtin = cardNames(`${buildFirstmateSystemPrompt("claude")}\n${guides}`);
    const served = cardNames(
      [
        buildFirstmateRailsPrompt("claude"),
        ...firstmateGuideNames(true).map((name) => firstmateGuideText(name, true)?.text),
      ].join("\n"),
    );
    for (const name of ["data-inf-tradeoff", "data-inf-recommended", "inf-mono", "inf.action"])
      expect(builtin).toContain(name);
    expect([...builtin].filter((name) => !served.has(name))).toEqual([]);
  });

  it("keeps the reply rule whole", () => {
    expect(FIRSTMATE_RAILS).toContain(cardReply("tools"));
  });
});
