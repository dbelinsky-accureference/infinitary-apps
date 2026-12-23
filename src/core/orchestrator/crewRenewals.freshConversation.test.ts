/**
 * A crewmate's own handoff to a fresh conversation (fork issue #14, change
 * 2: "Add one crew operation, `fresh_conversation`, taking a required,
 * bounded, nonblank handoff note"; the goal: "the call renews the
 * conversation, the fresh one opens with the brief and the note, the old file
 * stays, and a review round's renewal refuses it"). Each case calls the tool
 * as the task's newest conversation holds it, on a real CrewSupervisor
 * through the crew harness (tests/helpers/crewHarness.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ControlProfile, ModelSession, SessionSpec } from "@core/session/session";
import type { Said } from "@shared/i18n/said";
import { expect, it, vi } from "vitest";
import {
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  type SetupExtras,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  EARLIER_TRANSCRIPT,
  freshConversation,
  savedTranscript,
} from "../../../tests/helpers/freshConversation";
import { wakesThroughInbox } from "../../../tests/helpers/idleLadderHarness";
import { PNG_BASE64, pngImage, solidPng } from "../../../tests/helpers/images";
import { realRouting, sol, terra, waitNotes } from "../../../tests/helpers/leftModelWorld";
import { ANTIGRAVITY_CONTROL_PROFILE } from "../antigravity/antigravitySession";
import { attachmentPath, keepImages } from "../attachments";
import type { Router } from "../routing/router";
import { INBOX_PENDING_LIMIT, InboxStore } from "../storage/inboxStore";
import { legacyStateOf } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { CONTEXT_CONTINUE_TEXT } from "./crewRenewals";
import type { CrewmateSpec } from "./crewSession";
import type { AccountAttachment } from "./crewSupervisorOptions";
import type { AccountServeability } from "./idleAccountHolds";
import { BRIEF_PICTURES_LINE, PROVIDER_FAILED_RETRY_LINE } from "./wakes";

fakeCrewTimersEachTest();

const GOAL = "Goal: add the export flag and document it";
const NOTE =
  "Done and verified: the parser accepts --export and its unit tests pass. Next: wire the flag in src/cli.ts and document it in docs/cli.md.";

/** An outage as a provider words it: no refusal, so the retry backs off and spends no attempt. */
const OUTAGE = "Codex error: An error occurred while processing your request. Please try again.";

async function started(
  reader = false,
  extras: SetupExtras = {},
  picture = false,
  controlProfile?: ControlProfile,
) {
  const first = savedTranscript("s1");
  const profile = controlProfile ? { controlProfile } : {};
  const crewmate = fakeCrewmate({ resume: { backend: "pi", sessionFile: first }, ...profile });
  const fresh = fakeCrewmate({
    sessionId: "s2",
    resume: { backend: "pi", sessionFile: savedTranscript("s2") },
    ...profile,
  });
  const env = setup(crewmate, { ...extras, crewmates: [fresh] });
  const intent = intentOf("add the export flag and document it");
  const { taskId } = await env.supervisor.intake.commission({
    title: "Add the export flag",
    intent: reader ? { ...intent, constraints: [{ kind: "read-only" as const }] } : intent,
    ...(picture
      ? { attachments: keepImages(randomUUID(), [{ ...pngImage, name: "dialog.png" }]) }
      : {}),
    ...(reader ? { shape: { unsafe_data_reader: true } } : {}),
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  return { env, crewmate, fresh, taskId, first };
}

it("opens one new conversation with the brief and the note once when the turn that asked ends, keeping the earlier one", async () => {
  const { env, crewmate, fresh, taskId, first } = await started();

  const answer = await freshConversation(env, taskId)(NOTE);
  expect(answer).toMatch(/end your turn/i);
  // The call is the turn's last action: nothing is torn down under it.
  await tick();
  expect(env.sessionSpecs).toHaveLength(1);
  expect(crewmate.dispose).not.toHaveBeenCalled();

  await endTurn(crewmate, taskId, "Handing off to a fresh conversation.");
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  expect(env.sessionSpecs).toHaveLength(2);
  const opened = env.sessionSpecs[1]?.shape;
  expect(opened?.turns === "rolling" && opened.record.resume).toBeUndefined();
  const told = fresh.promptCalls[0] ?? "";
  expect(told).toContain("you asked for a new conversation");
  expect(told.split(GOAL)).toHaveLength(2);
  expect(told.split(NOTE)).toHaveLength(2);
  expect(told.indexOf(GOAL)).toBeLessThan(told.indexOf(NOTE));
  expect(told).toContain(`the transcript of your earlier conversation is saved at ${first}`);
  // The old conversation takes no further turn, and its file stays as it was.
  expect(crewmate.dispose).toHaveBeenCalled();
  expect(crewmate.promptCalls).toHaveLength(1);
  expect(readFileSync(first, "utf8")).toBe(EARLIER_TRANSCRIPT);
  const sessions = env.tasks.archive.recordedSessions(taskId);
  expect(sessions.map((session) => session.file)).toEqual(
    expect.arrayContaining([first, env.tasks.get(taskId)?.sessionFile]),
  );
  expect(env.tasks.get(taskId)?.sessionFile).not.toBe(first);
  // One Activity line says it, once the new conversation was accepted.
  const said = env.tasks
    .timeline(taskId)
    .filter((event) => (event.data?.said as Said | undefined)?.m === "restartHandoff");
  expect(said).toHaveLength(1);
  // The handoff is no report: nobody is woken, and the task stays open.
  expect(env.tasks.timeline(taskId).filter((event) => event.kind === "report")).toHaveLength(0);
  expect(env.ops).toHaveLength(0);
  expect(legacyStateOf(env.tasks.get(taskId))).toBe("running");
  // The fresh conversation's first clean turn spends the note: none goes again.
  await endTurn(fresh, taskId, "Wired the flag.");
  await env.supervisor.steer.steerCrewmate(taskId, "Also add a line to the README.");
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(2));
  expect(fresh.promptCalls[1]).not.toContain(NOTE);
  expect(env.sessionSpecs).toHaveLength(2);
});

it("keeps an unsafe data reader fenced, with the same tools, in the conversation its handoff opens", async () => {
  const { env, crewmate, fresh, taskId } = await started(true);
  const before = env.sessionSpecs[0];
  expect(before?.fenced).toBe(true);
  await freshConversation(env, taskId)(NOTE);
  await endTurn(crewmate, taskId);

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const after = env.sessionSpecs[1];
  expect(after?.fenced).toBe(true);
  expect(after?.builtins).toBe(before?.builtins);
  expect(after?.tools.map((tool) => tool.name)).toEqual(before?.tools.map((tool) => tool.name));
  expect((fresh.promptCalls[0] ?? "").split(NOTE)).toHaveLength(2);
});

it("refuses a blank note, an oversized note and a second call from the same conversation, naming why", async () => {
  const { env, crewmate, fresh, taskId } = await started();
  const call = freshConversation(env, taskId);

  expect(await call("   \n ")).toMatch(/note is empty/i);
  const long = "x".repeat(12_001);
  expect(await call(long)).toMatch(/12,000 characters.*12,001/);
  expect(await call(NOTE)).toMatch(/end your turn/i);
  expect(await call("A second note.")).toMatch(/already asked for a new conversation/i);

  await endTurn(crewmate, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const told = fresh.promptCalls[0] ?? "";
  expect(told.split(NOTE)).toHaveLength(2);
  expect(told).not.toContain("A second note.");
  expect(env.sessionSpecs).toHaveLength(2);
});

it("refuses a call from a conversation the task has already left", async () => {
  const { env, crewmate, fresh, taskId } = await started();
  const old = freshConversation(env, taskId);
  await old(NOTE);
  await endTurn(crewmate, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));

  expect(await old("A late note from the old conversation.")).toMatch(/no longer/i);
  await endTurn(fresh, taskId);
  await tick();
  expect(env.sessionSpecs).toHaveLength(2);
});

it("keeps a message that arrives after the handoff for the new conversation, delivered once", async () => {
  const { env, crewmate, fresh, taskId } = await started();
  await freshConversation(env, taskId)(NOTE);
  const message = "Use --export=json as the flag's default.";

  await env.supervisor.steer.steerCrewmate(taskId, message);
  // It never reaches the conversation that is handing off.
  expect(crewmate.steer).not.toHaveBeenCalled();
  await endTurn(crewmate, taskId);

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const told = fresh.promptCalls[0] ?? "";
  expect(told.split(NOTE)).toHaveLength(2);
  expect(told.split(message)).toHaveLength(2);
  expect(told.indexOf(NOTE)).toBeLessThan(told.indexOf(message));
  await endTurn(fresh, taskId);
  await tick();
  expect(fresh.promptCalls).toHaveLength(1);
  expect(crewmate.promptCalls.join("\n")).not.toContain(message);
});

it("opens the kept handoff fresh after a relaunch that came before its turn ended, once", async () => {
  const { env, crewmate, taskId } = await started();
  await endTurn(crewmate, taskId, "The parser accepts --export.");
  const message = "Carry on with the CLI wiring.";
  await env.supervisor.steer.steerCrewmate(taskId, message);
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2));
  expect(await freshConversation(env, taskId)(NOTE)).toMatch(/end your turn/i);
  // The app quits while the turn that asked is still running.
  await env.supervisor.disposeAll();

  const specs: CrewmateSpec[] = [];
  const boot = fakeCrewmate({
    sessionId: "s3",
    resume: { backend: "pi", sessionFile: savedTranscript("s3") },
  });
  // As a launch does: the turn the quit cut is interrupted, and what it was taking goes again.
  const tasks = new TaskService({ db: env.db, strict: true });
  const inbox = new InboxStore(env.db);
  inbox.resetInFlight();
  const relaunched = reboot(
    env,
    vi.fn(async () => boot),
    { specs, tasks, inbox },
  );
  relaunched.watch.announceCarryOn();
  await relaunched.watch.sweepInbox(Date.now());
  await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
  expect(specs).toHaveLength(1);
  // A new conversation, not the one that asked for it.
  expect(specs[0]?.resumeToken).toBeUndefined();
  const told = boot.promptCalls[0] ?? "";
  expect(told.split(GOAL)).toHaveLength(2);
  expect(told.split(NOTE)).toHaveLength(2);
  boot.emit({ type: "turn_end", taskId });
  boot.finishPrompt();
  await tick();
  // The message the quit cut off goes again once its grace passes, once, into the new
  // conversation, and the note does not go again.
  vi.setSystemTime(Date.now() + 120_000);
  await relaunched.watch.sweepInbox(Date.now());
  await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(2));
  expect((boot.promptCalls[1] ?? "").split(message)).toHaveLength(2);
  expect(boot.promptCalls[1]).not.toContain(NOTE);
  expect(boot.promptCalls.join("\n").split(message)).toHaveLength(2);
  boot.emit({ type: "turn_end", taskId });
  boot.finishPrompt();
  await tick();
  vi.setSystemTime(Date.now() + 120_000);
  await relaunched.watch.sweepInbox(Date.now());
  await tick();
  expect(boot.promptCalls).toHaveLength(2);
  expect(specs).toHaveLength(1);
  await relaunched.disposeAll();
});

it.each([
  { when: "before", wait: 0, brief: "in words", picture: false },
  { when: "after", wait: 120_000, brief: "in words", picture: false },
  { when: "before", wait: 0, brief: "with a picture", picture: true },
  { when: "after", wait: 120_000, brief: "with a picture", picture: true },
])(
  "serves the brief once when the first turn hands off and the relaunch comes $when the cut brief's grace, a brief $brief",
  async ({ wait, picture }) => {
    const { env, crewmate, taskId } = await started(false, {}, picture);
    expect(crewmate.promptImageCalls[0] ?? []).toHaveLength(picture ? 1 : 0);
    expect(await freshConversation(env, taskId)(NOTE)).toMatch(/end your turn/i);
    // The app quits while the first turn, which the brief started, still runs.
    await env.supervisor.disposeAll();
    expect(crewmate.promptCalls).toHaveLength(1);

    const specs: CrewmateSpec[] = [];
    const boot = fakeCrewmate({
      sessionId: "s3",
      resume: { backend: "pi", sessionFile: savedTranscript("s3") },
    });
    const tasks = new TaskService({ db: env.db, strict: true });
    const inbox = new InboxStore(env.db);
    inbox.resetInFlight();
    const relaunched = reboot(
      env,
      vi.fn(async () => boot),
      { specs, tasks, inbox },
    );
    relaunched.watch.announceCarryOn();
    vi.setSystemTime(Date.now() + wait);
    await relaunched.watch.sweepInbox(Date.now());
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
    const told = boot.promptCalls[0] ?? "";
    expect(told.split(NOTE)).toHaveLength(2);
    // The new conversation's first turn holds the brief's picture beside its words.
    expect(boot.promptImageCalls[0] ?? []).toEqual(picture ? [pngImage] : []);
    await endTurn(boot, taskId);
    vi.setSystemTime(Date.now() + 120_000);
    await relaunched.watch.sweepInbox(Date.now());
    await tick();
    expect(boot.promptCalls.join("\n").split(GOAL)).toHaveLength(2);
    expect(boot.promptImageCalls.flatMap((images) => images ?? [])).toHaveLength(picture ? 1 : 0);
    expect(boot.promptCalls).toHaveLength(1);
    expect(specs).toHaveLength(1);
    await relaunched.disposeAll();
  },
);

it.each([
  { brief: "in words", picture: false },
  { brief: "with a picture", picture: true },
])(
  "serves a brief $brief once when the first turn hands off and then fails at the provider",
  async ({ picture }) => {
    const { env, crewmate, fresh, taskId } = await started(false, {}, picture);
    await freshConversation(env, taskId)(NOTE);
    crewmate.emit({ type: "turn_failed", taskId, error: OUTAGE });
    await endTurn(crewmate, taskId);
    await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
    const told = fresh.promptCalls[0] ?? "";
    expect(told.split(GOAL)).toHaveLength(2);
    expect(told.split(NOTE)).toHaveLength(2);
    expect(told).toContain(CONTEXT_CONTINUE_TEXT);
    expect(fresh.promptImageCalls[0] ?? []).toEqual(picture ? [pngImage] : []);
    await endTurn(fresh, taskId);
    // Past the failed brief's longest backoff: nothing of it goes again.
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await env.supervisor.watch.sweepInbox(Date.now());
    await tick();
    expect(fresh.promptCalls).toHaveLength(1);
    expect(crewmate.promptCalls).toHaveLength(1);
  },
);

it("keeps the handoff when its new conversation fails to open, says so, and opens it fresh next with the note once", async () => {
  const { env, crewmate, taskId } = await started();
  const open = env.sessions.open as unknown as ReturnType<typeof vi.fn>;
  open.mockImplementationOnce(async () => {
    throw new Error("This model is not served here right now.");
  });
  await freshConversation(env, taskId)(NOTE);
  await endTurn(crewmate, taskId);
  await vi.waitFor(() =>
    expect(
      env.tasks.timeline(taskId).some((entry) => entry.text?.includes("could not open") === true),
    ).toBe(true),
  );
  // The first mate hears why, and that the note is kept.
  expect(env.ops.join("\n")).toContain("asked for a new conversation with a handoff note");
  await env.supervisor.disposeAll();

  const specs: CrewmateSpec[] = [];
  const boot = fakeCrewmate({
    sessionId: "s3",
    resume: { backend: "pi", sessionFile: savedTranscript("s3") },
  });
  const relaunched = reboot(
    env,
    vi.fn(async () => boot),
    { specs },
  );
  await relaunched.watch.sweepInbox(Date.now() + 60_000);
  await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
  expect(specs[0]?.resumeToken).toBeUndefined();
  expect((boot.promptCalls[0] ?? "").split(NOTE)).toHaveLength(2);
  await relaunched.disposeAll();
});

it("retries the new conversation's first turn that failed at the provider, in that conversation, with the note", async () => {
  const { env, crewmate, fresh, taskId, first } = await started();
  await freshConversation(env, taskId)(NOTE);
  await endTurn(crewmate, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));

  fresh.emit({ type: "turn_failed", taskId, error: OUTAGE });
  await endTurn(fresh, taskId);
  // Past the retry's longest backoff, the lane's sweep the minute ticker runs.
  await vi.advanceTimersByTimeAsync(16 * 60_000);
  await env.supervisor.watch.sweepInbox(Date.now());
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(2));
  expect((fresh.promptCalls[1] ?? "").split(NOTE)).toHaveLength(2);
  expect(env.sessionSpecs).toHaveLength(2);
  expect(env.tasks.get(taskId)?.sessionFile).not.toBe(first);
  expect(crewmate.promptCalls).toHaveLength(1);
});

it.each([
  ["while its backoff runs", true],
  ["while its first request runs", false],
])(
  "retries the new conversation's first turn after a relaunch %s, in that conversation, with the note",
  async (_, failed) => {
    const { env, crewmate, fresh, taskId, first } = await started();
    await freshConversation(env, taskId)(NOTE);
    await endTurn(crewmate, taskId);
    await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
    const handedTo = env.tasks.get(taskId)?.sessionFile;
    expect(handedTo).not.toBe(first);
    if (failed) {
      fresh.emit({ type: "turn_failed", taskId, error: OUTAGE });
      await endTurn(fresh, taskId);
    }
    // The app quits, with nothing but the handoff's turn on the lane.
    await env.supervisor.disposeAll();

    const specs: CrewmateSpec[] = [];
    const boot = fakeCrewmate({
      sessionId: "s3",
      resume: { backend: "pi", sessionFile: savedTranscript("s3") },
    });
    const tasks = new TaskService({ db: env.db, strict: true });
    const inbox = new InboxStore(env.db);
    inbox.resetInFlight();
    const relaunched = reboot(
      env,
      vi.fn(async () => boot),
      { specs, tasks, inbox },
    );
    relaunched.watch.announceCarryOn();
    // Past the retry's longest backoff, the lane's sweep the minute ticker runs.
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await relaunched.watch.sweepInbox(Date.now());
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
    // The conversation the handoff opened, never the one that handed off, nor a third.
    expect(specs.map((spec) => spec.resumeToken)).toEqual([handedTo]);
    expect((boot.promptCalls[0] ?? "").split(NOTE)).toHaveLength(2);
    expect(crewmate.promptCalls).toHaveLength(1);
    await endTurn(boot, taskId);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await relaunched.watch.sweepInbox(Date.now());
    await tick();
    expect(boot.promptCalls).toHaveLength(1);
    await relaunched.disposeAll();
  },
);

const SPENT_ACCOUNT = "acct-spent";

/**
 * One account whose spent allowance stands until the reset its refusal named,
 * as the vault records it (`AccountVault.noteCutOff`, `AccountVault.cutOff`).
 */
function allowanceAccount(): SetupExtras {
  let standing: { class: "no_headroom"; since: number; resetsAt: number } | undefined;
  const accounts: AccountAttachment = {
    selectForSpawn: () => SPENT_ACCOUNT,
    reselectForResume: (_taskId, accountId) => ({
      ...(accountId ? { accountId } : {}),
      changed: false,
    }),
    labelOf: () => "Personal",
  };
  const serveability: AccountServeability = {
    cutOff: (accountId) =>
      accountId === SPENT_ACCOUNT && standing && standing.resetsAt > Date.now()
        ? standing
        : undefined,
    providerName: () => "Codex",
  };
  return {
    accounts,
    // The model the harness's crewmates answer as, so the account binds to it.
    routedModel: { provider: "fm-mock", id: "mock-1" },
    serveability,
    noteCutOff: (accountId, cutOff) => {
      if (accountId !== SPENT_ACCOUNT || cutOff.class !== "no_headroom" || !cutOff.resetsAt) return;
      standing = { class: "no_headroom", since: Date.now(), resetsAt: cutOff.resetsAt };
    },
  };
}

/** The session reads the prompt it was last handed, as Pi does once its conversation holds it. */
function readPrompt(crewmate: FakeCrewmate): void {
  const order = crewmate.promptOrders.at(-1);
  crewmate.emit({
    type: "input_read",
    textSha256: createHash("sha256")
      .update(crewmate.promptCalls.at(-1) ?? "")
      .digest("hex"),
    ...(order ? { order } : {}),
  });
}

it("retries the new conversation's first turn once its account's spent allowance resets, there, without the note it holds", async () => {
  const { env, crewmate, fresh, taskId } = await started(false, allowanceAccount());
  // The account's watch hears its cut-off once, as the first mate's lane keeps it.
  wakesThroughInbox(env);
  await freshConversation(env, taskId)(NOTE);
  await endTurn(crewmate, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const handedTo = env.tasks.get(taskId)?.sessionFile;
  // The new conversation takes the note, then the account's allowance runs out until its reset.
  readPrompt(fresh);
  const resetsAt = Date.now() + 10 * 60_000;
  fresh.emit({
    type: "turn_failed",
    taskId,
    error: "Codex said no.",
    cutOff: { class: "no_headroom", resetsAt },
  });
  await endTurn(fresh, taskId);
  env.supervisor.watch.reconcileIdle(Date.now());
  await tick();
  expect(fresh.promptCalls).toHaveLength(1);
  // The reset passes: the account's own watch, with nothing else on the lane, sends the retry.
  vi.setSystemTime(resetsAt);
  env.supervisor.watch.reconcileIdle(Date.now());
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(2));
  expect(fresh.promptCalls[1]).toContain(PROVIDER_FAILED_RETRY_LINE);
  expect(fresh.promptCalls.join("\n").split(NOTE)).toHaveLength(2);
  expect(env.tasks.get(taskId)?.sessionFile).toBe(handedTo);
  expect(env.sessionSpecs).toHaveLength(2);
  expect(crewmate.promptCalls).toHaveLength(1);
});

type Env = Awaited<ReturnType<typeof started>>["env"];

/** The saved copy of the picture the task's brief came with, as the brief's lane row names it. */
function briefCopy(env: Env, taskId: string): string {
  const id = env.tasks.turns.briefRow(taskId);
  const facts = id === undefined ? undefined : env.inbox.get(id)?.facts;
  const picture = facts?.kind === "attachments-kept" ? facts.attachments[0] : undefined;
  if (!picture) throw new Error("The brief keeps no picture.");
  return attachmentPath(picture);
}

/** The app quits and launches again, as a launch does: the turn the quit cut goes again. */
async function relaunchAfterQuit(env: Env, controlProfile?: ControlProfile) {
  await env.supervisor.disposeAll();
  const boot = fakeCrewmate({
    sessionId: "s3",
    resume: { backend: "pi", sessionFile: savedTranscript("s3") },
    ...(controlProfile ? { controlProfile } : {}),
  });
  const inbox = new InboxStore(env.db);
  inbox.resetInFlight();
  const supervisor = reboot(
    env,
    vi.fn(async () => boot),
    {
      tasks: new TaskService({ db: env.db, strict: true }),
      inbox,
      broadcastEvent: (event) => env.events.push(event),
    },
  );
  supervisor.watch.announceCarryOn();
  await supervisor.watch.sweepInbox(Date.now());
  return { supervisor, boot };
}

/**
 * The new conversation the handoff opens, after the turn that asked for it is
 * cut by a quit before the brief's grace, or fails at its provider: either
 * way the brief's own row with its picture is still on the lane, backing off.
 */
async function handedOffWithBriefWaiting(
  env: Env,
  crewmate: FakeCrewmate,
  fresh: FakeCrewmate,
  taskId: string,
  relaunch: boolean,
) {
  if (relaunch) return relaunchAfterQuit(env, crewmate.controlProfile);
  crewmate.emit({ type: "turn_failed", taskId, error: OUTAGE });
  await endTurn(crewmate, taskId);
  return { supervisor: env.supervisor, boot: fresh };
}

const BRIEF_ROUTES = [
  { route: "a quit before the cut brief's grace", relaunch: true },
  { route: "a provider failure of the turn that asked", relaunch: false },
];

it.each(BRIEF_ROUTES)(
  "keeps the brief's unavailable picture waiting after $route, and sends it once, without the brief's words, when its copy is back",
  async ({ relaunch }) => {
    const { env, crewmate, fresh, taskId } = await started(false, {}, true);
    const copy = briefCopy(env, taskId);
    await freshConversation(env, taskId)(NOTE);
    rmSync(copy);
    const { supervisor, boot } = await handedOffWithBriefWaiting(
      env,
      crewmate,
      fresh,
      taskId,
      relaunch,
    );
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
    const told = boot.promptCalls[0] ?? "";
    expect(told.split(GOAL)).toHaveLength(2);
    expect(told.split(NOTE)).toHaveLength(2);
    expect(told).not.toContain(BRIEF_PICTURES_LINE);
    expect(boot.promptImageCalls[0] ?? []).toEqual([]);
    const waiting = () =>
      env.events.filter(
        (event) =>
          event.type === "firstmate_note" &&
          event.text.includes('The picture "dialog.png" is not available'),
      );
    expect(waiting()).toHaveLength(1);
    await endTurn(boot, taskId);
    // Past the brief's longest backoff, with the copy still gone: nothing goes.
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await supervisor.watch.sweepInbox(Date.now());
    await tick();
    expect(boot.promptCalls).toHaveLength(1);
    expect(waiting()).toHaveLength(1);

    writeFileSync(copy, Buffer.from(PNG_BASE64, "base64"));
    await supervisor.watch.sweepInbox(Date.now());
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(2));
    const pictures = boot.promptCalls[1] ?? "";
    expect(pictures).toContain(BRIEF_PICTURES_LINE);
    expect(pictures).not.toContain(GOAL);
    expect(pictures).not.toContain(NOTE);
    expect(boot.promptImageCalls[1]).toEqual([pngImage]);
    await endTurn(boot, taskId);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await supervisor.watch.sweepInbox(Date.now());
    await tick();
    expect(boot.promptCalls).toHaveLength(2);
    await supervisor.disposeAll();
  },
);

it.each(
  BRIEF_ROUTES.flatMap((route) => [
    { ...route, sent: "before", before: true },
    { ...route, sent: "after", before: false },
  ]),
)(
  "opens with the brief, the note and the brief's picture, and sends a message's four pictures next, whole, when it was queued $sent the call, after $route",
  async ({ relaunch, before }) => {
    // A backend that takes guidance only at its next turn keeps the message on the lane.
    const { env, crewmate, fresh, taskId } = await started(
      false,
      {},
      true,
      ANTIGRAVITY_CONTROL_PROFILE,
    );
    const line = "Match the dialog to these four states.";
    const four = [solidPng(200, 0, 0), solidPng(0, 200, 0), solidPng(0, 0, 200), solidPng(9, 9, 9)];
    const send = () => env.supervisor.steer.steerFromCrewmateTab(taskId, line, { images: four });
    if (before) await send();
    await freshConversation(env, taskId)(NOTE);
    if (!before) await send();
    const { supervisor, boot } = await handedOffWithBriefWaiting(
      env,
      crewmate,
      fresh,
      taskId,
      relaunch,
    );
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
    const told = boot.promptCalls[0] ?? "";
    expect(told.split(GOAL)).toHaveLength(2);
    expect(told.split(NOTE)).toHaveLength(2);
    expect(told).toContain(BRIEF_PICTURES_LINE);
    expect(told).not.toContain(line);
    expect(boot.promptImageCalls[0]).toEqual([pngImage]);
    await endTurn(boot, taskId);
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(2));
    const next = boot.promptCalls[1] ?? "";
    expect(next.split(line)).toHaveLength(2);
    expect(next).not.toContain(GOAL);
    expect(next).not.toContain(NOTE);
    expect(boot.promptImageCalls[1]).toEqual(four);
    expect(crewmate.steer).not.toHaveBeenCalled();
    expect(crewmate.promptCalls).toHaveLength(1);
    await supervisor.disposeAll();
  },
);

it("opens with the brief and the note when a full turn's messages wait ahead of the handoff, and sends each message once", async () => {
  // On a backend that takes guidance only at its next turn, a four-picture message the next one
  // cannot join ends the first selection at one row, and the rows behind it fill the next.
  const { env, crewmate, fresh, taskId } = await started(
    false,
    {},
    false,
    ANTIGRAVITY_CONTROL_PROFILE,
  );
  const steer = env.supervisor.steer;
  const first = "Match the dialog to these four states.";
  const four = [solidPng(200, 0, 0), solidPng(0, 200, 0), solidPng(0, 0, 200), solidPng(9, 9, 9)];
  const second = "And this disabled state.";
  const one = solidPng(1, 2, 3);
  const lines = Array.from(
    { length: INBOX_PENDING_LIMIT - 1 },
    (_, n) => `Check option ${n + 1} too.`,
  );
  await steer.steerFromCrewmateTab(taskId, first, { images: four });
  await steer.steerFromCrewmateTab(taskId, second, { images: [one] });
  for (const line of lines) await steer.steerFromCrewmateTab(taskId, line);
  await freshConversation(env, taskId)(NOTE);
  await endTurn(crewmate, taskId, "Handing off to a fresh conversation.");

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  const told = fresh.promptCalls[0] ?? "";
  expect(told).toContain("you asked for a new conversation");
  expect(told.split(GOAL)).toHaveLength(2);
  expect(told.split(NOTE)).toHaveLength(2);
  expect(told.indexOf(NOTE)).toBeLessThan(told.indexOf(first));
  expect(fresh.promptImageCalls[0]).toEqual(four);
  await endTurn(fresh, taskId);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(2));
  const next = fresh.promptCalls[1] ?? "";
  expect(next).not.toContain(NOTE);
  expect(fresh.promptImageCalls[1]).toEqual([one]);
  await endTurn(fresh, taskId);
  vi.setSystemTime(Date.now() + 16 * 60_000);
  await env.supervisor.watch.sweepInbox(Date.now());
  await tick();
  expect(fresh.promptCalls).toHaveLength(2);
  const all = fresh.promptCalls.join("\n");
  for (const message of [first, second, ...lines]) expect(all.split(message)).toHaveLength(2);
  expect(crewmate.promptCalls).toHaveLength(1);
  await env.supervisor.disposeAll();
});

it.each([
  { when: "before it read its prompt", read: false },
  { when: "after it read its prompt", read: true },
])(
  "retries the first turn a full turn's messages wait behind, failed $when, serving the brief and the note once more only if unread",
  async ({ read }) => {
    // Two four-picture messages each fill a model request alone, so the retry's selection ends
    // before the handoff's reason as the first turn's did.
    const { env, crewmate, fresh, taskId } = await started(
      false,
      {},
      false,
      ANTIGRAVITY_CONTROL_PROFILE,
    );
    const steer = env.supervisor.steer;
    const first = "Match the dialog to these four states.";
    const fourFirst = [
      solidPng(200, 0, 0),
      solidPng(0, 200, 0),
      solidPng(0, 0, 200),
      solidPng(9, 9, 9),
    ];
    const second = "Then match the menu to these four.";
    const fourSecond = [
      solidPng(100, 0, 0),
      solidPng(0, 100, 0),
      solidPng(0, 0, 100),
      solidPng(5, 5, 5),
    ];
    const third = "And this disabled state.";
    const lines = Array.from(
      { length: INBOX_PENDING_LIMIT - 1 },
      (_, n) => `Check option ${n + 1} too.`,
    );
    await steer.steerFromCrewmateTab(taskId, first, { images: fourFirst });
    await steer.steerFromCrewmateTab(taskId, second, { images: fourSecond });
    await steer.steerFromCrewmateTab(taskId, third, { images: [solidPng(1, 2, 3)] });
    for (const line of lines) await steer.steerFromCrewmateTab(taskId, line);
    await freshConversation(env, taskId)(NOTE);
    await endTurn(crewmate, taskId, "Handing off to a fresh conversation.");

    await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
    expect(fresh.promptCalls[0]?.split(NOTE)).toHaveLength(2);
    expect(fresh.promptImageCalls[0]).toEqual(fourFirst);
    if (read) readPrompt(fresh);
    fresh.emit({ type: "turn_failed", taskId, error: OUTAGE });
    await endTurn(fresh, taskId);
    // Every later turn ends clean; the minute ticker's sweep runs past each backoff until the
    // lane is empty.
    let ended = 1;
    for (let sweeps = 0; sweeps < 20; sweeps += 1) {
      if (fresh.promptCalls.length > ended) {
        await endTurn(fresh, taskId);
        ended += 1;
        continue;
      }
      vi.setSystemTime(Date.now() + 16 * 60_000);
      await env.supervisor.watch.sweepInbox(Date.now());
      await tick();
      if (fresh.promptCalls.length === ended) break;
    }
    expect(fresh.promptCalls.length).toBe(ended);
    expect(env.inbox.allFor(taskId)).toEqual([]);

    const all = fresh.promptCalls.join("\n");
    const pictures = fresh.promptImageCalls.flatMap((call) => call ?? []);
    const times = read ? 1 : 2;
    expect(all.split(NOTE)).toHaveLength(times + 1);
    expect(all.split(GOAL)).toHaveLength(times + 1);
    expect(all.split(first)).toHaveLength(times + 1);
    expect(pictures.filter((picture) => picture.data === fourFirst[0]?.data)).toHaveLength(times);
    expect(all.split(PROVIDER_FAILED_RETRY_LINE)).toHaveLength(read ? 2 : 1);
    for (const message of [second, third, ...lines]) expect(all.split(message)).toHaveLength(2);
    expect(crewmate.promptCalls).toHaveLength(1);
    await env.supervisor.disposeAll();
  },
);

it.each([
  { when: "before it read its prompt", read: false },
  { when: "after it read its prompt", read: true },
])(
  "retries the first turn of the conversation a quit's handoff opened with the brief's picture, failed $when, serving each part once more only if unread",
  async ({ read }) => {
    const { env, taskId } = await started(false, {}, true);
    await freshConversation(env, taskId)(NOTE);
    const { supervisor, boot } = await relaunchAfterQuit(env);
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(1));
    expect(boot.promptImageCalls[0]).toEqual([pngImage]);
    if (read) readPrompt(boot);
    boot.emit({ type: "turn_failed", taskId, error: OUTAGE });
    await endTurn(boot, taskId);
    // Past the retry's longest backoff, the lane's sweep the minute ticker runs.
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await supervisor.watch.sweepInbox(Date.now());
    await vi.waitFor(() => expect(boot.promptCalls).toHaveLength(2));
    const retry = boot.promptCalls[1] ?? "";
    if (read) {
      expect(retry).toContain(PROVIDER_FAILED_RETRY_LINE);
      expect(retry).not.toContain(NOTE);
      expect(retry).not.toContain(GOAL);
      expect(boot.promptImageCalls[1] ?? []).toEqual([]);
    } else {
      expect(retry.split(NOTE)).toHaveLength(2);
      expect(retry.split(GOAL)).toHaveLength(2);
      expect(boot.promptImageCalls[1]).toEqual([pngImage]);
    }
    await endTurn(boot, taskId);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await supervisor.watch.sweepInbox(Date.now());
    await tick();
    expect(boot.promptCalls).toHaveLength(2);
    await supervisor.disposeAll();
  },
);

it("keeps the handoff through a wait for a model, then opens it fresh with the note once", async () => {
  const routing = realRouting();
  let terraSignedIn = false;
  const accountFor = (crew?: { model?: string }) =>
    crew?.model === terra.id && !terraSignedIn ? undefined : "acct-codex";
  const accounts: AccountAttachment = {
    selectForSpawn: vi.fn(async (_task: string, _provider: string, crew?: { model?: string }) =>
      accountFor(crew),
    ),
    pickForSpawn: vi.fn(async (_task: string, _provider: string, crew?: { model?: string }) => {
      const accountId = accountFor(crew);
      return { ...(accountId ? { accountId } : {}), record: () => {}, selected: () => {} };
    }),
    reselectForResume: vi.fn(async (_taskId: string, held: string | null) => ({
      ...(held ? { accountId: held } : {}),
      changed: false,
    })),
    labelOf: () => "personal",
    servingState: () => `terra:${terraSignedIn}`,
  };
  const crewmate = fakeCrewmate({
    model: sol,
    resume: { backend: "pi", sessionFile: savedTranscript("s1") },
  });
  const fresh = fakeCrewmate({
    model: terra,
    sessionId: "s2",
    resume: { backend: "pi", sessionFile: savedTranscript("s2") },
  });
  const env = setup(crewmate, { realRouter: routing.make, accounts, crewmates: [fresh] });
  const { taskId } = await env.supervisor.intake.commission({
    title: "Add the export flag",
    intent: intentOf("add the export flag and document it"),
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  await freshConversation(env, taskId)(NOTE);
  // Sol leaves every level, and Terra has no account yet.
  routing.takeSolOffEveryLevel();
  await endTurn(crewmate, taskId);
  await tick();
  expect(env.sessionSpecs).toHaveLength(1);
  expect(waitNotes(env, taskId)).toHaveLength(1);
  expect(
    env.tasks.timeline(taskId).some((entry) => entry.text?.includes("could not open") === true),
  ).toBe(false);

  terraSignedIn = true;
  await env.supervisor.watch.sweepInbox(Date.now() + 60_000);
  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  expect(env.sessionSpecs).toHaveLength(2);
  const reopened = env.sessionSpecs[1]?.shape;
  expect(reopened?.turns === "rolling" && reopened.record.resume).toBeUndefined();
  expect((fresh.promptCalls[0] ?? "").split(NOTE)).toHaveLength(2);
  await tick();
  expect(fresh.promptCalls).toHaveLength(1);
  await env.supervisor.disposeAll();
});

it("opens the handoff's conversation before a switch to another model asked in the same turn, which runs at its turn's end", async () => {
  const grok = { provider: "xai", id: "grok-5" };
  const codex = { provider: "openai-codex", id: "gpt-6.1-sol" };
  const opened: { crewmate: ReturnType<typeof fakeCrewmate>; resumed?: string }[] = [];
  const open = vi.fn(async (spec: SessionSpec) => {
    const model = spec.model ?? grok;
    const crewmate = fakeCrewmate({
      model,
      sessionId: `s${opened.length + 1}`,
      resume: { backend: "pi", sessionFile: savedTranscript(`s${opened.length + 1}`) },
    });
    const shape = spec.shape;
    opened.push({
      crewmate,
      ...(shape.turns === "rolling" && shape.record.resume?.backend === "pi"
        ? { resumed: shape.record.resume.sessionFile }
        : {}),
    });
    return crewmate as ModelSession;
  });
  const env = setup(fakeCrewmate(), {
    routedModel: grok,
    movePick: (shape) => (shape.override_model_id ? codex : grok),
    modelName: (model) => model.id,
    open,
  });
  const { taskId } = await env.supervisor.intake.commission({
    title: "Add the export flag",
    intent: intentOf("add the export flag and document it"),
  });
  await vi.waitFor(() => expect(opened[0]?.crewmate.promptCalls).toHaveLength(1));
  const first = env.tasks.get(taskId)?.sessionFile;
  expect(
    (
      await env.supervisor.moves.requestMove(taskId, {
        by: "captain",
        model: "openai-codex/gpt-6.1-sol",
      })
    ).ok,
  ).toBe(true);
  await freshConversation(env, taskId)(NOTE);

  await endTurn(opened[0]?.crewmate as ReturnType<typeof fakeCrewmate>, taskId);
  await vi.waitFor(() => expect(opened[1]?.crewmate.promptCalls).toHaveLength(1));
  // The handoff opens on the model the turn ran on; the switch still waits.
  expect(opened[1]?.resumed).toBeUndefined();
  expect(opened[1]?.crewmate.modelRef()).toEqual(grok);
  expect(env.tasks.get(taskId)?.shape?.model_switch).toBeDefined();
  expect((opened[1]?.crewmate.promptCalls[0] ?? "").split(NOTE)).toHaveLength(2);

  await endTurn(opened[1]?.crewmate as ReturnType<typeof fakeCrewmate>, taskId);
  await vi.waitFor(() => expect(env.tasks.get(taskId)?.model).toBe("openai-codex/gpt-6.1-sol"));
  await tick();
  // The switch carries the new conversation on, and the one that handed off is never opened again.
  expect(opened.map((each) => each.resumed).filter((file) => file === first)).toEqual([]);
  expect(opened).toHaveLength(3);
  expect(opened[2]?.crewmate.modelRef()).toEqual(codex);
  const told = opened
    .slice(1)
    .flatMap((each) => each.crewmate.promptCalls)
    .join("\n");
  expect(told.split(NOTE)).toHaveLength(2);
  expect(told.split(GOAL)).toHaveLength(2);
  await env.supervisor.disposeAll();
});

it("opens a handoff kept across a quit fresh on the model a waiting switch moves it to, with the note once", async () => {
  const grok = { provider: "xai", id: "grok-5" };
  const codex = { provider: "openai-codex", id: "gpt-6.1-sol" };
  const opened: { crewmate: ReturnType<typeof fakeCrewmate>; resumed?: string }[] = [];
  const open = vi.fn(async (spec: SessionSpec) => {
    const crewmate = fakeCrewmate({
      model: spec.model ?? grok,
      sessionId: `s${opened.length + 1}`,
      resume: { backend: "pi", sessionFile: savedTranscript(`s${opened.length + 1}`) },
    });
    const shape = spec.shape;
    opened.push({
      crewmate,
      ...(shape.turns === "rolling" && shape.record.resume?.backend === "pi"
        ? { resumed: shape.record.resume.sessionFile }
        : {}),
    });
    return crewmate as ModelSession;
  });
  const env = setup(fakeCrewmate(), {
    routedModel: grok,
    movePick: (shape) => (shape.override_model_id ? codex : grok),
    modelName: (model) => model.id,
    open,
  });
  const { taskId } = await env.supervisor.intake.commission({
    title: "Add the export flag",
    intent: intentOf("add the export flag and document it"),
  });
  await vi.waitFor(() => expect(opened[0]?.crewmate.promptCalls).toHaveLength(1));
  const first = env.tasks.get(taskId)?.sessionFile;
  await env.supervisor.moves.requestMove(taskId, {
    by: "captain",
    model: "openai-codex/gpt-6.1-sol",
  });
  await freshConversation(env, taskId)(NOTE);
  // The app quits while the turn that asked is still running.
  await env.supervisor.disposeAll();

  const inbox = new InboxStore(env.db);
  inbox.resetInFlight();
  const relaunched = reboot(env, open, {
    tasks: new TaskService({ db: env.db, repos: env.repos, strict: true }),
    inbox,
    ...(env.router ? { router: env.router as unknown as Router } : {}),
    modelName: (model) => model.id,
  });
  relaunched.watch.announceCarryOn();
  await relaunched.watch.sweepInbox(Date.now());
  await vi.waitFor(() => expect(opened[1]?.crewmate.promptCalls.length).toBeGreaterThan(0));
  expect(opened[1]?.crewmate.modelRef()).toEqual(codex);
  expect(opened[1]?.resumed).toBeUndefined();
  expect(opened.map((each) => each.resumed).filter((file) => file === first)).toEqual([]);
  expect((opened[1]?.crewmate.promptCalls[0] ?? "").split(NOTE)).toHaveLength(2);
  await relaunched.disposeAll();
});

it("opens one new conversation when the turn that handed off then fails at the context limit", async () => {
  const { env, crewmate, fresh, taskId } = await started();
  await freshConversation(env, taskId)(NOTE);
  crewmate.emit({
    type: "turn_failed",
    taskId,
    error: "This request exceeds the context window. Shorten it before trying again.",
    contextOverflow: true,
  });
  await endTurn(crewmate, taskId);

  await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
  await tick();
  expect(env.sessionSpecs).toHaveLength(2);
  const told = fresh.promptCalls[0] ?? "";
  expect(told.split(NOTE)).toHaveLength(2);
  expect(told.split(GOAL)).toHaveLength(2);
  await endTurn(fresh, taskId);
  await tick();
  expect(env.sessionSpecs).toHaveLength(2);
  expect(fresh.promptCalls.join("\n").split(NOTE)).toHaveLength(2);
});
