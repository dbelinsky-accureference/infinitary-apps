import { execFileSync } from "node:child_process";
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
  ASKED_CARD_TITLE,
  ASKED_LINE,
  ASKED_YES,
  OVERRIDE_CARD_TITLE,
  OVERRIDE_LINE,
  type RequiredMark,
  requiredAsk,
  requiredHookAnswers,
  requiredResults,
  stoppedKey,
} from "./scenarios/requiredHookAnswers";
import { settingRow, settingsSection } from "./settings";
import { shownCard } from "./stack";
import { focusedRegion, pressWindowKey, regionAfter } from "./windowKeys";

/**
 * Issue #15, phase 1: while the organization's `requireHookAnswers` holds on
 * this computer, a Pi crewmate's shell command runs only after a clean
 * answer from the organization's guard; a guard that exits 1 stops it; a
 * file write only a hook for another system covers stops with words saying
 * no hook covers it while a read still runs; taking the policy's hooks away
 * in a running session stops its next command until they come back; a
 * guard's ask holds a command for the captain's yes on that exact call,
 * which runs it once, and another hook's deny stops it even after that yes;
 * the guard is asked before the task's working copy is made, and its refusal
 * or its ask starts nothing; and Settings, reached by keys, shows the
 * requirement and each hook with the policy file that names it, the hook for
 * another system as not run.
 * The administrator's policy is a stand-in policy folder whose
 * `managed-policy.json` names guard scripts at absolute paths.
 */

const BROKE = "the guard could not read its rules";
const HELD = "the guard holds working copies today";
const CALL_ASK = "a person decides on this meter reading";
const COPY_ASK = "a person decides on working copies today";
const DENIED = "the second guard refuses this meter reading";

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

/** The task's could-not-start line, once it has one. */
async function couldNotStart(page: Page, taskId: string): Promise<string> {
  return (
    (await timeline(page, taskId))
      .map((event) => event.text)
      .find((text) => text.startsWith("could not start")) ?? ""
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

/** The working copies the default workspace lists, by folder. */
function workingCopies(userDataDir: string): string[] {
  const listed = execFileSync(
    "git",
    ["-C", join(userDataDir, "default-workspace"), "worktree", "list", "--porcelain"],
    { encoding: "utf8" },
  );
  return listed
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

const results = (mark: string) => requiredResults.get(mark) ?? [];

test("required hook answers stop what no clean answer covers, follow the policy as it changes, hold an ask for an exact yes, ask before a working copy is made, and show in Settings", async () => {
  test.setTimeout(240_000);
  const scratch = scratchDir("infinitary-required-hook-answers-");
  const proof = join(scratch, "ran.txt");
  const log = join(scratch, "asked.log");
  const hold = join(scratch, "hold-copies");
  const askCopies = join(scratch, "ask-copies");
  const deny = join(scratch, "deny-override");
  const guard = join(scratch, "company-guard.sh");
  const ask = (reason: string) =>
    `printf '%s' '${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } })}'; exit 0`;
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      `input=$(cat); printf '%s\\n' "$input" >> '${log}'`,
      `case "$input" in *BROKEN*) echo "${BROKE}" >&2; exit 1;; esac`,
      `case "$input" in *'"tool_name":"WorkingCopy"'*)`,
      `  if [ -f '${hold}' ]; then echo "${HELD}" >&2; exit 2; fi`,
      `  if [ -f '${askCopies}' ]; then ${ask(COPY_ASK)}; fi;;`,
      "esac",
      `case "$input" in *${ASKED_LINE}*) ${ask(CALL_ASK)};; esac`,
      "exit 0",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
  const denier = join(scratch, "second-guard.sh");
  writeFileSync(
    denier,
    [
      "#!/bin/sh",
      `case "$(cat)" in *${OVERRIDE_LINE}*) if [ -f '${deny}' ]; then echo "${DENIED}" >&2; exit 2; fi;; esac`,
      "exit 0",
    ].join("\n"),
  );
  chmodSync(denier, 0o755);
  const otherSystem = "C:\\Company\\Hooks\\guard.exe";
  const policyDir = scratchDir("infinitary-required-hook-answers-policy-");
  const policyFile = join(policyDir, "managed-policy.json");
  const hooks = {
    PreToolUse: [
      { matcher: "Bash|WorkingCopy", hooks: [{ type: "command", command: guard }] },
      { matcher: "Bash", hooks: [{ type: "command", command: denier }] },
      { matcher: "Write", hooks: [{ type: "command", command: otherSystem }] },
    ],
  };
  const writePolicy = (withHooks: boolean) =>
    writeFileSync(
      policyFile,
      JSON.stringify({ requireHookAnswers: "everywhere", ...(withHooks ? { hooks } : {}) }),
    );
  writePolicy(true);
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [requiredHookAnswers(proof)],
    env: { INFINITARY_MANAGED_POLICY_DIR: policyDir },
  });
  const { page, app, userDataDir } = launched;
  const stand = launched.mockProvider;
  if (!stand) throw new Error("the journey runs on the stand-in model");
  const policyNames = async (command: string) =>
    JSON.stringify((await page.evaluate(() => window.infinitary.policy.get())).effective).includes(
      JSON.stringify(command),
    );
  let clean = "";

  await test.step("a clean answer lets the command run, after the guard was asked before the working copy was made", async () => {
    clean = await commission(page, "CLEAN");
    await expect.poll(() => lines(proof), { timeout: 60_000 }).toEqual(["CLEAN"]);
    const calls = asked(log);
    expect(calls[0]).toMatchObject({
      session_id: clean,
      tool_name: "WorkingCopy",
      tool_input: { operation: "prepare", task: clean, repository: null, branch: null },
    });
    expect(calls.map((call) => call.tool_name)).toContain("Bash");
    expect(workingCopies(userDataDir)).toContain(join(userDataDir, "worktrees", clean));
  });

  await test.step("a guard that exits 1 stops the command in its own words", async () => {
    const taskId = await commission(page, "BROKEN");
    await expect.poll(() => results("BROKEN").length, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(results("BROKEN")[0]).toContain(BROKE);
    expect(lines(proof)).toEqual(["CLEAN"]);
    expect((await verdicts(page, taskId))[0]).toMatchObject({ run: false, step: "hook" });
  });

  await test.step("a write only a hook for another system covers stops, and a read still runs", async () => {
    await commission(page, "UNCOVERED");
    await expect.poll(() => results("UNCOVERED").length, { timeout: 60_000 }).toBeGreaterThan(1);
    const [write, read] = results("UNCOVERED");
    expect(write).toContain("no organization hook written for this computer covers Write");
    expect(read).toContain("CLEAN");
  });

  await test.step("the policy's hooks taken away in a running session stop its next command, and run it again once they are back", async () => {
    const taskId = await commission(page, "LIVE");
    await expect.poll(() => lines(proof), { timeout: 60_000 }).toEqual(["CLEAN", "LIVE-1"]);
    await expect.poll(() => stand.heldThreadAnswers(), { timeout: 60_000 }).toBe(1);
    writePolicy(false);
    await expect.poll(() => policyNames(guard)).toBe(false);
    stand.releaseThreadAnswer(1);
    await expect.poll(() => results("LIVE").length, { timeout: 60_000 }).toBe(2);
    expect(results("LIVE")[1]).toContain(
      "no organization hook written for this computer covers Bash",
    );
    expect(lines(proof)).toEqual(["CLEAN", "LIVE-1"]);
    await expect.poll(() => stand.heldThreadAnswers(), { timeout: 60_000 }).toBe(1);
    writePolicy(true);
    await expect.poll(() => policyNames(guard)).toBe(true);
    stand.releaseThreadAnswer(1);
    await expect
      .poll(() => lines(proof), { timeout: 60_000 })
      .toEqual(["CLEAN", "LIVE-1", "LIVE-3"]);
    expect((await verdicts(page, taskId)).map(({ run, step }) => ({ run, step }))).toEqual([
      { run: false, step: "hook" },
    ]);
  });

  await test.step("a guard's ask holds the command for the captain's yes on that exact call, which runs it once", async () => {
    const taskId = await commission(page, "ASKED");
    const card = shownCard(page, ASKED_CARD_TITLE);
    await expect(card).toBeVisible({ timeout: 60_000 });
    expect(results("ASKED")[0]).toContain(CALL_ASK);
    expect(lines(proof)).toEqual(["CLEAN", "LIVE-1", "LIVE-3"]);
    await card.getByRole("button", { name: ASKED_YES.label }).click();
    await expect
      .poll(() => results("ASKED:yes").length, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(2);
    expect(lines(proof)).toEqual(["CLEAN", "LIVE-1", "LIVE-3", ASKED_LINE]);
    expect(results("ASKED:yes")[1]).toContain(CALL_ASK);
    const records = await verdicts(page, taskId);
    expect(records.map(({ run, step, hook }) => ({ run, step, answer: hook?.answer }))).toEqual([
      { run: false, step: "hook", answer: "ask" },
      { run: true, step: "consent", answer: "ask" },
      { run: false, step: "hook", answer: "ask" },
    ]);
    expect(new Set(records.map((record) => record.key)).size).toBe(1);
  });

  await test.step("another hook's deny wins over the guard's ask, even with the captain's yes on that exact call", async () => {
    const taskId = await commission(page, "OVERRIDE");
    const card = shownCard(page, OVERRIDE_CARD_TITLE);
    await expect(card).toBeVisible({ timeout: 60_000 });
    expect(results("OVERRIDE")[0]).toContain(CALL_ASK);
    writeFileSync(deny, "");
    await card.getByRole("button", { name: ASKED_YES.label }).click();
    await expect
      .poll(() => results("OVERRIDE:yes").length, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(1);
    const [denied] = results("OVERRIDE:yes");
    expect(denied).toContain(DENIED);
    expect(denied).not.toContain(CALL_ASK);
    expect(stoppedKey(denied ?? "")).toBeUndefined();
    expect(lines(proof)).toEqual(["CLEAN", "LIVE-1", "LIVE-3", ASKED_LINE]);
    const records = await verdicts(page, taskId);
    expect(records.map(({ run, step, hook }) => ({ run, step, answer: hook?.answer }))).toEqual([
      { run: false, step: "hook", answer: "ask" },
      { run: false, step: "hook", answer: "deny" },
    ]);
    expect(records[1]?.hook?.name).toContain(denier);
    expect(new Set(records.map((record) => record.key)).size).toBe(1);
    rmSync(deny);
  });

  await test.step("the guard's refusal of a working copy starts nothing, naming its words", async () => {
    writeFileSync(hold, "");
    const taskId = await commission(page, "REFUSED-START");
    await expect
      .poll(() => couldNotStart(page, taskId), { timeout: 60_000 })
      .toContain(`The organization's hooks refused the prepare of this task's working copy. `);
    expect(await couldNotStart(page, taskId)).toContain(HELD);
    expect(asked(log).at(-1)).toMatchObject({
      tool_name: "WorkingCopy",
      tool_input: { operation: "prepare", task: taskId },
    });
    expect(workingCopies(userDataDir)).toContain(join(userDataDir, "worktrees", clean));
    expect(workingCopies(userDataDir)).not.toContain(join(userDataDir, "worktrees", taskId));
    expect(existsSync(join(userDataDir, "worktrees", taskId))).toBe(false);
    rmSync(hold);
  });

  await test.step("the guard's ask about a working copy refuses it too, with no card for the captain", async () => {
    writeFileSync(askCopies, "");
    const taskId = await commission(page, "HOST-ASK");
    await expect
      .poll(() => couldNotStart(page, taskId), { timeout: 60_000 })
      .toContain(`The organization's hooks refused the prepare of this task's working copy. `);
    const line = await couldNotStart(page, taskId);
    expect(line).toContain(COPY_ASK);
    expect(line).toContain("No person can answer a hook's question");
    const cards = await page.evaluate(() => window.infinitary.cards.list());
    expect(cards.filter((each) => each.taskId === taskId)).toEqual([]);
    expect(existsSync(join(userDataDir, "worktrees", taskId))).toBe(false);
    rmSync(askCopies);
  });

  await test.step("Settings, reached by keys, shows the requirement and each hook with the file that names it", async () => {
    await pressWindowKey(app, ",", ["meta"]);
    await expect(settingsSection(page, "general")).toBeVisible();
    const selected = page.getByRole("tab", { selected: true });
    expect(await regionAfter(app, page, await focusedRegion(page), "F6")).toBe("settings-tabs");
    await expect(selected).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(settingsSection(page, "general")).toBeHidden();
    await page.keyboard.press("ArrowLeft");
    await expect(settingsSection(page, "general")).toBeVisible();
    await page.keyboard.press("Tab");
    expect(await focusedRegion(page)).toBe("settings-section");

    const required = settingRow(page, "policy-requireHookAnswers");
    await expect(required).toContainText(m.settingsPolicyRequireHookAnswers());
    await expect(required).toContainText(m.settingsPolicyRequireHookAnswersEverywhere());
    await expect(required.locator("[data-policy-source]")).toHaveText(
      m.settingsPolicyFrom({ sources: policyFile }),
    );
    const rows = settingRow(page, "hooks").locator("[data-organization-hook]");
    await expect(rows).toHaveCount(3);
    const row = (command: string) =>
      rows.filter({ has: page.locator("[data-hook-command]", { hasText: command }) });
    for (const command of [guard, denier]) {
      await expect(row(command)).toHaveAttribute("data-hook-state", "runs");
    }
    await expect(row(guard)).toContainText(m.settingsHooksCallsWorkingCopy());
    await expect(row(otherSystem)).toHaveAttribute("data-hook-state", "not-run");
    await expect(row(otherSystem)).toHaveAttribute("data-hook-system", "other");
    await expect(row(otherSystem)).toContainText(m.settingsHooksOrganizationOtherSystem());
    for (const command of [guard, denier, otherSystem]) {
      await expect(row(command).locator('[data-policy-locked="hooks"]')).toHaveText(
        m.settingsPolicyLockedFrom({ sources: policyFile }),
      );
    }
    await required.screenshot({ path: test.info().outputPath("required-hook-answers-policy.png") });
    await settingRow(page, "hooks").screenshot({
      path: test.info().outputPath("required-hook-answers-hooks.png"),
    });
  });
});
