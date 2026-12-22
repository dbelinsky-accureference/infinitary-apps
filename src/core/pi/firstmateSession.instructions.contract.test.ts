import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mockModelsJson } from "../../../tests/e2e/mockModels";
import { startMockProvider } from "../../../tests/e2e/mockProvider";
import { MAIN_SESSION, writeRoleRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import { seatSessionSpec } from "../orchestrator/seat";
import { SEQUENCES_SEED, sequencesSha } from "../personal/sequencesSkill";
import { Runbooks } from "../runbooks/runbooks";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import {
  buildFirstmateRailsPrompt,
  buildFirstmateSystemPrompt,
  FIRSTMATE_CONTRACT_VERSION,
  firstmatePromptSha,
  toolsFingerprint,
} from "./piResources";
import { createPiSessionFactory, FIRSTMATE_CONTRACT_ENTRY } from "./session";

/**
 * The captain's sequences against real Pi (docs/sequences.md, contract
 * v4.6): what the provider is actually sent. The document rides Pi's
 * appended prompt section after the byte-stable prompt, a change is served
 * on the next prompt and replaces the old text rather than stacking beside
 * it, and the session file records which document each turn saw.
 */

/** The contract entries a session file recorded, oldest first. */
function stampsIn(file: string): unknown[] {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; customType?: string; data?: unknown })
    .filter((entry) => entry.type === "custom" && entry.customType === FIRSTMATE_CONTRACT_ENTRY)
    .map((entry) => entry.data);
}

function systemOf(body: string): string {
  const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] })
    .messages;
  const system = messages.find((message) => message.role === "system");
  return typeof system?.content === "string" ? system.content : "";
}

describe("the served sequences (contract v4.6)", () => {
  it("appends the document after the prompt, re-serves a change at the next prompt, and stamps its sha", {
    timeout: 60_000,
  }, async () => {
    const provider = await startMockProvider();
    const root = scratchDir("infinitary-sequences-");
    const store = join(root, "store");
    mkdirSync(store, { recursive: true });
    mkdirSync(join(root, "home"), { recursive: true });
    mkdirSync(join(root, "sessions"), { recursive: true });
    writeFileSync(join(store, "models.json"), mockModelsJson(provider.port));
    const seed = SEQUENCES_SEED.trim();
    const edited = `${seed}\n\n## chore - small mechanical work\n- implement: one step, no plan.`;
    try {
      const runtime = await createModelRuntime({
        authPath: join(store, "auth.json"),
        modelsPath: join(store, "models.json"),
        catalogBaseUrl: `http://127.0.0.1:${provider.port}`,
      });
      const session = await createPiSessionFactory({ agentDir: join(root, "pi-agent") }).open(
        seatSpec({
          cwd: join(root, "home"),
          sessionsDir: join(root, "sessions"),
          binding: { backend: "pi", runtime: runtime },
          model: { provider: "fm-mock", id: "mock-1" },
          tools: [],
          instructions: { text: seed, sha: sequencesSha(seed) },
        }),
      );
      await session.prompt("turn one");
      // An idle boundary: the captain edited the document between turns.
      session.serveInstructions?.({ text: edited, sha: sequencesSha(edited) });
      await session.prompt("turn two");
      // Unchanged since: served as it is, nothing new recorded.
      session.serveInstructions?.({ text: edited, sha: sequencesSha(edited) });
      await session.prompt("turn three");
      const file = session.recordPath() as string;
      session.dispose();

      const [first, second, third] = provider.requestBodies().map(systemOf);
      const prompt = buildFirstmateSystemPrompt();
      expect(first).toContain(prompt);
      expect(first).toContain(`<addendum>\n${seed}\n</addendum>`);
      expect(first?.indexOf(prompt)).toBeLessThan(first?.indexOf("<addendum>") ?? -1);
      // The change replaces the old text; it never stacks beside it.
      expect(second).toContain(prompt);
      expect(second).toContain(`<addendum>\n${edited}\n</addendum>`);
      expect(second?.split("<addendum>").length).toBe(2);
      expect(third).toBe(second);

      const stamps = stampsIn(file);
      // prompt_sha stays the byte-stable prompt's alone: the captain's text
      // never moves the trainable contract's stamp.
      expect(stamps).toEqual([
        {
          version: FIRSTMATE_CONTRACT_VERSION,
          prompt_sha: firstmatePromptSha(),
          instructions_sha: sequencesSha(seed),
          tools_sha: toolsFingerprint([]),
        },
        {
          version: FIRSTMATE_CONTRACT_VERSION,
          prompt_sha: firstmatePromptSha(),
          instructions_sha: sequencesSha(edited),
          tools_sha: toolsFingerprint([]),
        },
      ]);
    } finally {
      await catalogRefreshesSettled();
      await provider.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): the
  // provenance stamp covers the role, so the session file records the rails prompt and each
  // role text the seat is served, an edit read at the next idle boundary included.
  it("records the rails prompt and each served role text, an edit between turns included", {
    timeout: 60_000,
  }, async () => {
    const provider = await startMockProvider();
    const root = scratchDir("infinitary-role-record-");
    const store = join(root, "store");
    mkdirSync(store, { recursive: true });
    mkdirSync(join(root, "home"), { recursive: true });
    mkdirSync(join(root, "sessions"), { recursive: true });
    writeFileSync(join(store, "models.json"), mockModelsJson(provider.port));
    const personal = join(root, "runbooks");
    const role = join(
      writeRoleRunbook(personal, "forge", { firstmate: MAIN_SESSION }),
      "roles/main.md",
    );
    const books = new Runbooks(
      join(process.cwd(), "resources/runbooks"),
      new SettingsStore(openInMemoryDatabase()),
      () => [],
      personal,
    );
    books.set("forge", true);
    try {
      const runtime = await createModelRuntime({
        authPath: join(store, "auth.json"),
        modelsPath: join(store, "models.json"),
        catalogBaseUrl: `http://127.0.0.1:${provider.port}`,
      });
      const first = books.firstmate();
      expect(first.prefix).toBe("rails");
      const session = await createPiSessionFactory({ agentDir: join(root, "pi-agent") }).open(
        seatSessionSpec({
          paths: {
            firstmateHomeDir: join(root, "home"),
            firstmateSessionsDir: join(root, "sessions"),
            firstmateClaudeDir: join(root, "sessions"),
          },
          binding: { backend: "pi", runtime },
          model: { provider: "fm-mock", id: "mock-1" },
          tools: [],
          instructions: { text: first.text, sha: first.sha },
          prefix: first.prefix,
        }),
      );
      await session.prompt("turn one");
      writeFileSync(role, `${MAIN_SESSION}\n\nName the review round in every report.`);
      const edited = books.firstmate();
      expect(edited.sha).not.toBe(first.sha);
      session.serveInstructions?.({ text: edited.text, sha: edited.sha });
      await session.prompt("turn two");
      const file = session.recordPath() as string;
      session.dispose();

      const [one, two] = provider.requestBodies().map(systemOf);
      expect(one?.startsWith(buildFirstmateRailsPrompt("pi"))).toBe(true);
      expect(one).toContain(`<addendum>\n${first.text}\n</addendum>`);
      expect(two).toContain(`<addendum>\n${edited.text}\n</addendum>`);
      const stamp = {
        version: FIRSTMATE_CONTRACT_VERSION,
        prompt_sha: firstmatePromptSha("pi", "rails"),
        tools_sha: toolsFingerprint([]),
      };
      expect(stamp.prompt_sha).not.toBe(firstmatePromptSha("pi"));
      expect(stampsIn(file)).toEqual([
        { ...stamp, instructions_sha: first.sha },
        { ...stamp, instructions_sha: edited.sha },
      ]);
    } finally {
      await catalogRefreshesSettled();
      await provider.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
