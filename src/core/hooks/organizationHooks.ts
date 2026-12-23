import { createHash } from "node:crypto";
import {
  HOOK_EVENTS,
  HOOK_TIMEOUT_DEFAULT_SECONDS,
  HOOK_TIMEOUT_MAX_SECONDS,
  type HookRun,
  type OrganizationHookProblem,
  type OrganizationHookRow,
} from "@shared/hooks";
import {
  allSources,
  joinedHooks,
  type ManagedPolicy,
  type PolicyHook,
  type PolicyHooks,
} from "@shared/managedPolicy";
import { hostPlatform } from "../platform";
import { organizationCommandProblem } from "./hookCommand";
import { matcherReads } from "./hookWire";
import { hookSystemHere, misreadHere, requiresHookAnswers } from "./requiredAnswers";

/**
 * An administrator's hooks (docs/hooks.md, "An organization's hooks"): the
 * `hooks` key of the managed policy, in Claude Code's shape. Infinitary runs
 * each `command` hook at `PreToolUse` and `PostToolUse` as written - the
 * administrator installed what it runs, so no copy is kept - ahead of the
 * person's hooks, whether or not Hooks is on. One it cannot run as written
 * stops every call it covers instead of being left out, so a policy written
 * wrong fails closed.
 */

type Flat = { event: string; matcher: string; hook: PolicyHook };

function flat(hooks: PolicyHooks): Flat[] {
  return Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) =>
      group.hooks.map((hook) => ({ event, matcher: group.matcher ?? "", hook })),
    ),
  );
}

/** One id per hook whatever source names it, so a home and a computer agree on it. */
function idOf({ event, matcher, hook }: Flat): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        event,
        matcher,
        hook.type,
        hook.command ?? "",
        hook.timeout ?? null,
        hook.args ?? null,
        hook.if ?? null,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
  return `organization-${digest}`;
}

function timeoutOf(raw: number | undefined): { timeout: number; bad: boolean } {
  if (raw === undefined) return { timeout: HOOK_TIMEOUT_DEFAULT_SECONDS, bad: false };
  if (!Number.isFinite(raw) || raw <= 0 || raw > HOOK_TIMEOUT_MAX_SECONDS)
    return { timeout: HOOK_TIMEOUT_DEFAULT_SECONDS, bad: true };
  return { timeout: Math.ceil(raw), bad: false };
}

/** Every way the policy writes a hook that Infinitary cannot run here, in the order they are checked. */
function problemsOf(
  { matcher, hook }: Flat,
  bad: boolean,
  platform: NodeJS.Platform,
): OrganizationHookProblem[] {
  const command = hook.command?.trim() ?? "";
  if (!command) return ["no-command"];
  const word = organizationCommandProblem(command, platform);
  return [
    ...(word ? [word] : []),
    ...(matcherReads(matcher) ? [] : (["matcher"] as const)),
    ...(bad ? (["timeout"] as const) : []),
    ...(hook.args && hook.args.length > 0 ? (["args"] as const) : []),
  ];
}

/**
 * The problem that stops an organization's hook on a computer running
 * `platform`: the first found, except in a hook it leaves to the other
 * system while answers are required (`here` is `other`), which sets aside a
 * path only this computer misreads and, with nothing else wrong, stops nothing.
 */
function problemHere(
  problems: readonly OrganizationHookProblem[],
  command: string,
  platform: NodeJS.Platform,
  here: ReturnType<typeof hookSystemHere>,
): OrganizationHookProblem | undefined {
  if (here !== "other" || !misreadHere(command, platform)) return problems[0];
  return problems.find((problem) => problem !== "not-absolute" && problem !== "working-copy");
}

/** Why an organization's hook stops its calls, in the words the crewmate reads. */
function refusal(problem: OrganizationHookProblem): string {
  // i18n-exempt: served to the crewmate's model, never shown
  const why: Record<OrganizationHookProblem, string> = {
    "no-command": "it names no command",
    "not-absolute": "a program or script it runs is not an absolute path",
    "working-copy": "it runs a file from the project's folder",
    matcher: "its matcher is not a regular expression",
    timeout: "its time limit is not between 1 second and 10 minutes",
    args: "it names arguments apart from its command",
  };
  // i18n-exempt: served to the crewmate's model, never shown
  return `the organization's policy writes it in a way Infinitary cannot run: ${why[problem]}`;
}

function nameOf(command: string): string {
  const cut = command.length > 400 ? `${command.slice(0, 399)}…` : command;
  // i18n-exempt: served to the crewmate model and the first mate with the gate's line.
  return `Organization policy: ${cut}`;
}

/**
 * The organization's hooks that run at the gate, from what a task's policy
 * comes to: each `command` hook at an event Infinitary runs. A matcher that
 * is not a regular expression covers every call, so its refusal stops them.
 */
export function organizationRuns(hooks: PolicyHooks | undefined): HookRun[] {
  if (!hooks) return [];
  const runs: HookRun[] = [];
  for (const each of flat(hooks)) {
    if (!(HOOK_EVENTS as readonly string[]).includes(each.event)) continue;
    if (each.hook.type !== "command") continue;
    const limit = timeoutOf(each.hook.timeout);
    const problems = problemsOf(each, limit.bad, hostPlatform());
    const problem = problems[0];
    const command = each.hook.command?.trim() ?? "";
    runs.push({
      id: idOf(each),
      name: nameOf(command),
      organization: true,
      ...(problem ? { refuse: refusal(problem) } : {}),
      problems,
      event: each.event as HookRun["event"],
      matcher: problem === "matcher" ? "" : each.matcher,
      timeout: limit.timeout,
      parts: command ? [command] : [],
      files: [],
    });
  }
  return runs;
}

/**
 * The organization's hooks a computer running `platform` runs while answers
 * are required: one for the other system left out, unless it is written in
 * a way that system could not run either, and one for both refused. The
 * person's hooks are as they were.
 */
export function requiredRuns(runs: readonly HookRun[], platform: NodeJS.Platform): HookRun[] {
  return runs.flatMap((hook) => {
    if (!hook.organization) return [hook];
    const command = typeof hook.parts[0] === "string" ? hook.parts[0] : "";
    const here = hookSystemHere(command, platform);
    if (here === "other") {
      // An older home sends no problems: its refusal stays as it wrote it.
      if (!hook.problems) return hook.refuse === undefined ? [] : [hook];
      const problem = problemHere(hook.problems, command, platform, here);
      if (!problem) return [];
      return [
        { ...hook, refuse: refusal(problem), matcher: problem === "matcher" ? "" : hook.matcher },
      ];
    }
    if (here === "runs" || hook.refuse !== undefined) return [hook];
    return [{ ...hook, refuse: MIXED_REFUSAL }];
  });
}

// i18n-exempt: served to the crewmate's model, never shown
const MIXED_REFUSAL =
  "the organization's policy writes it in a way Infinitary cannot run while hook answers are required: it runs programs written for more than one system";

/**
 * The organization's hooks as Settings lists them, read-only, with each
 * source that names one, and, while hook answers are required on a computer
 * running `platform`, each one written for another system or for both.
 */
export function organizationRows(
  policy: ManagedPolicy,
  platform: NodeJS.Platform = hostPlatform(),
): OrganizationHookRow[] {
  const required = requiresHookAnswers(policy.effective, platform);
  const sources = allSources(policy).filter((source) => source.state === "read");
  const holders = new Map<string, { kind: string; location: string }[]>();
  for (const source of sources)
    for (const each of flat(joinedHooks([source.values.hooks]))) {
      const id = idOf(each);
      const list = holders.get(id) ?? [];
      list.push({ kind: source.kind, location: source.location });
      holders.set(id, list);
    }
  const rank = (event: string) => {
    const at = (HOOK_EVENTS as readonly string[]).indexOf(event);
    return at < 0 ? HOOK_EVENTS.length : at;
  };
  // Before-call hooks list first, as a call meets them; the joined policy sorts by its own key.
  const hooks = flat(policy.effective.hooks ?? {}).sort((a, b) => rank(a.event) - rank(b.event));
  return hooks.map((each) => {
    const limit = timeoutOf(each.hook.timeout);
    const event = (HOOK_EVENTS as readonly string[]).includes(each.event);
    const command = each.hook.type === "command";
    const line = each.hook.command?.trim() ?? "";
    const here = required && event && command ? hookSystemHere(line, platform) : "runs";
    const problem =
      event && command
        ? problemHere(problemsOf(each, limit.bad, platform), line, platform, here)
        : undefined;
    return {
      id: idOf(each),
      event: each.event,
      matcher: each.matcher,
      type: each.hook.type,
      command: each.hook.command ?? "",
      timeout: limit.timeout,
      sources: holders.get(idOf(each)) ?? [],
      ...(!event ? { notRun: "event" as const } : !command ? { notRun: "type" as const } : {}),
      ...(problem ? { problem } : {}),
      ...(each.hook.if !== undefined ? { if: each.hook.if } : {}),
      ...(here !== "runs" && !problem ? { system: here } : {}),
    };
  });
}
