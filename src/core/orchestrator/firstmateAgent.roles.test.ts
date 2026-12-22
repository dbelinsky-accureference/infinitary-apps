import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fakeClockEachTest, setup, tick } from "../../../tests/helpers/firstmateHarness";
import { MAIN_SESSION, writeRoleRunbook, writeRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  buildFirstmateRailsPrompt,
  buildFirstmateSystemPrompt,
  toolFingerprints,
  toolsFingerprint,
} from "../pi/piResources";
import { GUIDE_READ } from "../prompts/firstmateGuides";
import { Runbooks } from "../runbooks/runbooks";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): on
// one running first mate, a role switched on, edited (mid-turn too), failing, repaired and
// switched off reaches the seat at the next idle turn, its prompt prefix changing only there.

const EDITED = `${MAIN_SESSION}\n\nName the review round in every report.`;

/** One running first mate beside a personal runbook folder holding Forge's first mate role, off. */
function running() {
  const personal = join(scratchDir("inf-fm-roles-"), "runbooks");
  mkdirSync(personal, { recursive: true });
  const books = new Runbooks(
    join(__dirname, "../../../resources/runbooks"),
    new SettingsStore(openInMemoryDatabase()),
    () => [],
    personal,
  );
  const { agent, session, specs } = setup({ runbooks: books });
  const role = join(
    writeRoleRunbook(personal, "forge", { firstmate: MAIN_SESSION }),
    "roles/main.md",
  );
  const turn = async (text: string) => {
    await agent.converse(text);
    session.emitTurnEnd("Noted.");
    session.resolveNextPrompt();
    await tick();
  };
  return { personal, books, agent, session, specs, role, turn };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe('a first mate role on one running first mate (docs/runbooks.md, "Roles")', () => {
  it("switches the prompt and the served role at idle turns only, and serves the built-ins byte for byte once it is off", async () => {
    const { books, agent, session, specs, role, turn } = running();
    const base = () => specs.at(-1)?.instructions.base;
    const served = () => session.served.at(-1)?.text ?? "";

    // Added, the role starts off: the built-in prompt and the built-in served text.
    await turn("first");
    const builtin = session.served.at(-1);
    expect(specs).toHaveLength(1);
    expect(base()).toBe(buildFirstmateSystemPrompt("pi"));
    expect(builtin?.text).not.toContain(MAIN_SESSION);

    // Switched on: the next turn opens the seat again on the rails, with the role served.
    books.set("forge", true);
    await turn("second");
    expect(specs).toHaveLength(2);
    expect(base()).toBe(buildFirstmateRailsPrompt("pi"));
    expect(served().startsWith(MAIN_SESSION)).toBe(true);

    // Edited mid-turn: the turn keeps the role it was served, and the next turn serves the edit
    // on the same seat.
    await agent.converse("third");
    const before = session.served.length;
    writeFileSync(role, EDITED);
    await agent.converse("while it works");
    expect(session.served).toHaveLength(before);
    expect(served().startsWith(MAIN_SESSION)).toBe(true);
    expect(served()).not.toContain(EDITED);
    session.emitTurnEnd("Noted.");
    session.resolveNextPrompt();
    await tick();
    await turn("fourth");
    expect(served().startsWith(EDITED)).toBe(true);
    expect(specs).toHaveLength(2);

    // Unreadable: the built-in rules serve, with the reason said once in the served text.
    writeFileSync(role, "Plan first.\u0001");
    await turn("fifth");
    expect(specs).toHaveLength(3);
    expect(base()).toBe(buildFirstmateSystemPrompt("pi"));
    expect(served()).not.toContain(MAIN_SESSION);
    expect(served()).toContain(
      "The roles of the runbook Forge are not served (The first mate role roles/main.md holds control characters.), so your built-in rules serve until it is repaired or turned off.",
    );

    // Repaired: the rails and the role again.
    writeFileSync(role, EDITED);
    await turn("sixth");
    expect(specs).toHaveLength(4);
    expect(base()).toBe(buildFirstmateRailsPrompt("pi"));
    expect(served().startsWith(EDITED)).toBe(true);

    // Switched off: the built-in prompt and the very text served before it was on.
    books.set("forge", false);
    await turn("seventh");
    expect(specs).toHaveLength(5);
    expect(base()).toBe(buildFirstmateSystemPrompt("pi"));
    expect(session.served.at(-1)).toEqual(builtin);
  });

  it("records the prompt it serves and the same tools, and answers guide reads by the running turn's prompt", async () => {
    const { personal, books, agent, session, specs, role, turn } = running();
    const playbook = "# Forge playbook\n\nStart one crewmate per part of the plan.";
    writeRunbook(
      personal,
      "forge",
      { roles: { firstmate: "roles/main.md" }, firstmate: "playbook.md" },
      { "roles/main.md": MAIN_SESSION, "playbook.md": playbook },
    );
    const stamp = () => {
      const shape = specs.at(-1)?.shape;
      return shape?.turns === "rolling" ? shape.record?.stamp : undefined;
    };
    /** The tools the seat now open binds, as its stamp should record them. */
    const bound = () => {
      const tools = specs.at(-1)?.tools ?? [];
      return { toolsSha: toolsFingerprint(tools), tools: toolFingerprints(tools) };
    };
    /** The first mate's own read of a guide, on the seat now open. */
    const guide = async (name: string) => {
      const state = specs.at(-1)?.tools.find((tool) => tool.name === "app_state");
      if (!state) throw new Error("Missing app_state");
      return (await state.run({ read: GUIDE_READ, args: { name } })).text;
    };
    const workflows = () => guide("sequences");
    const refused = /could not answer: No runbook guide "sequences" is on\./;
    const own = async () => {
      const text = await guide("forge");
      return text.includes("could not answer") ? text : JSON.parse(text).value.text;
    };
    const ownRefused = /could not answer: No runbook guide "forge" is on\./;

    await turn("first");
    const builtin = stamp();
    expect(builtin?.promptSha).toBe(sha256(buildFirstmateSystemPrompt("pi")));
    expect(specs.at(-1)?.tools.length).toBeGreaterThan(0);
    expect(builtin).toMatchObject(bound());
    expect(await workflows()).toMatch(/"text":"# Common workflows/);

    // Switched on between turns: the seat still runs the built-in prompt until the next turn.
    books.set("forge", true);
    expect(await workflows()).toMatch(/"text":"# Common workflows/);
    expect(await own()).toMatch(ownRefused);
    await turn("second");
    const rails = stamp();
    expect(rails?.promptSha).toBe(sha256(buildFirstmateRailsPrompt("pi")));
    expect(rails).toMatchObject(bound());
    expect(rails?.toolsSha).toBe(builtin?.toolsSha);
    expect(rails?.tools).toEqual(builtin?.tools);
    expect(await workflows()).toMatch(refused);
    expect(await own()).toBe(playbook);
    const servedRole = session.served.at(-1);
    expect(servedRole?.sha).toBe(sha256(servedRole?.text ?? ""));

    // Edited: the same seat and prompt, a new served text and its sha.
    writeFileSync(role, EDITED);
    await turn("third");
    expect(specs).toHaveLength(2);
    const edited = session.served.at(-1);
    expect(edited?.text.startsWith(EDITED)).toBe(true);
    expect(edited?.sha).toBe(sha256(edited?.text ?? ""));
    expect(edited?.sha).not.toBe(servedRole?.sha);

    // Switched off inside a turn: that turn's reads keep the role's answer.
    await agent.converse("fourth");
    books.set("forge", false);
    expect(await workflows()).toMatch(refused);
    expect(await own()).toBe(playbook);
    session.emitTurnEnd("Noted.");
    session.resolveNextPrompt();
    await tick();
    await turn("fifth");
    expect(stamp()).toEqual(builtin);
    expect(await workflows()).toMatch(/"text":"# Common workflows/);
    expect(await own()).toMatch(ownRefused);
  });
});
