import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILDER_HANDOFF_WORDS, PLAN_AND_PREVIEW_WORDS } from "../orchestrator/intentBrief";
import { buildCrewmateSystemPrompt, FIRSTMATE_PROMPT_CORE } from "../pi/piResources";
import { CARD_REPLY, FIRSTMATE_CARD_AUTHORING, FIRSTMATE_HANDOFF } from "./cardContract";
import { FIRSTMATE_GUIDES } from "./firstmateGuides";
import { FLEET_WORK } from "./fleetWork";
import { GUIDE_CLASS, ROLE_GUIDES } from "./roleGuides";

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
