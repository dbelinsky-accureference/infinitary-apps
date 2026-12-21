import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { SUBAGENT, writeRoleRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FLEET_WORK } from "../prompts/fleetWork";
import { Runbooks } from "../runbooks/runbooks";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { seedProject } from "../workspace/seedProject";

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): a
// crew role reaches each crew conversation as it opens, in place of the built-in rules.

fakeCrewTimersEachTest();

describe('a crew role at a conversation\'s opening (docs/runbooks.md, "Roles")', () => {
  it("serves the role to a conversation opened after it is turned on, and the built-in rules to one opened before", async () => {
    const personal = join(scratchDir("inf-crew-roles-"), "runbooks");
    mkdirSync(personal, { recursive: true });
    writeRoleRunbook(personal, "forge", { crew: SUBAGENT });
    const runbooks = new Runbooks(
      join(process.cwd(), "resources/runbooks"),
      new SettingsStore(openInMemoryDatabase()),
      () => [],
      personal,
    );
    const crewmate = fakeCrewmate();
    const h = setup(crewmate, { runbooks });
    seedProject(h.db, {
      id: "meterlab",
      name: "Meterlab",
      path: scratchDir("inf-crew-roles-project-"),
      origin: "https://github.com/octo/meterlab.git",
      delivery: "direct-pr",
    });
    const commission = (title: string) =>
      h.supervisor.intake.commission({
        title,
        intent: intentOf("a saved meter reading loses its unit"),
        repoId: "meterlab",
        shape: { kind: "fix" },
      });

    await commission("Load saved readings whole");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(1));
    runbooks.set("forge", true);
    await commission("Keep the unit on export");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));

    const [before, after] = h.sessionSpecs.map((spec) => spec.instructions.base);
    expect(before).toContain(FLEET_WORK);
    expect(before).not.toContain(SUBAGENT);
    expect(after).toContain(SUBAGENT);
    expect(after).not.toContain(FLEET_WORK);
    expect(h.specs.map((spec) => spec.role)).toEqual([undefined, SUBAGENT]);
  });
});
