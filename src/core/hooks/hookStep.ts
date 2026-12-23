import {
  GATE_HOOK_NAME_MAX,
  GATE_HOOK_WORDS_MAX,
  type GateAction,
  type GatePass,
  type GateRuntime,
} from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { hostPlatform } from "../platform";
import { type HookRunContext, runHook } from "./hookRunner";
import {
  type HookEnd,
  hookInput,
  matches,
  type PreAnswer,
  postAnswer,
  preAnswer,
  requiredPreAnswer,
  type WireCall,
  wireCall,
} from "./hookWire";
import { requiredRuns } from "./organizationHooks";

/**
 * The hooks at one crewmate call (docs/hooks.md, "Answers"): the
 * organization's hooks run first, then the person's, each set at once, as
 * Claude Code runs a set. Before a call, any stop wins over an ask, and an
 * ask over nothing; a hook that could not finish stops the call, and an
 * organization's stop or ask is the answer without the person's hooks
 * running. After a call, any block or unfinished hook fails its result, and
 * each hook's added words join it.
 *
 * While the organization requires hook answers on this computer
 * (docs/hooks.md, "Required hook answers"), a call the gate's first step
 * does not pass as a read or the app's own tool runs only after a clean
 * answer from every organization hook for this system that covers it, and
 * stops when none covers it.
 */

/** What a crewmate's runtime needs to run its task's hooks at a call. */
export type CrewHooks = {
  /**
   * The hooks that run now: the organization's, which run whether or not
   * Hooks is on, and the person's turned-on hooks, none while Hooks is off.
   */
  runs: () => readonly HookRun[];
  /** Whether the organization requires hook answers on the computer that runs the call, read at each call. */
  required: () => boolean;
  context: Omit<HookRunContext, "signal" | "cwd">;
  sessionId: () => string;
  transcriptPath?: () => string | undefined;
};

export type HookStop = {
  answer: "deny" | "ask";
  /** The hook that stopped it, by its name; several are joined. */
  hook: string;
  words: string;
};

export type PreHooks = { stop?: HookStop; notes: string[] };
export type PostHooks = {
  /** `organization` when only the organization's hooks failed it. */
  fail?: { hook: string; words: string; organization?: true };
  context: string[];
  notes: string[];
};

const NONE: PreHooks = { notes: [] };

function covering(
  hooks: CrewHooks,
  required: boolean,
  event: HookRun["event"],
  tool: string,
): HookRun[] {
  const runs = required
    ? requiredRuns(hooks.runs(), hooks.context.platform ?? hostPlatform())
    : hooks.runs();
  return runs.filter((hook) => hook.event === event && matches(hook.matcher, tool));
}

/** The stop for a call that needs an organization hook's answer while none covers it. */
function uncovered(tool: string): PreHooks {
  return {
    stop: {
      answer: "deny",
      // i18n-exempt: served to the crewmate model and the first mate with the gate's line.
      hook: "Required hook answers",
      // i18n-exempt: served to the crewmate model and the first mate with the gate's line.
      words: `Required hook answers: no organization hook written for this computer covers ${tool}, and the organization's policy requires a clean answer from one before it runs.`,
    },
    notes: [],
  };
}

/**
 * Run the hooks before a call, on the call as Claude Code names it. `pass`
 * is how the gate's first step types the call, which decides whether it
 * needs an answer while answers are required.
 */
export async function beforeCall(
  hooks: CrewHooks | undefined,
  runtime: GateRuntime,
  cwd: string,
  tool: string,
  input: unknown,
  options: { appTools?: ReadonlySet<string>; signal?: AbortSignal; pass?: GatePass } = {},
): Promise<PreHooks> {
  if (!hooks) return NONE;
  const required = hooks.required();
  const call = wireCall(runtime, cwd, tool, input, options.appTools);
  const run = covering(hooks, required, "PreToolUse", call.tool);
  const organization = run.filter((hook) => hook.organization);
  const answers = required && options.pass !== "read" && options.pass !== "app";
  if (answers && organization.length === 0) return uncovered(call.tool);
  if (run.length === 0) return NONE;
  const runSet = (set: readonly HookRun[], read: (end: HookEnd) => PreAnswer) =>
    Promise.all(
      set.map(async (hook) => ({
        hook,
        answer: read(
          await runHook(hook, wireInput(hooks, "PreToolUse", call, cwd), {
            ...hooks.context,
            cwd,
            ...(options.signal ? { signal: options.signal } : {}),
          }),
        ),
      })),
    );
  const first = await runSet(organization, answers ? requiredPreAnswer : preAnswer);
  const stopped = first.some(({ answer }) => ["deny", "failed", "ask"].includes(answer.kind));
  const all = stopped
    ? first
    : [
        ...first,
        ...(await runSet(
          run.filter((hook) => !hook.organization),
          preAnswer,
        )),
      ];
  const notes = all.flatMap(({ hook, answer }) =>
    answer.kind === "note" ? [`${hook.name}: ${answer.words}`] : [],
  );
  const stops = all.filter(({ answer }) => answer.kind === "deny" || answer.kind === "failed");
  const asks = all.filter(({ answer }) => answer.kind === "ask");
  const chosen = stops.length > 0 ? stops : asks;
  if (chosen.length === 0) return { notes };
  return {
    stop: {
      answer: stops.length > 0 ? "deny" : "ask",
      hook: chosen.map(({ hook }) => hook.name).join(", "),
      words: chosen
        .map(({ hook, answer }) => `${hook.name}: ${"words" in answer ? answer.words : ""}`)
        .join("\n"),
    },
    notes,
  };
}

/** Run the hooks after a call, with what the call answered. */
export async function afterCall(
  hooks: CrewHooks | undefined,
  runtime: GateRuntime,
  cwd: string,
  tool: string,
  input: unknown,
  response: unknown,
  options: { appTools?: ReadonlySet<string>; signal?: AbortSignal } = {},
): Promise<PostHooks> {
  const none: PostHooks = { context: [], notes: [] };
  if (!hooks) return none;
  const call = wireCall(runtime, cwd, tool, input, options.appTools);
  const run = covering(hooks, hooks.required(), "PostToolUse", call.tool);
  if (run.length === 0) return none;
  const runSet = (set: readonly HookRun[]) =>
    Promise.all(
      set.map(async (hook) => ({
        hook,
        answer: postAnswer(
          await runHook(hook, wireInput(hooks, "PostToolUse", call, cwd, response), {
            ...hooks.context,
            cwd,
            ...(options.signal ? { signal: options.signal } : {}),
          }),
        ),
      })),
    );
  // After a call every hook still runs, the organization's first: a failed result stops nothing more.
  const answers = [
    ...(await runSet(run.filter((hook) => hook.organization))),
    ...(await runSet(run.filter((hook) => !hook.organization))),
  ];
  const failed = answers.filter(
    ({ answer }) => answer.kind === "block" || answer.kind === "failed",
  );
  const context = answers.flatMap(({ answer }) =>
    answer.kind === "context"
      ? [answer.words]
      : "context" in answer && answer.context
        ? [answer.context]
        : [],
  );
  const notes = answers.flatMap(({ hook, answer }) =>
    answer.kind === "note" ? [`${hook.name}: ${answer.words}`] : [],
  );
  return {
    ...(failed.length > 0
      ? {
          fail: {
            hook: failed.map(({ hook }) => hook.name).join(", "),
            ...(failed.every(({ hook }) => hook.organization)
              ? { organization: true as const }
              : {}),
            words: failed
              .map(({ hook, answer }) => `${hook.name}: ${"words" in answer ? answer.words : ""}`)
              .join("\n"),
          },
        }
      : {}),
    context,
    notes,
  };
}

function wireInput(
  hooks: CrewHooks,
  event: HookRun["event"],
  call: WireCall,
  cwd: string,
  response?: unknown,
): Record<string, unknown> {
  const transcriptPath = hooks.transcriptPath?.();
  return hookInput({
    event,
    call,
    cwd,
    sessionId: hooks.sessionId(),
    ...(transcriptPath ? { transcriptPath } : {}),
    ...(event === "PostToolUse" ? { response } : {}),
  });
}

/**
 * The words of hooks that let a call go on with another non-zero exit
 * (docs/hooks.md, "Answers"): the crewmate reads them with the call's
 * result, or with the gate's stop.
 */
export function beforeWords(notes: readonly string[]): string | undefined {
  if (notes.length === 0) return undefined;
  // i18n-exempt: served to the crewmate's model, never shown
  return notes.map((note) => `A hook said before this call: ${note}`).join("\n");
}

/**
 * The words a crewmate's result carries after a call whose hook failed it or
 * added words, after the words its before-call hooks gave.
 */
export function afterWords(after: PostHooks, before: readonly string[] = []): string | undefined {
  const lines: string[] = [];
  const said = beforeWords(before);
  if (said) lines.push(said);
  // i18n-exempt: served to the crewmate's model, never shown
  if (after.fail)
    lines.push(
      `${after.fail.organization ? "A hook the captain's organization set" : "A hook the captain turned on"} failed this call's result after it ran, so treat the call as failed: ${after.fail.words}`,
    );
  // i18n-exempt: served to the crewmate's model, never shown
  for (const words of after.context) lines.push(`A hook added: ${words}`);
  // i18n-exempt: served to the crewmate's model, never shown
  for (const note of after.notes) lines.push(`A hook said: ${note}`);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** Cut to `max` characters, saying so, as the home's schema would refuse longer. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  // i18n-exempt: a length note inside a hook's own words, which stay as the hook wrote them
  const note = ` [cut: ${text.length} characters]`;
  return `${text.slice(0, max - note.length)}${note}`;
}

/**
 * A hook's answer as the gate action carries it to the home, its name and
 * words cut to what the home reads: a refused ask would leave the stop
 * unrecorded and an ask that no yes could lift.
 */
export function hookAction(
  answer: "deny" | "ask" | "fail-result",
  from: { hook: string; words: string },
): NonNullable<GateAction["hook"]> {
  return {
    answer,
    name: cut(from.hook, GATE_HOOK_NAME_MAX),
    words: cut(from.words, GATE_HOOK_WORDS_MAX),
  };
}
