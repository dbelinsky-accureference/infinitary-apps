import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor } from "../paths";
import { LOCAL_MACHINE_ID } from "../session/session";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { resolveClaudeExecutable } from "./claudeCli";
import { CLAUDE_MODEL_PROVIDER, type ClaudeQueryFactory } from "./claudeQueryCore";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { createClaudeSessionFactory } from "./session";

// Three client starts of one command each, as `claudeCommandTimeLimit.integration.test.ts`
// measured a start: 20 s holds them with room.
vi.setConfig({ testTimeout: 20_000 });

/**
 * A Claude crewmate reads a command's output whole up to 15,000 bytes. Past
 * that its client saves all of it to a file and serves the start of it with
 * the file's path, so nothing a command printed is lost. Held on the client
 * the product would run, boxed by the e2e stub and opened through Claude's
 * factory the way the supervisor opens it; the control, with the setting
 * taken out, serves the same output whole.
 */

const MODEL = "claude-haiku-4-5";

let api: StubApi;

beforeAll(async () => {
  api = await startStubApi();
});

afterAll(async () => {
  await api.close();
});

const stores: SessionRecordStore[] = [];

afterEach(async () => {
  resetStoreLeasesForTest();
  await Promise.all(stores.splice(0).map((store) => store.flushed()));
});

type Block = { type?: string; content?: unknown };

/** What the model is served for a crewmate's command that prints `output`. */
async function servedFor(output: string, sdkQuery?: ClaudeQueryFactory): Promise<string> {
  const home = scratchDir("infinitary-claude-command-output-");
  const client = resolveClaudeExecutable();
  const stub = writeMockClaudeClient(home, {
    turns: { baseUrl: api.url, maxRetries: 0, ...(client ? { client } : {}) },
  });
  const cwd = join(home, "worktrees", "repo");
  mkdirSync(cwd, { recursive: true });
  const env = { PATH: process.env.PATH ?? "", HOME: home, INFINITARY_CLAUDE_CLI: stub };
  const factory = createClaudeSessionFactory({
    configDir: join(home, ".claude"),
    env: () => env,
    clock: { now: () => Date.now(), register: () => () => {} },
    log: () => {},
    records: (dir) => {
      const store = new SessionRecordStore(dir);
      stores.push(store);
      return store;
    },
    ...(sdkQuery ? { query: sdkQuery } : {}),
  });
  const spec = crewmateSessionSpec(
    appPathsFor(join(home, "app")),
    {
      ...crewmateToolDelegate(),
      machineId: LOCAL_MACHINE_ID,
      cwd,
      model: { provider: CLAUDE_MODEL_PROVIDER, id: MODEL },
    },
    { backend: "claude", accountId: "acct_claude_command_output" },
  );
  let served: string | undefined;
  api.answer((request, res) => {
    const result = (request.body.messages ?? [])
      .flatMap((message) => (Array.isArray(message.content) ? (message.content as Block[]) : []))
      .find((block) => block.type === "tool_result");
    if (result) {
      served = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
      answerText(request, res, "Done.");
      return;
    }
    beginAnthropicStream(res, 42, request.n);
    writeAnthropicToolUse(res, 0, {
      id: `toolu_${request.n}`,
      name: "Bash",
      args: { command: `printf %s '${output}'`, description: "Print the log" },
    });
    finishAnthropicStream(res, "tool_use", 7);
  });
  const session = await factory.open(spec);
  await session.prompt("Print the log.");
  session.dispose();
  await session.closed();
  if (served === undefined) throw new Error("The client sent no command result.");
  return served;
}

/** The SDK's query with the output limit taken out of the environment it is handed. */
const withClientDefault: ClaudeQueryFactory = ({ prompt, options }) => {
  const env = { ...options.env };
  delete env.BASH_MAX_OUTPUT_LENGTH;
  return query({ prompt, options: { ...options, env } });
};

/** Numbered lines, `bytes` long in all. */
function log(bytes: number): string {
  let text = "";
  for (let line = 1; text.length < bytes; line += 1) text += `line ${line} of the build log\n`;
  return `${text.slice(0, bytes - 1)}.`;
}

describe("a Claude crewmate's command output", () => {
  it("is served whole up to 15,000 bytes, and past them names the file that holds all of it", async () => {
    const whole = log(15_000);
    expect(await servedFor(whole)).toContain(whole);

    const long = log(15_001);
    const cut = await servedFor(long);
    expect(cut).not.toContain(long);
    expect(cut).toContain("line 1 of the build log");
    const saved = /Full output saved to: (.+)/.exec(cut)?.[1];
    expect(saved, "the cut answer names the saved file").toBeDefined();
    expect(readFileSync(saved as string, "utf8")).toBe(long);

    expect(await servedFor(long, withClientDefault)).toContain(long);
  });
});
