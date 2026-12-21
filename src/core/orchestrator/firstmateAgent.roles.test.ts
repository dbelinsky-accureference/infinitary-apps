import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fakeClockEachTest, setup, tick } from "../../../tests/helpers/firstmateHarness";
import { MAIN_SESSION, writeRoleRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { buildFirstmateRailsPrompt, buildFirstmateSystemPrompt } from "../pi/piResources";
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

describe('a first mate role on one running first mate (docs/runbooks.md, "Roles")', () => {
  it("switches the prompt and the served role at idle turns only, and serves the built-ins byte for byte once it is off", async () => {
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
});
