import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withAppToolWords } from "../axi/appToolWords";
import { BUILDER_HANDOFF_WORDS, PLAN_AND_PREVIEW_WORDS } from "../orchestrator/intentBrief";
import {
  buildCrewmateSystemPrompt,
  buildFirstmateSystemPrompt,
  FIRSTMATE_PROMPT_CORE,
} from "../pi/piResources";
import { CARD_REPLY, FIRSTMATE_CARD_AUTHORING, FIRSTMATE_HANDOFF } from "./cardContract";
import { FIRSTMATE_GUIDES } from "./firstmateGuides";
import { FLEET_WORK } from "./fleetWork";
import { firstmateGuideText, GUIDE_CLASS, ROLE_GUIDES } from "./roleGuides";
import {
  crewRoleMechanics,
  ROLE_BUILDER_WORDS,
  ROLE_PLAN_WORDS,
  ROLE_VALIDATION_SKILL,
} from "./roleMechanics";

const runbook = (path: string) =>
  readFileSync(join(import.meta.dirname, "../../../resources/runbooks", path), "utf8");

/** Each upstream text the fork's mechanics were drawn from, and which of our texts to read again. */
const DRAWN_FROM: [ours: string, upstream: string, text: string, sha: string][] = [
  ["FIRSTMATE_ROLE_MECHANICS", "FIRSTMATE_PROMPT_CORE", FIRSTMATE_PROMPT_CORE, "ed2bf7b501cb3a97"],
  ["FIRSTMATE_ROLE_MECHANICS", "FLEET_WORK", FLEET_WORK, "376bccba7d7ff386"],
  ["CARD_FRAME", "FIRSTMATE_CARD_AUTHORING", FIRSTMATE_CARD_AUTHORING, "320f3b7fda8cd06f"],
  ["cardReplies", "CARD_REPLY", CARD_REPLY, "c43a3465b7400b62"],
  ["APPROVED_PIECES", "FIRSTMATE_HANDOFF", FIRSTMATE_HANDOFF, "11662219f8ceee6a"],
  [
    "crewRoleMechanics",
    "buildCrewmateSystemPrompt",
    buildCrewmateSystemPrompt(),
    "8683d9f25e8f8bf4",
  ],
  ["ROLE_PLAN_WORDS", "PLAN_AND_PREVIEW_WORDS", PLAN_AND_PREVIEW_WORDS, "c3d27dcc13c1b8be"],
  ["ROLE_BUILDER_WORDS", "BUILDER_HANDOFF_WORDS", BUILDER_HANDOFF_WORDS, "d443f5bc9862abb7"],
  ["ROLE_GUIDES.plans", "the plans guide", FIRSTMATE_GUIDES.plans, "8105e8837b74e23b"],
  [
    "ROLE_GUIDES.follow-ups",
    "the follow-ups guide",
    FIRSTMATE_GUIDES["follow-ups"],
    "0ec9546dbcabafd3",
  ],
  ["ROLE_GUIDES.tradeoffs", "the tradeoffs guide", FIRSTMATE_GUIDES.tradeoffs, "010fd816ab6f7bef"],
  ["ROLE_GUIDES.figures", "the figures guide", FIRSTMATE_GUIDES.figures, "8f081f7a9c560cc9"],
  ["ROLE_GUIDES.delivery", "the delivery guide", FIRSTMATE_GUIDES.delivery, "c0028d8eadc5d7f9"],
  ...(
    [
      ["FIRSTMATE_ROLE_MECHANICS", "sequences/guide.md", "7ca26cccc523fcca"],
      ["FIRSTMATE_ROLE_MECHANICS", "care/guide.md", "681045f5004fb44a"],
      ["crewRoleMechanics", "care/default.json", "e47229a30a598ee4"],
      ["crewRoleMechanics", "care/careful.json", "be05aa18af956a35"],
      ["ROLE_VALIDATION_SKILL", "care/skills/careful-change/SKILL.md", "5c5995e83d763e65"],
      ["pullRequests", "delivery/crew.md", "aafe84e76f19f66b"],
      ["FIRSTMATE_ROLE_MECHANICS", "naming/guide.md", "e788fc46f284d981"],
      ["crewRoleMechanics", "testing/crew.md", "e3b455a75e07c792"],
      ["FIRSTMATE_ROLE_MECHANICS", "outside-work-items/guide.md", "263437991e8fb740"],
    ] as const
  ).map(([ours, path, read]): [string, string, string, string] => [
    ours,
    path,
    runbook(path),
    read,
  ]),
];

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

describe("the texts a role is served in place of upstream's", () => {
  it.each(DRAWN_FROM)("%s was last read against %s as it stands", (ours, upstream, text, read) => {
    expect(
      sha(text),
      `${upstream} changed: read it again, bring ${ours} up to date with what the app does, then pin its new hash.`,
    ).toBe(read);
  });

  it("classes every built-in guide and rewrites each one that carries judgment", () => {
    expect(Object.keys(GUIDE_CLASS).sort()).toEqual(Object.keys(FIRSTMATE_GUIDES).sort());
    const judgment = Object.entries(GUIDE_CLASS).filter(([, kind]) => kind === "judgment");
    expect(Object.keys(ROLE_GUIDES).sort()).toEqual(judgment.map(([name]) => name).sort());
  });
});

const ROLE = "Synthetic role: keep a tidy log.";
const BACKENDS = ["pi", "claude", "antigravity"] as const;

function crewPrompt(backend: (typeof BACKENDS)[number], delivery: "none" | "direct-pr"): string {
  const procedure = { delivery, rigor: "reviewed" } as const;
  type Args = Parameters<typeof buildCrewmateSystemPrompt>;
  const args: unknown[] = Array(20).fill(undefined);
  Object.assign(args, { 0: backend, 4: procedure, 9: "Synthetic section.", 19: ROLE });
  return buildCrewmateSystemPrompt(...(args as Args));
}

/** Every text of this file's owners a seat with a role can read, in both ways its tools are named. */
const served: [string, string][] = (["tools", "commands"] as const).flatMap((mode) =>
  withAppToolWords(mode, (): [string, string][] => [
    ...BACKENDS.flatMap((backend): [string, string][] => [
      [
        `first mate on ${backend}, ${mode}`,
        buildFirstmateSystemPrompt(
          backend,
          mode === "commands" ? "Synthetic commands." : undefined,
          true,
        ),
      ],
      [`crewmate on ${backend}, ${mode}`, crewPrompt(backend, "direct-pr")],
    ]),
    ...Object.keys(ROLE_GUIDES).map((name): [string, string] => [
      `${name} guide, ${mode}`,
      firstmateGuideText(name as keyof typeof ROLE_GUIDES, true),
    ]),
    ["plan words", ROLE_PLAN_WORDS],
    ["builder words", ROLE_BUILDER_WORDS],
    ["validation skill", ROLE_VALIDATION_SKILL],
  ]),
);

/** The built-in rules that contradict a role (issue #14, "The four contradictions"). */
const CONTRADICTIONS = [
  /Acceptance queues approved plan pieces/,
  /files every piece the plan names/,
  /ticks it and marks it recommended/,
  /through the careful-change skill/,
  /Open the careful-change skill/,
  /Do not report styling/,
  /generic advice like "add more tests"/,
];

describe("a prompt a role serves", () => {
  it.each(served)("holds no built-in rule that contradicts the role: %s", (_name, text) => {
    for (const rule of CONTRADICTIONS) expect(text).not.toMatch(rule);
  });

  it("finds each of those rules in the built-in texts it searches for them", () => {
    const review = readFileSync(
      join(import.meta.dirname, "../orchestrator/reviewBrief.ts"),
      "utf8",
    );
    const builtIn = [...DRAWN_FROM.map(([, , text]) => text), review].join("\n");
    for (const rule of CONTRADICTIONS) expect(builtIn).toMatch(rule);
  });

  it("gives a crewmate the mechanics, then its role, then the runbook text, then the app's notes", () => {
    const prompt = crewPrompt("claude", "direct-pr");
    const order = [
      "YOUR TASK",
      "PULL REQUESTS, CHECKS AND THE MERGE CARD",
      ROLE,
      "Synthetic section.",
      "You run inside Infinitary",
    ].map((part) => prompt.indexOf(part));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
    expect(prompt).not.toContain(FLEET_WORK);
  });

  it("leaves the pull request mechanics out for work that opens none", () => {
    expect(crewPrompt("pi", "none")).not.toContain("PULL REQUESTS");
    expect(crewRoleMechanics({ projectSkills: "", noPushTo: "", pullRequest: true })).toContain(
      "PULL REQUESTS",
    );
  });

  it("names the first mate's tools as commands where they are commands", () => {
    const prompt = buildFirstmateSystemPrompt("claude", "Synthetic commands.", true);
    expect(prompt).not.toMatch(/\bemit_card\b|\bspawn_crewmate\b|\bsettle_task\b/);
    expect(prompt).toContain("Synthetic commands.");
  });
});
