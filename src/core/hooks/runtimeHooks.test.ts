import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import type { PolicyHooks } from "@shared/managedPolicy";
import { Type } from "typebox";
import { afterAll, describe, expect, it } from "vitest";
import { CrewGate } from "../antigravity/crewHooks";
import { claudeActionGate } from "../claude/claudeActionGate";
import { clientRunsOnce } from "../claude/claudeOrganizationHooks";
import { claudeModePolicy } from "../claude/claudePermissionMode";
import { gatePiCalls } from "../pi/piGate";
import { actionKey } from "../policy/actionOrder";
import type { SessionSpec } from "../session/session";
import { boundTool } from "../session/tools";
import { organizationRuns } from "./organizationHooks";

/**
 * INF-11292's approved plan, part personal-hooks: "with Hooks on, a
 * crewmate on Claude, a Pi model and Antigravity is stopped before a call a
 * turned-on hook denies, reads an after-call hook's words in that call's
 * result", through each runtime's own entry points: Claude's PreToolUse and
 * PostToolUse, Pi's beforeToolCall and afterToolCall, and Antigravity's
 * permission ask and the app's after-call run. Each hook is a real shell
 * command reading Claude Code's input; the home answers Full access.
 */

const work = mkdtempSync(join(tmpdir(), "inf-hook-runtimes-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Refuses a bulk delete, read from Claude Code's input whatever the runtime named the call. */
const GUARD: HookRun = {
  id: "user-guard",
  name: "Claude Code user settings: guard",
  event: "PreToolUse",
  matcher: "Bash",
  timeout: 10,
  parts: [
    `input=$(cat); case "$input" in *'"tool_name":"Bash"'*'rm -rf'*) echo "no bulk deletes" >&2; exit 2;; esac; exit 0`,
  ],
  files: [],
};

/** A type check after every edit that fails, as the issue's second commenter describes. */
const CHECK: HookRun = {
  id: "user-check",
  name: "Claude Code user settings: check",
  event: "PostToolUse",
  matcher: "Edit|Write",
  timeout: 10,
  parts: [`cat >/dev/null; echo "type check failed: 3 errors" >&2; exit 2`],
  files: [],
};

const hooks: NonNullable<SessionSpec["hooks"]> = {
  runs: () => [GUARD, CHECK],
  required: () => false,
  context: { copies: undefined, owner: "task-1" },
};

/**
 * A warning that lets the call go on: any non-zero exit but 2, which the
 * approved plan says "Runs; the crewmate reads its words".
 */
const WARN: HookRun = {
  id: "user-warn",
  name: "Claude Code user settings: warn",
  event: "PreToolUse",
  matcher: "Bash",
  timeout: 10,
  parts: [`cat >/dev/null; echo "this repository builds with make, not npm" >&2; exit 1`],
  files: [],
};
const WARNING = "this repository builds with make, not npm";
const warns: NonNullable<SessionSpec["hooks"]> = { ...hooks, runs: () => [WARN] };

/** The home's gate under Full access: it runs what it is asked, and keeps each ask. */
function home() {
  const asked: GateAction[] = [];
  const ask = async (action: GateAction): Promise<GateVerdict> => {
    asked.push(action);
    // A hook's stop is the home's stop too; anything else runs under Full access.
    if (action.hook && action.hook.answer !== "fail-result")
      return {
        run: false,
        step: "hook",
        key: actionKey(action),
        text: `stopped: ${action.hook.words}`,
      };
    return { run: true, step: "full", key: actionKey(action) };
  };
  return { asked, ask };
}

const signal = new AbortController().signal;

describe("Claude", () => {
  const pre = (tool: string, input: unknown) => ({
    hook_event_name: "PreToolUse" as const,
    tool_name: tool,
    tool_input: input,
    tool_use_id: "u1",
    session_id: "s",
    transcript_path: "/t",
    cwd: work,
  });

  it("denies a call a hook denies, and lets another through", async () => {
    const { ask, asked } = home();
    const gate = claudeActionGate({
      cwd: work,
      approval: () => ({ mode: "full" }),
      ask,
      clientMode: () => "bypassPermissions",
      hooks: { ...hooks, sessionId: () => "s" },
    });
    const out = await gate.hook(pre("Bash", { command: "rm -rf build" }) as never, "u1", {
      signal,
    });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(JSON.stringify(out)).toContain("no bulk deletes");
    expect(asked[0]?.hook).toMatchObject({ answer: "deny" });
    expect(await gate.hook(pre("Bash", { command: "ls" }) as never, "u2", { signal })).toEqual({});
  });

  it("runs a call a hook warns about, and gives the model the warning", async () => {
    const { ask } = home();
    const gate = claudeActionGate({
      cwd: work,
      approval: () => ({ mode: "full" }),
      ask,
      clientMode: () => "bypassPermissions",
      hooks: { ...warns, sessionId: () => "s" },
    });
    const out = await gate.hook(pre("Bash", { command: "npm test" }) as never, "u4", { signal });
    expect(out).toMatchObject({ hookSpecificOutput: { hookEventName: "PreToolUse" } });
    expect(out).not.toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(JSON.stringify(out)).toContain(WARNING);
  });

  it("gives the model an after-call hook's words with the call's result", async () => {
    const { ask } = home();
    const gate = claudeActionGate({
      cwd: work,
      approval: () => ({ mode: "full" }),
      ask,
      clientMode: () => "bypassPermissions",
      hooks: { ...hooks, sessionId: () => "s" },
    });
    const out = await gate.after(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: join(work, "a.ts"), old_string: "a", new_string: "b" },
        tool_response: {},
        tool_use_id: "u3",
        session_id: "s",
        transcript_path: "/t",
        cwd: work,
      } as never,
      "u3",
      { signal },
    );
    expect(out).toMatchObject({ decision: "block" });
    expect(JSON.stringify(out)).toContain("type check failed: 3 errors");
  });
});

describe("Pi", () => {
  type Before = (context: unknown, signal?: AbortSignal) => Promise<unknown>;
  function agent(set = hooks) {
    const runtime: { beforeToolCall?: Before; afterToolCall?: Before } = {};
    const { ask, asked } = home();
    gatePiCalls(
      { agent: runtime as never, sessionId: "s" },
      {
        cwd: work,
        tools: [],
        approval: () => ({ mode: "full" }),
        actionGate: ask,
        hooks: set,
      },
    );
    return { runtime, asked };
  }

  it("blocks a shell call a hook denies, with the gate's words", async () => {
    const { runtime } = agent();
    const blocked = await runtime.beforeToolCall?.({
      toolCall: { name: "bash" },
      args: { command: "rm -rf build" },
    });
    expect(blocked).toMatchObject({ block: true });
    expect(JSON.stringify(blocked)).toContain("no bulk deletes");
    expect(
      await runtime.beforeToolCall?.({ toolCall: { name: "bash" }, args: { command: "ls" } }),
    ).toBeUndefined();
  });

  it("runs a shell call a hook warns about, and its result carries the warning", async () => {
    const { runtime } = agent(warns);
    const toolCall = { id: "t1", name: "bash" };
    const args = { command: "npm test" };
    expect(await runtime.beforeToolCall?.({ toolCall, args })).toBeUndefined();
    const result = await runtime.afterToolCall?.({
      toolCall,
      args,
      result: { content: [{ type: "text", text: "ok" }], isError: false },
    });
    expect(result).not.toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain(WARNING);
  });

  it("fails an edit's result with an after-call hook's words", async () => {
    const { runtime, asked } = agent();
    const result = await runtime.afterToolCall?.({
      toolCall: { name: "edit" },
      args: { path: "a.ts", oldText: "a", newText: "b" },
      result: { content: [{ type: "text", text: "edited" }], isError: false },
    });
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain("edited");
    expect(JSON.stringify(result)).toContain("type check failed: 3 errors");
    expect(asked.at(-1)?.hook).toMatchObject({ answer: "fail-result" });
  });
});

describe("Antigravity", () => {
  const OPTIONS = [
    { kind: "allow_once", optionId: "yes" },
    { kind: "reject_once", optionId: "no" },
  ];
  function crew(set = hooks) {
    const { ask } = home();
    return new CrewGate(() => ({
      cwd: work,
      approval: () => ({ mode: "full" }),
      actionGate: ask,
      tools: [],
      hooks: set,
      sessionId: "s",
    }));
  }

  it("runs a command a hook warns about, and the warning leads the next prompt", async () => {
    const gate = crew(warns);
    const call = { name: "run_command", kind: "execute", rawInput: { CommandLine: "npm test" } };
    expect(await gate.answer(call, OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "yes" },
    });
    expect(JSON.stringify(gate.words())).toContain(WARNING);
  });

  it("rejects a command a hook denies, and its words lead the next prompt", async () => {
    const gate = crew();
    const call = {
      name: "run_command",
      kind: "execute",
      rawInput: { CommandLine: "rm -rf build" },
    };
    expect(await gate.answer(call, OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "no" },
    });
    expect(JSON.stringify(gate.words())).toContain("no bulk deletes");
    const ls = { name: "run_command", kind: "execute", rawInput: { CommandLine: "ls" } };
    expect(await gate.answer(ls, OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "yes" },
    });
  });

  it("ends the turn on a finished edit an after-call hook fails, with its words in the next prompt", async () => {
    const gate = crew();
    const edit = {
      name: "replace_file_content",
      kind: "edit",
      rawInput: { TargetFile: join(work, "a.ts") },
    };
    gate.began("c1", edit);
    const ended = new Promise<void>((resolve) => gate.ended("c1", "edited", resolve));
    await ended;
    expect(JSON.stringify(gate.words())).toContain("type check failed: 3 errors");
  });
});

/**
 * Issue #15, phase 1, testing decisions: "Prove the actual tool names,
 * denial and recovery for Claude, Pi and Antigravity, including nested calls
 * on each supported delegation route", and "Show an app-side denial despite
 * a matching client-managed command". While the organization requires hook
 * answers and no organization hook covers a call, a shell command and an
 * edit stop at each runtime's own entry point, while a read and the app's
 * own report tool, the route a crewmate reports by, still run.
 */
describe("while the organization requires hook answers", () => {
  const required: NonNullable<SessionSpec["hooks"]> = {
    runs: () => [],
    required: () => true,
    context: { copies: undefined, owner: "task-1" },
  };
  const NO_HOOK = "no organization hook written for this computer covers";
  const report = boundTool({
    name: "report",
    label: "Report",
    description: "Report to the first mate.",
    parameters: Type.Object({}),
    run: () => ({ text: "reported" }),
  });

  describe("Claude", () => {
    const pre = (tool: string, input: unknown, nested: object = {}) => ({
      hook_event_name: "PreToolUse" as const,
      tool_name: tool,
      tool_input: input,
      tool_use_id: "u1",
      session_id: "s",
      transcript_path: "/t",
      cwd: work,
      ...nested,
    });
    const gateWith = (set: NonNullable<SessionSpec["hooks"]>) =>
      claudeActionGate({
        cwd: work,
        approval: () => ({ mode: "full" }),
        ask: home().ask,
        clientMode: () => "bypassPermissions",
        hooks: { ...set, sessionId: () => "s" },
      });

    it("denies a shell command, an edit and a subagent's shell command, and runs a read and the report tool", async () => {
      const gate = gateWith(required);
      for (const call of [
        pre("Bash", { command: "git push" }),
        pre("Edit", { file_path: join(work, "a.ts"), old_string: "a", new_string: "b" }),
        // A subagent's calls reach the same PreToolUse callback, named by its agent fields.
        pre("Bash", { command: "git push" }, { agent_id: "sub-1", agent_type: "general-purpose" }),
      ]) {
        const out = await gate.hook(call as never, "u1", { signal });
        expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
        expect(JSON.stringify(out)).toContain(NO_HOOK);
      }
      expect(
        await gate.hook(pre("Read", { file_path: join(work, "a.ts") }) as never, "u2", { signal }),
      ).toEqual({});
      expect(
        await gate.hook(pre("mcp__infinitary__report", {}) as never, "u3", { signal }),
      ).toEqual({});
    });

    it("denies on a broken organization hook that the client's managed tier also holds", async () => {
      const guard = join(work, "client-held-guard.sh");
      writeFileSync(guard, `#!/bin/sh\ncat >/dev/null\necho "guard config missing" >&2\nexit 1\n`);
      chmodSync(guard, 0o755);
      const policy: PolicyHooks = {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: guard }] }],
      };
      const { clientHooks } = claudeModePolicy({ hooks: policy } as Settings);
      const gate = gateWith({
        ...required,
        runs: clientRunsOnce(() => organizationRuns(policy), clientHooks, required.required),
      });
      const out = await gate.hook(pre("Bash", { command: "git push" }) as never, "u4", { signal });
      expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
      expect(JSON.stringify(out)).toContain("guard config missing");
    });
  });

  describe("Pi", () => {
    type Before = (context: unknown, signal?: AbortSignal) => Promise<unknown>;

    it("blocks a shell command and an edit, and runs a read and the report tool", async () => {
      const runtime: { beforeToolCall?: Before } = {};
      gatePiCalls(
        { agent: runtime as never, sessionId: "s" },
        {
          cwd: work,
          tools: [report],
          approval: () => ({ mode: "full" }),
          actionGate: home().ask,
          hooks: required,
        },
      );
      for (const [name, args] of [
        ["bash", { command: "git push" }],
        ["write", { path: "a.ts", content: "a" }],
      ] as const) {
        const blocked = await runtime.beforeToolCall?.({ toolCall: { name }, args });
        expect(blocked).toMatchObject({ block: true });
        expect(JSON.stringify(blocked)).toContain(NO_HOOK);
      }
      expect(
        await runtime.beforeToolCall?.({ toolCall: { name: "read" }, args: { path: "a.ts" } }),
      ).toBeUndefined();
      expect(
        await runtime.beforeToolCall?.({ toolCall: { name: "report" }, args: {} }),
      ).toBeUndefined();
    });
  });

  describe("Antigravity", () => {
    const OPTIONS = [
      { kind: "allow_once", optionId: "yes" },
      { kind: "reject_once", optionId: "no" },
    ];

    it("rejects a command and an edit, and allows a read and the report tool", async () => {
      const gate = new CrewGate(() => ({
        cwd: work,
        approval: () => ({ mode: "full" }),
        actionGate: home().ask,
        tools: [report],
        hooks: required,
        sessionId: "s",
      }));
      const answer = (call: object) => gate.answer(call, OPTIONS);
      const chose = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });
      expect(
        await answer({
          name: "run_command",
          kind: "execute",
          rawInput: { CommandLine: "git push" },
        }),
      ).toEqual(chose("no"));
      expect(
        await answer({
          name: "write_to_file",
          kind: "edit",
          rawInput: { TargetFile: join(work, "a.ts"), CodeContent: "a" },
        }),
      ).toEqual(chose("no"));
      expect(JSON.stringify(gate.words())).toContain(NO_HOOK);
      expect(
        await answer({
          name: "view_file",
          kind: "read",
          rawInput: { AbsolutePath: join(work, "a.ts") },
        }),
      ).toEqual(chose("yes"));
      expect(await answer({ name: "mcp_infinitary_report", kind: "other", rawInput: {} })).toEqual(
        chose("yes"),
      );
    });
  });
});
