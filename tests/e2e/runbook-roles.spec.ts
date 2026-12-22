import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  buildFirstmateRailsPrompt,
  FIRSTMATE_PERSONA,
  FIRSTMATE_PROMPT_CORE,
} from "../../src/core/pi/piResources";
import { FLEET_WORK } from "../../src/core/prompts/fleetWork";
import { ROLE_LEAD } from "../../src/core/prompts/roleRails";
import { failedRoleNotice } from "../../src/core/runbooks/roleProvider";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { RUNBOOK_ROLE_MAX_BYTES } from "../../src/shared/runbooks";
import { MERGE_WORDS } from "../../src/shared/vocabulary";
import { MAIN_SESSION, SUBAGENT, writeRunbook } from "../helpers/roleRunbook";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { isTaskRequest, providerMessages, servedInstructions } from "./providerRequest";
import {
  ANSWER_CONSENT_MARKER,
  ANSWER_CONSENT_TITLE,
  answerConsent,
  CONSENT_ALLOW,
  CONSENT_ALLOWED_STEER,
  CONSENT_CARD_TITLE,
  SIGNED_CARD_TITLE,
  SIGNED_CHOICE,
} from "./scenarios/answerConsent";
import {
  cardQuestions,
  WRITE_IN_DEFAULT_LABEL,
  WRITE_IN_PROMPT_MARKER,
  WRITE_IN_REFUSAL,
  WRITE_IN_TITLE,
} from "./scenarios/cardQuestions";
import { FREEZE_MERGE_MARKER, FREEZE_MERGE_TITLE, freezeMerge } from "./scenarios/freezeMerge";
import { settingRow } from "./settings";
import { cardReply, expectNoCard, noteDone, showCard, shownCard } from "./stack";
import { focusOn, pressKey, typeInto } from "./windowKeys";

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): a
// personal runbook's roles start off, the Runbooks row turns them on and off by keyboard, only
// one runbook may replace the built-in rules, a role file that cannot be read serves the
// built-in rules until it is repaired, and while the roles are on the first mate and a
// crewmate are served the rails and their role in place of the built-in rules, and their
// cards still reach the captain.
// Fixture: synthesized role texts in an isolated home, with the stand-in provider. No accounts.

/** The first mate role's file in the journey's runbook. */
const MAIN_FILE = "roles/main.md";
/** The captain's question in the crewmate card's thread. */
const REPLY_WORDS = "Which check runs first?";
/** The captain's own answer to the card's first question. */
const WRITTEN_ANSWER = "Try once after a minute, then tell me";
/** The local-only project whose change merges while the crew role serves. */
const GAUGE_PROJECT = "gaugelab";

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture argument before testInfo.
test("a runbook's roles replace the built-in rules only while its row is on", async ({}, testInfo) => {
  test.setTimeout(360_000);
  // Local-only, so the captain's merge click puts the change on the project's own main with no
  // forge.
  const userDataDir = scratchDir("infinitary-e2e-roles-");
  const gaugeDir = join(userDataDir, GAUGE_PROJECT);
  const gitIn = (...args: string[]) =>
    execFileSync("git", ["-C", gaugeDir, ...args], { stdio: "pipe" })
      .toString()
      .trim();
  execFileSync("git", ["init", "--initial-branch=main", gaugeDir], { stdio: "pipe" });
  gitIn("config", "user.name", "Test");
  gitIn("config", "user.email", "test@localhost");
  gitIn("commit", "--allow-empty", "-m", "chore: seed the gauge");
  const db = openDatabase(userDataDir);
  try {
    seedProject(db, {
      id: `repo-${GAUGE_PROJECT}`,
      path: gaugeDir,
      name: GAUGE_PROJECT,
      setupKind: "init",
      origin: null,
      runsOn: null,
      delivery: "local-only",
      autonomy: false,
      rigor: "quick",
      addedAt: 1,
    });
  } finally {
    db.close();
  }
  const at = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [cardQuestions, answerConsent, freezeMerge()],
  });
  const { page } = at;
  const mock = at.mockProvider;
  if (!mock) throw new Error("no stand-in model");
  const personal = join(at.userDataDir, "fleet/personal/runbooks");
  const firstmateServed = () =>
    mock
      .requestBodies()
      .filter((body) => body.includes(FIRSTMATE_PERSONA))
      .map(servedInstructions);
  const ask = async (words: string): Promise<string> => {
    const turns = firstmateServed().length;
    await say(page, `${words} ${ANSWER_PROMPT_MARKER}`);
    await expect.poll(() => firstmateServed().length, { timeout: 30_000 }).toBeGreaterThan(turns);
    await waitForFirstmateIdle(page);
    return firstmateServed().at(-1) ?? "";
  };
  try {
    writeRunbook(
      personal,
      "forge",
      {
        name: "Forge",
        description: "Forge's working rules for the first mate and the crew.",
        author: "Example author",
        roles: { firstmate: MAIN_FILE, crew: "roles/subagent.md" },
      },
      { [MAIN_FILE]: MAIN_SESSION, "roles/subagent.md": SUBAGENT },
    );
    await waitForFirstmateIdle(page);
    // Added, the runbook's roles are off: the first mate is served its built-in rules.
    const builtin = await ask("What is open?");
    expect(builtin).toContain(FIRSTMATE_PROMPT_CORE);
    expect(builtin).not.toContain(MAIN_SESSION);
    await showCard(page, MOCK_ANSWER_TITLE);
    await noteDone(page).click();
    await expect(shownCard(page, MOCK_ANSWER_TITLE)).toHaveCount(0);

    await openRunbooks(page);
    const row = settingRow(page, "runbook-forge");
    const roles = row.locator("[data-runbook-roles]");
    const control = row.getByRole("switch");
    await expect(roles).toHaveText(m.settingsRunbooksRolesBoth());
    await expect(roles).toHaveAttribute("data-runbook-roles", "off");
    await expect(control).toHaveAttribute("aria-checked", "false");
    await resizeWindow(at.app, page, { width: 1280, height: 900 });
    const group = page.locator('[data-runbooks-group="yours"]');
    await regionShot(group, testInfo.outputPath("runbooks-off.png"));

    await pressKey(control, "Space");
    await expect(control).toHaveAttribute("aria-checked", "true");
    await expect(roles).toHaveAttribute("data-runbook-roles", "serving");
    await regionShot(group, testInfo.outputPath("runbooks-after.png"));
    await regionShot(row, testInfo.outputPath("row-after.png"));
    await heroShot(at.app, page, {
      region: row,
      anchors: [page.getByRole("tab", { name: "Runbooks", exact: true })],
      name: "runbook-roles",
      dir: testInfo.outputPath("hero"),
    });
    await page.keyboard.press("Escape");

    // The first mate answers on a card from the rails prompt, with its role served after it.
    const served = await ask("Anything new?");
    expect(served.trimStart().startsWith(buildFirstmateRailsPrompt("pi"))).toBe(true);
    expect(served).toContain(MAIN_SESSION);
    expect(served).not.toContain(FIRSTMATE_PROMPT_CORE);
    expect(served).not.toContain(FLEET_WORK);
    await showCard(page, MOCK_ANSWER_TITLE);
    await page.screenshot({ path: testInfo.outputPath("card-under-role.png") });

    // A crewmate opened now is served the crew rails and its role, and its questions card
    // still meets the card lint and reaches the captain with its recommendations and its
    // Something else rows.
    await say(page, `${SPAWN_PROMPT_MARKER} ${WRITE_IN_PROMPT_MARKER}`);
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.cards.list())).some(
            (card) => card.title === WRITE_IN_TITLE,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    await showCard(page, WRITE_IN_TITLE);
    const crew = servedInstructions(
      mock.requestBodies().find((body) => isTaskRequest(body, WRITE_IN_PROMPT_MARKER)) ?? "",
    );
    expect(crew).toContain(ROLE_LEAD);
    expect(crew.indexOf(ROLE_LEAD)).toBeLessThan(crew.indexOf(SUBAGENT));
    expect(crew).not.toContain(FLEET_WORK);
    expect(mock.requestBodies().some((body) => body.includes(WRITE_IN_REFUSAL))).toBe(true);
    const questions = cardBody(page, WRITE_IN_TITLE);
    await expect(questions.locator("[data-inf-recommended]")).toHaveCount(3);
    await expect(questions.locator("[data-inf-write-in]")).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath("crew-card-under-role.png") });

    // The captain's reply in the card's thread and a written-in answer both reach the crewmate
    // serving the role, as they do under the built-in rules.
    const taskId = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (card) => card.title === WRITE_IN_TITLE,
    )?.taskId;
    if (!taskId) throw new Error("The write-in card names no task.");
    const steered = async () =>
      (await page.evaluate((id) => window.infinitary.tasks.detail(id), taskId)).events
        .filter((event) => event.kind === "steered")
        .map((event) => event.text);
    const reply = cardReply(page);
    await focusOn(reply.field);
    await typeInto(reply.field, REPLY_WORDS);
    await reply.send.click();
    await expect
      .poll(async () => (await steered()).some((text) => text.includes(REPLY_WORDS)), {
        timeout: 30_000,
      })
      .toBe(true);
    await showCard(page, WRITE_IN_TITLE);
    await questions.locator('input[name="key_app"][data-inf-write-in]').check();
    const written = questions.getByRole("textbox", {
      name: /^Your own answer to: What should happen/,
    });
    await focusOn(written);
    await typeInto(written, WRITTEN_ANSWER);
    await page.getByRole("button", { name: WRITE_IN_DEFAULT_LABEL, exact: true }).click();
    await expectNoCard(page, WRITE_IN_TITLE);
    await expect
      .poll(async () => (await steered()).some((text) => text.includes(WRITTEN_ANSWER)), {
        timeout: 30_000,
      })
      .toBe(true);
    await waitForFirstmateIdle(page, 60_000);

    // The captain's consent on a crewmate's card reaches the crewmate serving the role.
    await say(page, `${ANSWER_CONSENT_MARKER} ${ANSWER_CONSENT_TITLE}`);
    await expect(() => showCard(page, CONSENT_CARD_TITLE)).toPass({ timeout: 60_000 });
    await shownCard(page, CONSENT_CARD_TITLE)
      .getByRole("button", { name: CONSENT_ALLOW.label })
      .click();
    await expect(() => showCard(page, SIGNED_CARD_TITLE)).toPass({ timeout: 30_000 });
    const consentTask = mock
      .requestBodies()
      .filter(
        (body) => body.includes("You are a crewmate") && body.includes(ANSWER_CONSENT_MARKER),
      );
    expect(consentTask.length).toBeGreaterThan(0);
    for (const body of consentTask) expect(servedInstructions(body)).toContain(SUBAGENT);
    expect(
      consentTask.some((body) =>
        providerMessages(body).some(
          (message) => message.role === "user" && message.text.includes(CONSENT_ALLOWED_STEER),
        ),
      ),
    ).toBe(true);
    await shownCard(page, SIGNED_CARD_TITLE)
      .getByRole("button", { name: SIGNED_CHOICE.label })
      .click();
    await expectNoCard(page, SIGNED_CARD_TITLE);
    await waitForFirstmateIdle(page, 60_000);

    // The captain's merge click on a crewmate's merge card puts the exact version that card
    // offered on the project's main while the crew role serves.
    const gaugeTitle = `${GAUGE_PROJECT} ${FREEZE_MERGE_MARKER}`;
    await say(page, `${SPAWN_PROMPT_MARKER} ${gaugeTitle}`);
    await expect(() => showCard(page, FREEZE_MERGE_TITLE)).toPass({ timeout: 60_000 });
    const gaugeTask = mock.requestBodies().filter((body) => isTaskRequest(body, gaugeTitle));
    for (const body of gaugeTask) expect(servedInstructions(body)).toContain(SUBAGENT);
    // The crewmate read main's version and its commit back before it prepared the card's story.
    const offered = gaugeTask
      .flatMap((body) => providerMessages(body).map((message) => message.text))
      .map((text) => text.match(/[0-9a-f]{40}\n([0-9a-f]{40})/)?.[1])
      .find((version) => version !== undefined);
    if (!offered) throw new Error("The crewmate never read its committed version back.");
    const seeded = gitIn("rev-parse", "main");
    await page.screenshot({ path: testInfo.outputPath("merge-card-under-role.png") });
    await shownCard(page, FREEZE_MERGE_TITLE)
      .getByRole("button", { name: MERGE_WORDS.land, exact: true })
      .click();
    await expect.poll(() => gitIn("rev-parse", "main"), { timeout: 30_000 }).not.toBe(seeded);
    expect(gitIn("rev-parse", "main^{tree}")).toBe(gitIn("rev-parse", `${offered}^{tree}`));
    gitIn("merge-base", "--is-ancestor", offered, "main");
    await waitForFirstmateIdle(page, 60_000);

    // A second runbook with roles is refused while Forge's are on, naming Forge on the row that
    // asked.
    writeRunbook(
      personal,
      "other",
      { name: "Other", description: "Another crew's rules.", roles: { crew: "roles/crew.md" } },
      { "roles/crew.md": SUBAGENT },
    );
    await openRunbooks(page);
    const otherRow = settingRow(page, "runbook-other");
    const other = otherRow.getByRole("switch");
    await pressKey(other, "Space");
    await expect(otherRow.getByRole("alert")).toHaveText(
      m.settingsRunbooksRolesRefused({ names: "Forge" }),
    );
    await expect(page.locator('[data-settings-error="runbooks"]')).toHaveCount(0);
    await expect(other).toHaveAttribute("aria-checked", "false");
    await expect(roles).toHaveAttribute("data-runbook-roles", "serving");
    await page.screenshot({ path: testInfo.outputPath("second-refused.png") });
    await page.keyboard.press("Escape");

    // A role one byte over its limit cannot be read: the row says why, and the first mate is
    // served its built-in rules with one line saying so, until the file is repaired.
    const main = join(personal, "forge", MAIN_FILE);
    const over = RUNBOOK_ROLE_MAX_BYTES.firstmate + 1;
    // e2e-fixture: mutation -- the person's own role file grows past its limit while the app runs.
    writeFileSync(main, "x".repeat(over));
    await openRunbooks(page);
    const unreadable = page.locator('[data-setting^="runbook-unreadable:"]', { hasText: "Forge" });
    await expect(unreadable.locator("[data-runbook-roles]")).toHaveAttribute(
      "data-runbook-roles",
      "failed",
    );
    const reason = unreadable.getByRole("alert");
    // The refusal's words are runbookRoles.test.ts's; here it names the file and both sizes.
    for (const named of [MAIN_FILE, String(over), String(RUNBOOK_ROLE_MAX_BYTES.firstmate)])
      await expect(reason).toContainText(named);
    await regionShot(unreadable, testInfo.outputPath("row-failed.png"));
    const refusal = await reason.innerText();
    await page.keyboard.press("Escape");
    const failed = await ask("Still there?");
    expect(failed).toContain(FIRSTMATE_PROMPT_CORE);
    expect(failed).not.toContain(ROLE_LEAD);
    expect(failed).toContain(failedRoleNotice("Forge", refusal));

    // e2e-fixture: mutation -- the person repairs their role file while the app runs.
    writeFileSync(main, MAIN_SESSION);
    await openRunbooks(page);
    await expect(roles).toHaveAttribute("data-runbook-roles", "serving");
    await page.keyboard.press("Escape");
    const repaired = await ask("And after the repair?");
    expect(repaired.trimStart().startsWith(buildFirstmateRailsPrompt("pi"))).toBe(true);
    expect(repaired).toContain(MAIN_SESSION);

    // Turned off, the first mate's next turn is served exactly what it was before.
    await openRunbooks(page);
    await pressKey(control, "Space");
    await expect(control).toHaveAttribute("aria-checked", "false");
    await expect(roles).toHaveAttribute("data-runbook-roles", "off");
    await page.keyboard.press("Escape");
    expect(await ask("And now?")).toBe(builtin);
  } finally {
    await at.close();
  }
});

async function openRunbooks(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Runbooks", exact: true }).click();
}

async function say(page: Page, words: string): Promise<void> {
  const input = promptInput(page);
  await input.fill(words);
  await pressKey(input, "Enter");
}
