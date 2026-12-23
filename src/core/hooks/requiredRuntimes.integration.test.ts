import { join } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { PolicyHooks } from "@shared/managedPolicy";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { installedGuard } from "../../../tests/helpers/hookGuard";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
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
 * Issue #15, phase 1, testing decisions: "Prove the actual tool names,
 * denial and recovery for Claude, Pi and Antigravity, including nested calls
 * on each supported delegation route", and "Show an app-side denial despite
 * a matching client-managed command". While the organization requires hook
 * answers, its guard under the matcher docs/hooks.md gives is asked before
 * a shell command and an edit at each runtime's own entry point, by the
 * name Claude Code gives the call; while the guard is broken they stop, and
 * once it answers clean they run; with no organization hook at all they
 * stop too, as no clean answer covers them. A read and the app's own report
 * tool, the route a crewmate reports by, never reach the guard and run
 * throughout. The guard is a real script at an absolute path.
 */

/** The matcher docs/hooks.md, "Required hook answers", tells an administrator to use. */
const MATCHER =
  "^(?!(?:Read|Grep|Glob|LS|NotebookRead|TodoWrite|TodoRead|ToolSearch)$|mcp__infinitary__)";
const BROKEN = "guard config missing";

const work = scratchDir("inf-required-runtimes-");
const signal = new AbortController().signal;

/** The organization's guard, broken until `refuse(false)`, under `MATCHER`, while answers are required. */
function required() {
  const guard = installedGuard(BROKEN, { refusing: true, exit: 1 });
  const policy: PolicyHooks = {
    PreToolUse: [{ matcher: MATCHER, hooks: [{ type: "command", command: guard.command }] }],
  };
  const hooks: NonNullable<SessionSpec["hooks"]> = {
    runs: () => organizationRuns(policy),
    required: () => true,
    context: { copies: undefined, owner: "task-1" },
  };
  return {
    guard,
    policy,
    hooks,
    /** The tool name of each call the guard was asked about, in order. */
    asked: () => guard.calls().map((call) => call.tool_name),
  };
}

/** Answers required with no organization hook at all, so nothing covers a call. */
const uncovered: NonNullable<SessionSpec["hooks"]> = {
  runs: () => organizationRuns(undefined),
  required: () => true,
  context: { copies: undefined, owner: "task-1" },
};
const UNCOVERED = (tool: string) => `no organization hook written for this computer covers ${tool}`;

/** The home's gate under Full access: a hook's stop is its stop too, and anything else runs. */
async function ask(action: GateAction): Promise<GateVerdict> {
  if (action.hook && action.hook.answer !== "fail-result")
    return { run: false, step: "hook", key: actionKey(action), text: action.hook.words };
  return { run: true, step: "full", key: actionKey(action) };
}

const report = boundTool({
  name: "report",
  label: "Report",
  description: "Report to the first mate.",
  parameters: Type.Object({}),
  run: () => ({ text: "reported" }),
});

describe("Claude while the organization requires hook answers", () => {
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
  const gateWith = (hooks: NonNullable<SessionSpec["hooks"]>) =>
    claudeActionGate({
      cwd: work,
      approval: () => ({ mode: "full" }),
      ask,
      clientMode: () => "bypassPermissions",
      hooks: { ...hooks, sessionId: () => "s" },
    });

  it("stops a shell command, an edit and a subagent's shell command on a broken guard and runs them once it answers, while a read and the report tool never ask", async () => {
    const t = required();
    const gate = gateWith(t.hooks);
    const protectedCalls = [
      pre("Bash", { command: "git push" }),
      pre("Edit", { file_path: join(work, "a.ts"), old_string: "a", new_string: "b" }),
      // A subagent's calls reach the same PreToolUse callback, named by its agent fields.
      pre("Bash", { command: "git push" }, { agent_id: "sub-1", agent_type: "general-purpose" }),
    ];
    const free = async () => {
      expect(
        await gate.hook(pre("Read", { file_path: join(work, "a.ts") }) as never, "u2", { signal }),
      ).toEqual({});
      expect(
        await gate.hook(pre("mcp__infinitary__report", {}) as never, "u3", { signal }),
      ).toEqual({});
    };

    for (const call of protectedCalls) {
      const out = await gate.hook(call as never, "u1", { signal });
      expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
      expect(JSON.stringify(out)).toContain(`it exited with code 1: ${BROKEN}`);
    }
    await free();
    t.guard.refuse(false);
    for (const call of protectedCalls)
      expect(await gate.hook(call as never, "u1", { signal })).toEqual({});
    await free();

    expect(t.asked()).toEqual(["Bash", "Edit", "Bash", "Bash", "Edit", "Bash"]);
  });

  it("stops a shell command, an edit and a subagent's shell command with no organization hook, while a read and the report tool run", async () => {
    const gate = gateWith(uncovered);
    const calls = [
      ["Bash", pre("Bash", { command: "git push" })],
      ["Edit", pre("Edit", { file_path: join(work, "a.ts"), old_string: "a", new_string: "b" })],
      [
        "Bash",
        pre("Bash", { command: "git push" }, { agent_id: "sub-1", agent_type: "general-purpose" }),
      ],
    ] as const;

    for (const [tool, call] of calls) {
      const out = await gate.hook(call as never, "u1", { signal });
      expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
      expect(JSON.stringify(out)).toContain(UNCOVERED(tool));
    }
    expect(
      await gate.hook(pre("Read", { file_path: join(work, "a.ts") }) as never, "u2", { signal }),
    ).toEqual({});
    expect(await gate.hook(pre("mcp__infinitary__report", {}) as never, "u3", { signal })).toEqual(
      {},
    );
  });

  it("stops a call on a broken guard that the client's managed tier also holds", async () => {
    const t = required();
    const { clientHooks } = claudeModePolicy({
      hooks: t.policy,
    } as Parameters<typeof claudeModePolicy>[0]);
    const gate = gateWith({
      ...t.hooks,
      runs: clientRunsOnce(() => organizationRuns(t.policy), clientHooks, t.hooks.required),
    });

    const out = await gate.hook(pre("Bash", { command: "git push" }) as never, "u4", { signal });

    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(JSON.stringify(out)).toContain(BROKEN);
    expect(t.asked()).toEqual(["Bash"]);
  });
});

describe("Pi while the organization requires hook answers", () => {
  type Before = (context: unknown, signal?: AbortSignal) => Promise<unknown>;
  const protectedCalls = [
    { toolCall: { name: "bash" }, args: { command: "git push" } },
    { toolCall: { name: "write" }, args: { path: "a.ts", content: "a" } },
  ];
  function gated(hooks: NonNullable<SessionSpec["hooks"]>) {
    const runtime: { beforeToolCall?: Before } = {};
    gatePiCalls(
      { agent: runtime as never, sessionId: "s" },
      {
        cwd: work,
        tools: [report],
        approval: () => ({ mode: "full" }),
        actionGate: ask,
        hooks,
      },
    );
    return runtime;
  }

  it("blocks a shell command and an edit with no organization hook, while a read and the report tool run", async () => {
    const runtime = gated(uncovered);

    for (const [call, tool] of [
      [protectedCalls[0], "Bash"],
      [protectedCalls[1], "Write"],
    ] as const)
      expect(await runtime.beforeToolCall?.(call)).toMatchObject({
        block: true,
        reason: expect.stringContaining(UNCOVERED(tool)),
      });
    expect(
      await runtime.beforeToolCall?.({ toolCall: { name: "read" }, args: { path: "a.ts" } }),
    ).toBeUndefined();
    expect(
      await runtime.beforeToolCall?.({ toolCall: { name: "report" }, args: {} }),
    ).toBeUndefined();
  });

  it("blocks a shell command and an edit on a broken guard and runs them once it answers, while a read and the report tool never ask", async () => {
    const t = required();
    const runtime = gated(t.hooks);
    const free = async () => {
      expect(
        await runtime.beforeToolCall?.({ toolCall: { name: "read" }, args: { path: "a.ts" } }),
      ).toBeUndefined();
      expect(
        await runtime.beforeToolCall?.({ toolCall: { name: "report" }, args: {} }),
      ).toBeUndefined();
    };

    for (const call of protectedCalls) {
      const blocked = await runtime.beforeToolCall?.(call);
      expect(blocked).toMatchObject({ block: true });
      expect(JSON.stringify(blocked)).toContain(`it exited with code 1: ${BROKEN}`);
    }
    await free();
    t.guard.refuse(false);
    for (const call of protectedCalls) expect(await runtime.beforeToolCall?.(call)).toBeUndefined();
    await free();

    expect(t.asked()).toEqual(["Bash", "Write", "Bash", "Write"]);
  });
});

describe("Antigravity while the organization requires hook answers", () => {
  const OPTIONS = [
    { kind: "allow_once", optionId: "yes" },
    { kind: "reject_once", optionId: "no" },
  ];
  const chose = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

  const protectedCalls = [
    { name: "run_command", kind: "execute", rawInput: { CommandLine: "git push" } },
    {
      name: "write_to_file",
      kind: "edit",
      rawInput: { TargetFile: join(work, "a.ts"), CodeContent: "a" },
    },
  ];
  const gated = (hooks: NonNullable<SessionSpec["hooks"]>) =>
    new CrewGate(() => ({
      cwd: work,
      approval: () => ({ mode: "full" }),
      actionGate: ask,
      tools: [report],
      hooks,
      sessionId: "s",
    }));

  it("rejects a command and an edit with no organization hook, while a read and the report tool run", async () => {
    const gate = gated(uncovered);
    const answer = (call: object) => gate.answer(call, OPTIONS);

    for (const call of protectedCalls) expect(await answer(call)).toEqual(chose("no"));
    const words = JSON.stringify(gate.words());
    expect(words).toContain(UNCOVERED("Bash"));
    expect(words).toContain(UNCOVERED("Write"));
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

  it("rejects a command and an edit on a broken guard and allows them once it answers, while a read and the report tool never ask", async () => {
    const t = required();
    const gate = gated(t.hooks);
    const answer = (call: object) => gate.answer(call, OPTIONS);
    const free = async () => {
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
    };

    for (const call of protectedCalls) expect(await answer(call)).toEqual(chose("no"));
    expect(JSON.stringify(gate.words())).toContain(`it exited with code 1: ${BROKEN}`);
    await free();
    t.guard.refuse(false);
    for (const call of protectedCalls) expect(await answer(call)).toEqual(chose("yes"));
    await free();

    expect(t.asked()).toEqual(["Bash", "Write", "Bash", "Write"]);
  });
});
