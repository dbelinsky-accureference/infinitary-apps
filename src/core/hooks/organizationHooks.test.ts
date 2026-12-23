import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SavedHooks } from "@shared/hooks";
import {
  type ManagedPolicy,
  type PolicyHooks,
  PolicyLocked,
  type PolicySource,
  policyOf,
} from "@shared/managedPolicy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResolveClaudeSettings } from "../claude/claudeAccess";
import { HomeHooks } from "./homeHooks";
import { afterCall, afterWords, beforeCall, type CrewHooks } from "./hookStep";
import { organizationRows, organizationRuns } from "./organizationHooks";

/**
 * INF-11292's approved plan, part organization-hooks: "The organization's
 * hooks run in the gate's hook step ahead of the person's, whether or not
 * Hooks is on, shown read-only in the Hooks list with their source; same
 * answers and fail-closed rule as part 1", and "allowManagedHooksOnly, true
 * turns the person's and projects' hooks off and read-only". Each hook is a
 * real shell script at an absolute path, as an administrator installs one.
 */

let root: string;
let home: string;
let work: string;
let installed: string;
let order: string;
let saved: SavedHooks;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inf-org-hooks-"));
  home = join(root, "home");
  work = join(root, "work");
  installed = join(root, "opt", "company", "hooks");
  order = join(root, "order.log");
  mkdirSync(join(home, ".claude", "hooks"), { recursive: true });
  mkdirSync(installed, { recursive: true });
  mkdirSync(work, { recursive: true });
  saved = { enabled: false, approved: [], written: [] };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function script(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\ncat >/dev/null\necho ${name} >> '${order}'\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The order the scripts ran in, by file name. */
function ran(): string[] {
  return existsSync(order) ? readFileSync(order, "utf8").split("\n").filter(Boolean) : [];
}

function pre(command: string, matcher = "Bash", extra: object = {}): PolicyHooks {
  return { PreToolUse: [{ matcher, hooks: [{ type: "command", command, ...extra }] }] };
}

function source(location: string, values: PolicySource["values"]): PolicySource {
  return {
    kind: "file",
    location,
    state: "read",
    values,
    unknownKeys: [],
    unknownValues: [],
  };
}

function store(personal: unknown, policy: () => ManagedPolicy): HomeHooks {
  const resolve: ResolveClaudeSettings = async () => ({
    effective: {},
    provenance: {},
    sources: [
      {
        source: "user" as never,
        settings: { hooks: personal } as never,
        path: join(home, ".claude", "settings.json"),
      },
    ],
  });
  return new HomeHooks({
    saved: { get: () => saved, set: (next) => (saved = next) },
    copies: join(root, "userData", "hooks", "files"),
    home,
    projects: () => [],
    now: () => 1_000,
    resolve,
    policy,
  });
}

function crewHooks(hooks: HomeHooks, policy: ManagedPolicy): CrewHooks {
  return {
    runs: () => hooks.runsFor(null, policy.effective),
    required: () => false,
    context: { copies: hooks.copies(), owner: "task-1" },
    sessionId: () => "session-1",
  };
}

async function turnOnPersonal(hooks: HomeHooks): Promise<void> {
  await hooks.change({ kind: "enabled", enabled: true });
  const [row] = (await hooks.view()).rows;
  if (!row) throw new Error("no hook listed");
  await hooks.change({ kind: "on", id: row.hook.id, fingerprint: row.hook.fingerprint });
}

describe("an organization's hooks at the gate", () => {
  it("stops a call with Hooks off, in the hook's words", async () => {
    const deny = script(installed, "deny.sh", `echo "no force pushes here" >&2; exit 2`);
    const policy = policyOf([source("/policy.json", { hooks: pre(deny) })]);
    const hooks = store({}, () => policy);
    expect(saved.enabled).toBe(false);
    const stopped = await beforeCall(crewHooks(hooks, policy), "pi", work, "bash", {
      command: "git push --force",
    });
    expect(stopped.stop?.answer).toBe("deny");
    expect(stopped.stop?.words).toContain("no force pushes here");
    expect(stopped.stop?.hook).toBe(`Organization policy: ${deny}`);
  });

  it("runs ahead of the person's hooks, and a stop leaves the person's unrun", async () => {
    const allow = script(installed, "org-allow.sh", "exit 0");
    const personal = script(join(home, ".claude", "hooks"), "mine.sh", "exit 0");
    let policy = policyOf([source("/policy.json", { hooks: pre(allow) })]);
    const hooks = store(
      { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: personal }] }] },
      () => policy,
    );
    await turnOnPersonal(hooks);
    const went = await beforeCall(crewHooks(hooks, policy), "claude", work, "Bash", {
      command: "ls",
    });
    expect(went.stop).toBeUndefined();
    expect(ran()).toEqual(["org-allow.sh", "mine.sh"]);

    rmSync(order);
    const deny = script(installed, "org-deny.sh", "exit 2");
    policy = policyOf([source("/policy.json", { hooks: pre(deny) })]);
    const stopped = await beforeCall(crewHooks(hooks, policy), "claude", work, "Bash", {
      command: "ls",
    });
    expect(stopped.stop?.answer).toBe("deny");
    expect(ran()).toEqual(["org-deny.sh"]);
  });

  it("runs every hook after a call, the organization's first, and names the organization when only it failed", async () => {
    const check = script(installed, "org-check.sh", `echo "licence header missing" >&2; exit 2`);
    const personal = script(join(home, ".claude", "hooks"), "mine.sh", "exit 0");
    const policy = policyOf([
      source("/policy.json", {
        hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: check }] }] },
      }),
    ]);
    const hooks = store(
      { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: personal }] }] },
      () => policy,
    );
    await turnOnPersonal(hooks);
    const after = await afterCall(
      crewHooks(hooks, policy),
      "claude",
      work,
      "Bash",
      { command: "ls" },
      "ok",
    );
    expect(ran()).toEqual(["org-check.sh", "mine.sh"]);
    expect(after.fail?.organization).toBe(true);
    expect(afterWords(after)).toContain("A hook the captain's organization set");
    expect(afterWords(after)).toContain("licence header missing");
  });

  it.each([
    ["a program found on the PATH", "guard.sh", {}, "not an absolute path"],
    [
      "a script read through an interpreter on the PATH",
      "python3 /opt/company/guard.py",
      {},
      "not an absolute path",
    ],
    [
      "a script on the PATH read through a Windows interpreter's own path",
      "C:\\Python312\\python.exe guard.py",
      {},
      "not an absolute path",
    ],
    ["a path inside the working copy", "hooks/guard.sh", {}, "project's folder"],
    [
      "the project's folder by Claude Code's variable",
      "$CLAUDE_PROJECT_DIR/guard.sh",
      {},
      "project's folder",
    ],
    [
      "a matcher that is not a regular expression",
      "INSTALLED",
      { matcher: "(" },
      "not a regular expression",
    ],
    ["a time limit past ten minutes", "INSTALLED", { timeout: 601 }, "time limit"],
  ])("stops every call it covers when it names %s", async (_case, command, extra, words) => {
    const guard = script(installed, "guard.sh", "exit 0");
    const named = command.replace("INSTALLED", guard);
    const { matcher, ...hook } = extra as { matcher?: string; timeout?: number };
    const policy = policyOf([
      source("/policy.json", { hooks: pre(named, matcher ?? "Bash", hook) }),
    ]);
    const stopped = await beforeCall(
      crewHooks(
        store({}, () => policy),
        policy,
      ),
      "claude",
      work,
      "Bash",
      {
        command: "ls",
      },
    );
    expect(stopped.stop?.answer).toBe("deny");
    expect(stopped.stop?.words).toContain(words);
    expect(ran()).toEqual([]);
  });

  it("leaves out a hook at an event or of a type Infinitary does not run", () => {
    expect(
      organizationRuns({
        Stop: [{ hooks: [{ type: "command", command: "/opt/company/done.sh" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "prompt" }] }],
      }),
    ).toEqual([]);
  });
});

describe("allowManagedHooksOnly", () => {
  it("leaves only the organization's hooks running, and the person's unchangeable", async () => {
    const org = script(installed, "org.sh", "exit 0");
    const personal = script(join(home, ".claude", "hooks"), "mine.sh", "exit 2");
    let policy = policyOf([]);
    const hooks = store(
      { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: personal }] }] },
      () => policy,
    );
    await turnOnPersonal(hooks);
    expect(hooks.setFiles().length).toBeGreaterThan(0);

    policy = policyOf([source("/policy.json", { hooks: pre(org), allowManagedHooksOnly: true })]);
    const went = await beforeCall(crewHooks(hooks, policy), "claude", work, "Bash", {
      command: "ls",
    });
    expect(went.stop).toBeUndefined();
    expect(ran()).toEqual(["org.sh"]);
    expect(hooks.setFiles()).toEqual([]);
    await expect(hooks.change({ kind: "enabled", enabled: false })).rejects.toBeInstanceOf(
      PolicyLocked,
    );
    expect((await hooks.view()).managedOnly).toEqual([{ kind: "file", location: "/policy.json" }]);
  });
});

describe("the Hooks list", () => {
  it("lists each organization hook read-only with every source that names it", async () => {
    const guard = script(installed, "guard.sh", "exit 0");
    const policy = policyOf([
      source("/policy.json", { hooks: pre(guard) }),
      { ...source("/policy.d/security.json", { hooks: pre(guard) }), kind: "drop-in" },
      source("/policy.d/other.json", {
        hooks: { Stop: [{ hooks: [{ type: "command", command: "/opt/company/done.sh" }] }] },
      }),
    ]);
    const { organization, managedOnly } = await store({}, () => policy).view();
    expect(managedOnly).toBeUndefined();
    expect(organization).toEqual([
      expect.objectContaining({
        event: "PreToolUse",
        matcher: "Bash",
        command: guard,
        timeout: 60,
        sources: [
          { kind: "file", location: "/policy.json" },
          { kind: "drop-in", location: "/policy.d/security.json" },
        ],
      }),
      expect.objectContaining({ event: "Stop", notRun: "event" }),
    ]);
    expect(organization.some((row) => "problem" in row)).toBe(false);
  });

  it("shows Claude Code's if rule, which Infinitary does not read, and runs the hook on every call its matcher covers", async () => {
    const guard = script(installed, "guard.sh", "exit 2");
    const policy = policyOf([
      source("/policy.json", { hooks: pre(guard, "Bash", { if: "Bash(git push *)" }) }),
    ]);
    const hooks = store({}, () => policy);
    const [row] = (await hooks.view()).organization;
    expect(row?.if).toBe("Bash(git push *)");
    const stopped = await beforeCall(crewHooks(hooks, policy), "claude", work, "Bash", {
      command: "ls",
    });
    expect(stopped.stop?.answer).toBe("deny");
    expect(ran()).toEqual(["guard.sh"]);
  });
});

/**
 * Issue #15, phase 1: while hook answers are required, "the computer
 * classifies each organization command's absolute program and script paths
 * before running" it, and Settings lists one written for another system as
 * not run here; a drive path written with forward slashes is Windows' too.
 * With the choice off, each row reads as it always has.
 */
describe("the Hooks list while hook answers are required", () => {
  const forward = "C:/Tools/guard.exe";
  const backward = String.raw`C:\Tools\guard.exe`;
  const listed = (requireHookAnswers: "everywhere" | undefined, command: string) =>
    organizationRows(
      policyOf([
        source("/policy.json", {
          hooks: pre(command),
          ...(requireHookAnswers ? { requireHookAnswers } : {}),
        }),
      ]),
      "linux",
    )[0];

  it.each([
    ["a drive path with backslashes", backward],
    ["a drive path with forward slashes", forward],
  ])("lists %s on Linux as written for another system, with no problem", (_case, command) => {
    const row = listed("everywhere", command);
    expect(row).toMatchObject({ command, system: "other" });
    expect(row).not.toHaveProperty("problem");
  });

  it("lists a line that runs programs for both systems as stopping every call", () => {
    expect(listed("everywhere", `/opt/company/guard || ${backward}`)).toMatchObject({
      system: "mixed",
    });
  });

  it.each([
    [
      "a relative script after its interpreter",
      String.raw`C:\Tools\python.exe tools/guard.py`,
      undefined,
      "working-copy",
    ],
    ["a forward-slash drive path and a time limit past ten minutes", forward, 3600, "timeout"],
  ])(
    "keeps the problem of a hook for another system that has %s",
    (_case, command, timeout, problem) => {
      const row = organizationRows(
        policyOf([
          source("/policy.json", {
            hooks: pre(command, "Bash", timeout ? { timeout } : {}),
            requireHookAnswers: "everywhere",
          }),
        ]),
        "linux",
      )[0];
      expect(row).toMatchObject({ command, problem });
      expect(row).not.toHaveProperty("system");
    },
  );

  it("keeps a problem for a hook this computer runs", () => {
    const row = listed("everywhere", "guard.sh");
    expect(row).toMatchObject({ problem: "not-absolute" });
    expect(row).not.toHaveProperty("system");
  });

  it("reads a forward-slash drive path with the choice off as it always has: a file from the project's folder", () => {
    const row = listed(undefined, forward);
    expect(row).toMatchObject({ problem: "working-copy" });
    expect(row).not.toHaveProperty("system");
  });
});

describe("a forward-slash drive path under a matcher that is not a regular expression", () => {
  // Issue #15, phase 1: with the choice off an organization's hook is checked
  // as it always was, its command first; only while answers are required is
  // a path a Mac or Linux misreads set aside for the hook's other problems.
  const hooks = pre("C:/Tools/guard.exe", "[");
  const policy = (requireHookAnswers?: "everywhere") =>
    policyOf([
      source("/policy.json", { hooks, ...(requireHookAnswers ? { requireHookAnswers } : {}) }),
    ]);

  it("lists a file from the project's folder with the choice off, and the matcher while answers are required", () => {
    expect(organizationRows(policy(), "linux")[0]).toMatchObject({
      matcher: "[",
      problem: "working-copy",
    });
    const required = organizationRows(policy("everywhere"), "linux")[0];
    expect(required).toMatchObject({ problem: "matcher" });
    expect(required).not.toHaveProperty("system");
  });

  it.skipIf(process.platform === "win32")(
    "stops no read on a Mac or Linux with the choice off, and every call there while answers are required",
    async () => {
      const off = policy();
      const read = await beforeCall(
        crewHooks(
          store({}, () => off),
          off,
        ),
        "claude",
        work,
        "Read",
        {
          file_path: join(work, "README.md"),
        },
      );
      expect(read.stop).toBeUndefined();

      const on = policy("everywhere");
      const bash = await beforeCall(
        {
          ...crewHooks(
            store({}, () => on),
            on,
          ),
          required: () => true,
        },
        "claude",
        work,
        "Bash",
        { command: "ls" },
      );
      expect(bash.stop?.answer).toBe("deny");
      expect(bash.stop?.words).toContain("not a regular expression");
    },
  );
});
