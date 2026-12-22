import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { GateRecord } from "@shared/actionGate";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import {
  type RequiredMark,
  requiredAsk,
  requiredHookAnswers,
  requiredResults,
} from "./scenarios/requiredHookAnswers";
import { settingRow, settingsSection } from "./settings";
import { pressWindowKey } from "./windowKeys";

/**
 * Issue #15, phase 1: while the organization's `requireHookAnswers` holds on
 * this computer, a Pi crewmate's shell command runs only after a clean
 * answer from the organization's guard, a guard that exits 1 stops it, a
 * file write only a hook for another system covers stops with words saying
 * no hook covers it while a read still runs, the guard is asked before the
 * task's working copy is made and its refusal starts nothing, and Settings
 * shows the requirement and lists the hook for another system as not run.
 * The administrator's policy is a stand-in policy folder whose
 * `managed-policy.json` names a guard script at an absolute path.
 */

const BROKE = "the guard could not read its rules";
const HELD = "the guard holds working copies today";

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function commission(page: Page, mark: RequiredMark): Promise<string> {
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${requiredAsk(mark)}`);
  await input.press("Enter");
  let id = "";
  await expect
    .poll(
      async () => {
        const board = await page.evaluate(() => window.infinitary.tasks.board());
        id = board.tasks.find((row) => row.title.includes(mark))?.id ?? "";
        return id;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  return id;
}

async function timeline(page: Page, taskId: string) {
  const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
  return detail?.events ?? [];
}

async function verdicts(page: Page, taskId: string): Promise<GateRecord[]> {
  return (await timeline(page, taskId)).flatMap((event) =>
    event.data?.actionGate ? [event.data.actionGate as GateRecord] : [],
  );
}

type Asked = { session_id: string; tool_name: string; tool_input: Record<string, unknown> };

function asked(log: string): Asked[] {
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Asked)
    : [];
}

function lines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

test("required hook answers stop what no clean answer covers, ask before a working copy is made, and show in Settings", async () => {
  test.setTimeout(240_000);
  const scratch = scratchDir("infinitary-required-hook-answers-");
  const proof = join(scratch, "ran.txt");
  const log = join(scratch, "asked.log");
  const hold = join(scratch, "hold-copies");
  const installed = join(scratch, "company-guard.sh");
  writeFileSync(
    installed,
    [
      "#!/bin/sh",
      `input=$(cat); printf '%s\\n' "$input" >> '${log}'`,
      `case "$input" in *BROKEN*) echo "${BROKE}" >&2; exit 1;; esac`,
      `case "$input" in *'"tool_name":"WorkingCopy"'*) if [ -f '${hold}' ]; then echo "${HELD}" >&2; exit 2; fi;; esac`,
      "exit 0",
    ].join("\n"),
  );
  chmodSync(installed, 0o755);
  const otherSystem = "C:\\Company\\Hooks\\guard.exe";
  const policyDir = scratchDir("infinitary-required-hook-answers-policy-");
  writeFileSync(
    join(policyDir, "managed-policy.json"),
    JSON.stringify({
      requireHookAnswers: "everywhere",
      hooks: {
        PreToolUse: [
          { matcher: "Bash|WorkingCopy", hooks: [{ type: "command", command: installed }] },
          { matcher: "Write", hooks: [{ type: "command", command: otherSystem }] },
        ],
      },
    }),
  );
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [requiredHookAnswers(proof)],
    env: { INFINITARY_MANAGED_POLICY_DIR: policyDir },
  });
  const { page, app } = launched;

  await test.step("a clean answer lets the command run, after the guard was asked before the working copy was made", async () => {
    const taskId = await commission(page, "CLEAN");
    await expect.poll(() => lines(proof), { timeout: 60_000 }).toEqual(["CLEAN"]);
    const calls = asked(log);
    expect(calls[0]).toMatchObject({
      session_id: taskId,
      tool_name: "WorkingCopy",
      tool_input: { operation: "prepare", task: taskId, repository: null, branch: null },
    });
    expect(calls.map((call) => call.tool_name)).toContain("Bash");
  });

  await test.step("a guard that exits 1 stops the command in its own words", async () => {
    const taskId = await commission(page, "BROKEN");
    await expect
      .poll(() => requiredResults.get("BROKEN")?.length ?? 0, { timeout: 60_000 })
      .toBeGreaterThan(0);
    expect(requiredResults.get("BROKEN")?.[0]).toContain(BROKE);
    expect(lines(proof)).toEqual(["CLEAN"]);
    expect((await verdicts(page, taskId))[0]).toMatchObject({ run: false, step: "hook" });
  });

  await test.step("a write only a hook for another system covers stops, and a read still runs", async () => {
    await commission(page, "UNCOVERED");
    await expect
      .poll(() => requiredResults.get("UNCOVERED")?.length ?? 0, { timeout: 60_000 })
      .toBeGreaterThan(1);
    const [write, read] = requiredResults.get("UNCOVERED") ?? [];
    expect(write).toContain("no organization hook written for this computer covers Write");
    expect(read).toContain("CLEAN");
  });

  await test.step("the guard's refusal of a working copy starts nothing, naming its words", async () => {
    writeFileSync(hold, "");
    const taskId = await commission(page, "REFUSED-START");
    await expect
      .poll(
        async () =>
          (await timeline(page, taskId))
            .map((event) => event.text)
            .find((text) => text.startsWith("could not start")) ?? "",
        { timeout: 60_000 },
      )
      .toContain(HELD);
    expect(asked(log).at(-1)).toMatchObject({
      tool_name: "WorkingCopy",
      tool_input: { operation: "prepare", task: taskId },
    });
    expect(requiredResults.has("REFUSED-START")).toBe(false);
    rmSync(hold);
  });

  await test.step("Settings shows the requirement and lists the hook for another system as not run", async () => {
    await pressWindowKey(app, ",", ["meta"]);
    await expect(settingsSection(page, "general")).toBeVisible();
    const required = settingRow(page, "policy-requireHookAnswers");
    await expect(required).toContainText(m.settingsPolicyRequireHookAnswers());
    await expect(required).toContainText(m.settingsPolicyRequireHookAnswersEverywhere());
    const rows = settingRow(page, "hooks").locator("[data-organization-hook]");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("data-hook-state", "runs");
    await expect(rows.nth(0)).toContainText(m.settingsHooksCallsWorkingCopy());
    await expect(rows.nth(1)).toHaveAttribute("data-hook-state", "not-run");
    await expect(rows.nth(1)).toHaveAttribute("data-hook-system", "other");
    await expect(rows.nth(1)).toContainText(m.settingsHooksOrganizationOtherSystem());
    await required.screenshot({ path: test.info().outputPath("required-hook-answers-policy.png") });
    await settingRow(page, "hooks").screenshot({
      path: test.info().outputPath("required-hook-answers-hooks.png"),
    });
  });
});
