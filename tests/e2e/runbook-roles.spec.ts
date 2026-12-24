import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FIRSTMATE_PROMPT_CORE } from "../../src/core/pi/piResources";
import { FIRSTMATE_ROLE, writeRoleRunbook } from "../helpers/roleRunbook";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { APP_CATALOG_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { servedInstructions } from "./providerRequest";
import { settingRow } from "./settings";
import { pressKey } from "./windowKeys";

// Intent: issue #14, section 1. By keyboard in Settings, a role runbook starts off, serves the
// first mate from its next turn with no restart, gives way to the next one turned on, and keeps
// its switch when its file disappears, while the built-in text serves again.
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture argument before testInfo.
test("turn a runbook's role on, swap it, lose its file and turn it off", async ({}, testInfo) => {
  const { page, app, close, mockProvider, userDataDir } = await launchApp({
    withMockProvider: true,
  });
  /** What the first mate's newest request was served, after one harmless ask. */
  const servedNow = async (): Promise<string> => {
    const value = { id: "sequences", enabled: true };
    await askFirstmate(
      page,
      APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action: "runbook", value }),
    );
    const own = (mockProvider?.requestBodies() ?? [])
      .map(servedInstructions)
      .filter((text) => text.includes("You are the first mate aboard Infinitary"));
    return own.at(-1) ?? "";
  };
  const openRunbooks = async () => {
    await pressKey(page.getByRole("button", { name: "Settings", exact: true }), "Enter");
    await pressKey(page.getByRole("tab", { name: "Runbooks", exact: true }), "Enter");
  };
  const row = (id: string) => settingRow(page, `runbook-${id}`);
  const isOn = (id: string, on: boolean) =>
    expect(row(id).getByRole("switch")).toHaveAttribute("aria-checked", String(on));
  try {
    const folder = join(userDataDir, "fleet/personal/runbooks");
    mkdirSync(folder, { recursive: true });
    const secondRole = "# Second session\n\nAnswer in one line.";
    writeRoleRunbook(folder, "method");
    const second = writeRoleRunbook(folder, "second", { firstmate: secondRole });
    await resizeWindow(app, page, { width: 1280, height: 900 });

    expect(await servedNow()).toContain(FIRSTMATE_PROMPT_CORE);
    await openRunbooks();
    await isOn("method", false);
    await isOn("second", false);
    await pressKey(row("method").getByRole("switch"), "Space");
    await isOn("method", true);
    await page.keyboard.press("Escape");
    const withRole = await servedNow();
    expect(withRole).toContain(FIRSTMATE_ROLE);
    expect(withRole).not.toContain(FIRSTMATE_PROMPT_CORE);

    await openRunbooks();
    await pressKey(row("second").getByRole("switch"), "Space");
    await isOn("second", true);
    await isOn("method", false);
    await page.keyboard.press("Escape");
    const swapped = await servedNow();
    expect(swapped).toContain(secondRole);
    expect(swapped).not.toContain(FIRSTMATE_ROLE);

    rmSync(join(second, "main.md"));
    const fallen = await servedNow();
    expect(fallen).toContain(FIRSTMATE_PROMPT_CORE);
    expect(fallen).toContain("Method second");
    await openRunbooks();
    await isOn("second", true);
    await expect(row("second")).toContainText("main.md");
    await regionShot(
      page.locator('[data-runbooks-group="yours"]'),
      testInfo.outputPath("role-file-missing.png"),
    );
    await pressKey(row("second").getByRole("switch"), "Space");
    await expect(row("second").getByRole("switch")).toHaveCount(0);
    await expect(row("second")).toContainText("main.md");
  } finally {
    await close();
  }
});
