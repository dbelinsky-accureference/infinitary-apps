import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUBAGENT } from "../../../tests/helpers/roleRunbook";
import {
  CARD_MECHANICS,
  CREWMATE_CARD_AUTHORING,
  CREWMATE_HANDOFF,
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

/**
 * Every `data-inf-` attribute the card frame's bridge, the form and question
 * readers and the card lint read, from their own source: what a body can
 * carry that the app acts on, whichever served text names it.
 */
function consumedAttributes(): Set<string> {
  const repo = join(__dirname, "../../..");
  const plugins = join(repo, "src/shared/plugins");
  const files = [
    ...readdirSync(plugins)
      .filter((name) => /^frame[A-Za-z]*\.ts$/.test(name))
      .map((name) => join(plugins, name)),
    ...[
      "src/shared/cardQuestions.ts",
      "src/shared/cardAnswers.ts",
      "src/shared/tradeoffChart.ts",
      "src/shared/wordingMarks.ts",
      "src/shared/cardPictures.ts",
      "src/shared/cardBodyMarkup.ts",
      "src/core/pi/cardLint.ts",
      "src/core/pi/cardImages.ts",
    ].map((file) => join(repo, file)),
  ];
  return new Set(
    files.flatMap(
      (file) => readFileSync(file, "utf8").match(/\bdata-inf-[a-z]+(?:-[a-z]+)*/g) ?? [],
    ),
  );
}

/**
 * The attributes those readers find only where the app wrote them itself: the
 * bridge's own marks on a drawn chart, picture, player, link or form, and the
 * host's own cards and strips. A body never carries one for the app to act on.
 */
const HOST_DRAWN = new Set([
  // The tradeoff chart the bridge draws from a body's table.
  ...[
    "axis",
    "cell",
    "chart",
    "charted",
    "current",
    "default",
    "dot",
    "focused",
    "grid",
    "pick",
    "picked",
    "plane",
    "recommended",
    "ring",
    "shape",
    "table",
    "words",
    "x",
    "y",
  ].map((part) => `data-inf-tradeoff-${part}`),
  // Its tags on a body's options and selects.
  "data-inf-as-built",
  "data-inf-recommendation",
  "data-inf-current-label",
  "data-inf-default-label",
  "data-inf-recommended-label",
  "data-inf-default-ring",
  "data-inf-write-in-field",
  // Its players, pictures and full-screen state.
  "data-inf-demo-duration",
  "data-inf-demo-play",
  "data-inf-demo-ready",
  "data-inf-demo-sound",
  "data-inf-sound-duration",
  "data-inf-sound-play",
  "data-inf-sound-ready",
  "data-inf-picture",
  "data-inf-theme",
  "data-inf-stage-still",
  "data-inf-expanded",
  "data-inf-maximized",
  "data-inf-inset",
  "data-inf-held",
  // Its links, keys and the revision marks it lays over a body.
  "data-inf-address",
  "data-inf-entry",
  "data-inf-key",
  "data-inf-key-part",
  "data-inf-lit",
  "data-inf-standing",
  "data-inf-changed",
  "data-inf-bar",
  "data-inf-bars",
  "data-inf-target",
  "data-inf-revision-highlight",
  "data-inf-revision-offer",
  "data-inf-wording-side",
  "data-inf-cursor",
  "data-inf-visual-caret",
  "data-inf-point-lit",
  "data-inf-point-queued",
  // The host's own cards: a run card's log and verdict, a plan card's part rows.
  "data-inf-log",
  "data-inf-log-bytes",
  "data-inf-disclosure",
  "data-inf-plan-part",
]);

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

  // Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): under
  // a role each seat keeps how the app works, so the rails name every attribute the app acts on in
  // a body, read off its readers rather than off the built-in prompt.
  it("names every card attribute the card frame, its form and the card lint read from a body", () => {
    const consumed = consumedAttributes();
    for (const name of [
      "data-inf-write-in",
      "data-inf-expand",
      "data-inf-task",
      "data-inf-check-all",
      "data-inf-tradeoff-chart",
    ])
      expect(consumed).toContain(name);
    expect([...HOST_DRAWN].filter((name) => !consumed.has(name))).toEqual([]);
    const authored = [...consumed].filter((name) => !HOST_DRAWN.has(name));
    // emit_card's description serves with every role, so its words count as served.
    const crew = cardNames(`${crewPrompt("claude", undefined, SUBAGENT)}\n${CARD_MECHANICS}`);
    const firstmate = cardNames(`${FIRSTMATE_RAILS}\n${CARD_MECHANICS}`);
    expect(authored.filter((name) => !crew.has(name))).toEqual([]);
    // The first mate's cards are static and never a change's story, built-in rules or not.
    const crewCards = ["data-inf-demo", "data-inf-sound", "data-inf-new", "data-inf-no-picture"];
    const builtin = cardNames(`${buildFirstmateSystemPrompt("claude")}\n${CARD_MECHANICS}`);
    expect(crewCards.filter((name) => builtin.has(name))).toEqual([]);
    expect(authored.filter((name) => !crewCards.includes(name) && !firstmate.has(name))).toEqual(
      [],
    );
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

  // Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): a
  // role decides the seat's voice, so the rails keep where a reply goes and what the host does
  // with it, and leave how a reply reads to the role.
  it("keeps the reply rule's mechanics and leaves its voice to the role", () => {
    for (const rails of [FIRSTMATE_RAILS, crewPrompt("pi", undefined, SUBAGENT)]) {
      expect(rails).toContain("An answer to words under a card goes in that card's thread.");
      expect(rails).toContain("A reply never moves its card from its thread.");
      expect(rails).toContain(
        "Replies resolve nothing but signs_off and settles; buttons stay: a reply is not a closing choice and does not authorize merging; never close merely for a reply.",
      );
      expect(rails).not.toContain("in one to three sentences");
      expect(rails).not.toContain("which the card's body never repeats");
    }
  });

  it("keeps a tradeoff chart's structure and leaves its headings' wording to the role", () => {
    const tradeoffs = firstmateGuideText("tradeoffs", true)?.text ?? "";
    for (const served of [
      `${FIRSTMATE_RAILS}\n${tradeoffs}`,
      crewPrompt("pi", undefined, SUBAGENT),
    ]) {
      expect(served).toContain("<table data-inf-tradeoff>");
      expect(served).toContain(
        "Each heading names a quality wanted more of, so high is better on every row.",
      );
      expect(served).not.toContain("a dozen words at most");
    }
  });
});
