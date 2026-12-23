import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatePass } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import type { PolicyHooks } from "@shared/managedPolicy";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { afterCall, beforeCall, type CrewHooks } from "./hookStep";
import { organizationRuns } from "./organizationHooks";

/**
 * Issue #15, phase 1: while the organization's `requireHookAnswers` holds on
 * the computer that runs a call, every crewmate call but a read or the app's
 * own tool runs only after a clean answer from an organization hook written
 * for this system that covers it; "unknown, malformed, conflicting or
 * truncated output", "failed starts, cancellation, timeout, crashes and any
 * other exit" stop it; "deny wins over ask, and ask wins over allow or a
 * neutral answer"; personal and after-call hooks cannot cover a call; a hook
 * for another system is never run or counted; with the choice off, nothing
 * changes. Each hook is a real script at an absolute path, as an
 * administrator installs one.
 */

// Integration budget (docs/test-cohorts.md): a real hook per case, one past its 1 s time limit.
vi.setConfig({ testTimeout: 15_000 });

let root: string;
let installed: string;
let work: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "inf-required-answers-"));
  installed = join(root, "opt", "company", "hooks");
  work = join(root, "work");
  mkdirSync(installed, { recursive: true });
  mkdirSync(work, { recursive: true });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

let named = 0;
function script(body: string): string {
  named += 1;
  const path = join(installed, `hook-${named}.sh`);
  writeFileSync(path, `#!/bin/sh\ncat >/dev/null\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A script that prints `text` exactly and exits 0. */
function prints(text: string): string {
  const data = join(installed, `out-${named + 1}.txt`);
  writeFileSync(data, text);
  return script(`cat '${data}'`);
}

const preToolUse = (command: string, matcher = "Bash", timeout?: number): PolicyHooks => ({
  PreToolUse: [{ matcher, hooks: [{ type: "command", command, ...(timeout ? { timeout } : {}) }] }],
});

const joined = (...sets: PolicyHooks[]): PolicyHooks => ({
  PreToolUse: sets.flatMap((set) => set.PreToolUse ?? []),
  PostToolUse: sets.flatMap((set) => set.PostToolUse ?? []),
});

/** A hook the person turned on, which runs after the organization's. */
function personal(command: string): HookRun {
  return {
    id: `personal-${command}`,
    name: `Mine: ${command}`,
    event: "PreToolUse",
    matcher: "Bash",
    timeout: 5,
    parts: [command],
    files: [],
  };
}

function crew(policy: PolicyHooks, required: boolean, mine: HookRun[] = []): CrewHooks {
  return {
    runs: () => [...organizationRuns(policy), ...mine],
    required: () => required,
    context: { copies: undefined, owner: "task-1" },
    sessionId: () => "session-1",
  };
}

type Outcome = "runs" | "deny" | "ask";

async function outcome(
  hooks: CrewHooks,
  options: { pass?: GatePass; signal?: AbortSignal; tool?: string } = {},
): Promise<{ outcome: Outcome; words: string }> {
  const { stop } = await beforeCall(
    hooks,
    "claude",
    work,
    options.tool ?? "Bash",
    { command: "git push" },
    {
      ...(options.pass ? { pass: options.pass } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
  return { outcome: stop ? stop.answer : "runs", words: stop?.words ?? "" };
}

const answer = (json: string) => prints(json);
const allowJson = JSON.stringify({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
});

describe("a covering organization hook's answer", () => {
  // [case, hooks, outcome while required, outcome with the choice off, words while required]
  const rows: [string, () => PolicyHooks, Outcome, Outcome, string?][] = [
    ["no hook at all", () => ({}), "deny", "runs", "no organization hook"],
    [
      "a hook whose matcher takes another tool",
      () => preToolUse(script("exit 0"), "Write"),
      "deny",
      "runs",
      "no organization hook",
    ],
    [
      "only an after-call hook",
      () => ({
        PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: script("exit 0") }] }],
      }),
      "deny",
      "runs",
      "no organization hook",
    ],
    ["exit 0 with no output", () => preToolUse(script("exit 0")), "runs", "runs"],
    ["exit 0 with only whitespace", () => preToolUse(prints(" \n\t\n")), "runs", "runs"],
    ["an allow decision", () => preToolUse(answer(allowJson)), "runs", "runs"],
    [
      "the older approve decision",
      () => preToolUse(answer('{"decision":"approve"}')),
      "runs",
      "runs",
    ],
    ["an empty object, no decision", () => preToolUse(answer("{}")), "runs", "runs"],
    ["continue true", () => preToolUse(answer('{"continue":true}')), "runs", "runs"],
    [
      "a block decision",
      () => preToolUse(answer('{"decision":"block","reason":"no pushes"}')),
      "deny",
      "deny",
      "no pushes",
    ],
    [
      "a deny permission decision",
      () =>
        preToolUse(
          answer(
            '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"main is frozen"}}',
          ),
        ),
      "deny",
      "deny",
      "main is frozen",
    ],
    [
      "an ask permission decision",
      () =>
        preToolUse(
          answer(
            '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"a person decides"}}',
          ),
        ),
      "ask",
      "ask",
      "a person decides",
    ],
    [
      "continue false",
      () => preToolUse(answer('{"continue":false,"stopReason":"halted"}')),
      "deny",
      "deny",
      "halted",
    ],
    [
      "exit 2",
      () => preToolUse(script(`echo "pushes need review" >&2; exit 2`)),
      "deny",
      "deny",
      "pushes need review",
    ],
    [
      "output that is not JSON",
      () => preToolUse(answer("looks fine to me")),
      "deny",
      "runs",
      "JSON object",
    ],
    ["a JSON array", () => preToolUse(answer("[1]")), "deny", "runs", "JSON object"],
    [
      "two JSON objects",
      () => preToolUse(answer('{"decision":"approve"}{"decision":"approve"}')),
      "deny",
      "runs",
      "JSON object",
    ],
    [
      "JSON cut short",
      () => preToolUse(answer('{"decision":"appr')),
      "deny",
      "runs",
      "JSON object",
    ],
    [
      "an unknown decision",
      () => preToolUse(answer('{"decision":"maybe"}')),
      "deny",
      "runs",
      "decision",
    ],
    [
      "a decision that is not text",
      () => preToolUse(answer('{"decision":true}')),
      "deny",
      "runs",
      "decision",
    ],
    [
      "an unknown permission decision",
      () => preToolUse(answer('{"hookSpecificOutput":{"permissionDecision":"defer"}}')),
      "deny",
      "runs",
      "permissionDecision",
    ],
    [
      "an allow and a deny in one answer",
      () =>
        preToolUse(
          answer('{"decision":"approve","hookSpecificOutput":{"permissionDecision":"deny"}}'),
        ),
      "deny",
      "deny",
      "disagree",
    ],
    [
      "an allow and an ask in one answer",
      () =>
        preToolUse(
          answer('{"decision":"approve","hookSpecificOutput":{"permissionDecision":"ask"}}'),
        ),
      "deny",
      "ask",
      "disagree",
    ],
    // JSON.parse keeps a repeated member's last value, so each of these would otherwise answer clean.
    [
      "a block then an approve under one decision field",
      () => preToolUse(answer('{"decision":"block","decision":"approve"}')),
      "deny",
      "runs",
      '"decision" field more than once',
    ],
    [
      "a deny then an allow under one permission decision",
      () =>
        preToolUse(
          answer(
            '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecision":"allow"}}',
          ),
        ),
      "deny",
      "runs",
      '"permissionDecision" field more than once',
    ],
    [
      "a deny's hookSpecificOutput then an empty one",
      () =>
        preToolUse(
          answer('{"hookSpecificOutput":{"permissionDecision":"deny"},"hookSpecificOutput":{}}'),
        ),
      "deny",
      "runs",
      '"hookSpecificOutput" field more than once',
    ],
    [
      "continue false then continue true",
      () => preToolUse(answer('{"continue":false,"continue":true}')),
      "deny",
      "runs",
      '"continue" field more than once',
    ],
    // An empty string is a JSON member name too, repeated before the decision it would hide.
    [
      "a repeated empty name before a block then an approve",
      () => preToolUse(answer('{"":1,"":2,"decision":"block","decision":"approve"}')),
      "deny",
      "runs",
      '"" field more than once',
    ],
    [
      "a repeated empty name inside hookSpecificOutput before a deny then an allow",
      () =>
        preToolUse(
          answer(
            '{"hookSpecificOutput":{"":1,"":2,"permissionDecision":"deny","permissionDecision":"allow"}}',
          ),
        ),
      "deny",
      "runs",
      '"" field more than once',
    ],
    [
      "continue that is not true or false",
      () => preToolUse(answer('{"continue":"no"}')),
      "deny",
      "runs",
      "continue",
    ],
    [
      "hookSpecificOutput that is not an object",
      () => preToolUse(answer('{"hookSpecificOutput":"allow"}')),
      "deny",
      "runs",
      "hookSpecificOutput",
    ],
    [
      "exit 1",
      () => preToolUse(script(`echo "lint warning" >&2; exit 1`)),
      "deny",
      "runs",
      "code 1",
    ],
    ["exit 3", () => preToolUse(script("exit 3")), "deny", "runs", "code 3"],
    [
      "an answer past 64 KiB",
      () => preToolUse(answer(JSON.stringify({ decision: "approve", reason: "x".repeat(70_000) }))),
      "deny",
      "runs",
      "64 KiB",
    ],
    [
      "output that is not UTF-8",
      () => preToolUse(script(`printf '{"reason":"\\377"}'`)),
      "deny",
      "runs",
      "UTF-8",
    ],
    [
      "a hook past its time limit",
      () => preToolUse(script("sleep 5"), "Bash", 1),
      "deny",
      "deny",
      "time limit",
    ],
    // The system shell that runs the line reports its program's crash as 128 plus the signal's number.
    ["a hook that crashes", () => preToolUse(script("kill -9 $$")), "deny", "runs", "code 137"],
    [
      "a program that is not there",
      () => preToolUse(join(installed, "missing.sh")),
      "deny",
      "deny",
      "could not start",
    ],
    [
      "an allow beside an ask",
      () =>
        joined(
          preToolUse(answer(allowJson)),
          preToolUse(answer('{"hookSpecificOutput":{"permissionDecision":"ask"}}')),
        ),
      "ask",
      "ask",
    ],
    [
      "an ask beside a deny",
      () =>
        joined(
          preToolUse(answer('{"hookSpecificOutput":{"permissionDecision":"ask"}}')),
          preToolUse(script("exit 2")),
        ),
      "deny",
      "deny",
    ],
    [
      "an allow beside output it cannot read",
      () => joined(preToolUse(answer(allowJson)), preToolUse(answer("not json"))),
      "deny",
      "runs",
      "JSON object",
    ],
  ];

  it.each(rows)("%s", async (_case, policy, required, off, words) => {
    const hooks = policy();
    const on = await outcome(crew(hooks, true));
    expect(on.outcome).toBe(required);
    if (words) expect(on.words).toContain(words);
    expect((await outcome(crew(hooks, false))).outcome).toBe(off);
  });

  it("stops a call whose hook is cancelled", async () => {
    const hooks = preToolUse(script("sleep 5"));
    const stop = new AbortController();
    const asked = outcome(crew(hooks, true), { signal: stop.signal });
    setTimeout(() => stop.abort(), 200);
    expect(await asked).toEqual({ outcome: "deny", words: expect.stringContaining("cancelled") });
  });
});

describe("which calls need a covering hook", () => {
  it.each([
    ["a read", "read", "runs"],
    ["one of the app's own tools", "app", "runs"],
    ["an edit inside the working copy", "edit", "deny"],
    ["any other call", undefined, "deny"],
  ] as const)("%s with no hook", async (_case, pass, want) => {
    expect((await outcome(crew({}, true), pass ? { pass } : {})).outcome).toBe(want);
  });

  it("still lets a hook that covers a read stop it, by the rules that hold with the choice off", async () => {
    const stops = preToolUse(script(`echo "no reading secrets" >&2; exit 2`), "Read");
    expect(await outcome(crew(stops, true), { pass: "read", tool: "Read" })).toEqual({
      outcome: "deny",
      words: expect.stringContaining("no reading secrets"),
    });
    const warns = preToolUse(script(`echo "slow disk" >&2; exit 1`), "Read");
    expect((await outcome(crew(warns, true), { pass: "read", tool: "Read" })).outcome).toBe("runs");
  });

  it("never counts a person's hook as covering", async () => {
    const mine = personal(script("exit 0"));
    expect((await outcome(crew({}, true, [mine]))).outcome).toBe("deny");
  });

  it("runs the person's hooks after a clean organization answer, and their stop still stops", async () => {
    const mine = personal(script(`echo "not on Fridays" >&2; exit 2`));
    expect(await outcome(crew(preToolUse(script("exit 0")), true, [mine]))).toEqual({
      outcome: "deny",
      words: expect.stringContaining("not on Fridays"),
    });
  });

  it("reads the choice at each call, so a policy lifted mid-session lifts the requirement", async () => {
    let required = true;
    const hooks: CrewHooks = { ...crew({}, true), required: () => required };
    expect((await outcome(hooks)).outcome).toBe("deny");
    required = false;
    expect((await outcome(hooks)).outcome).toBe("runs");
  });
});

describe("a hook written for another system", () => {
  const windowsOnly = String.raw`C:\Tools\guard.exe`;

  it("is not run or counted, so a call it alone would cover has no covering hook", async () => {
    const { outcome: was, words } = await outcome(crew(preToolUse(windowsOnly), true));
    expect(was).toBe("deny");
    expect(words).toContain("no organization hook");
  });

  it("is not run beside a hook for this system, which answers alone", async () => {
    const hooks = joined(preToolUse(windowsOnly), preToolUse(script("exit 0")));
    expect((await outcome(crew(hooks, true))).outcome).toBe("runs");
  });

  it("is not run after a call", async () => {
    const hooks: PolicyHooks = {
      PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: windowsOnly }] }],
    };
    const after = await afterCall(crew(hooks, true), "claude", work, "Bash", {}, "ok");
    expect(after.fail).toBeUndefined();
  });

  it("is not run or counted when its drive path is written with forward slashes", async () => {
    const forward = "C:/Tools/guard.exe";
    const { outcome: was, words } = await outcome(crew(preToolUse(forward), true));
    expect(was).toBe("deny");
    expect(words).toContain("no organization hook");
    const beside = joined(preToolUse(forward), preToolUse(script("exit 0")));
    expect((await outcome(crew(beside, true))).outcome).toBe("runs");
  });

  it("is refused with the choice off when its drive path is written with forward slashes, as a file from the project's folder", async () => {
    const { outcome: was, words } = await outcome(crew(preToolUse("C:/Tools/guard.exe"), false));
    expect(was).toBe("deny");
    expect(words).toContain("project's folder");
  });

  // Issue #15 §3: "Preserve existing validation and refusal for invalid or ambiguous commands".
  it.each([
    [
      "a relative script after its interpreter",
      String.raw`C:\Tools\python.exe tools/guard.py`,
      undefined,
      "project's folder",
    ],
    [
      "a forward-slash drive path and a time limit past ten minutes",
      "C:/Tools/guard.exe",
      3600,
      "time limit",
    ],
  ])(
    "still stops the calls it covers, beside a clean hook for this system, when it has %s",
    async (_case, command, timeout, words) => {
      const hooks = joined(preToolUse(command, "Bash", timeout), preToolUse(script("exit 0")));
      const stopped = await outcome(crew(hooks, true));
      expect(stopped.outcome).toBe("deny");
      expect(stopped.words).toContain(words);
    },
  );

  it("runs as it always has with the choice off, and its failed start stops the call", async () => {
    expect((await outcome(crew(preToolUse(windowsOnly), false))).outcome).toBe("deny");
  });

  it("stops every call it covers when one line runs programs for both systems", async () => {
    const both = `${script("exit 0")} || ${windowsOnly}`;
    const { outcome: was, words } = await outcome(crew(preToolUse(both), true));
    expect(was).toBe("deny");
    expect(words).toContain("more than one system");
  });
});
