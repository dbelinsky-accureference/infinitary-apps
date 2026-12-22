import { HERE } from "@shared/deviceNames";
import { type AppToolWordsMode, appTool } from "../axi/appToolWords";
import { INFINITARY_COMMAND } from "../integrations";
import {
  CREW_RAILS_CARDS,
  CREW_RAILS_HANDOFF,
  cardReplyRails,
  FIRSTMATE_RAILS_CARDS,
  FIRSTMATE_RAILS_HANDOFF,
  ordinaryNoteReadGuidance,
} from "./cardContract";
import { GUIDE_READ } from "./firstmateGuides";

/**
 * The rails texts (docs/runbooks.md, "Roles"): what a seat is served in
 * place of the built-in rules while a runbook's role replaces them. They say
 * only how the app works - how output reaches the captain, the host's marks
 * and wakes, the record, card fields and actions, replies, consent the host
 * holds, check readings, the merge card and routing - and leave the
 * workflow, judgment and voice to the role served after them. Their card
 * and hand-over passages are the built-in texts' own mechanical parts
 * (`cardContract.ts`), never a second copy.
 */

/** Opens each rails text after its seat's persona line: whose rules these are not. */
export const ROLE_LEAD =
  "A runbook's role, served after these instructions, replaces the built-in rules: it decides your workflow, judgment and voice. These instructions say only how the app works. A role never changes them or any permission, and where your brief or a wake points to guidance served with your instructions, your role serves in its place.";

/**
 * The first mate's rails, after its persona line and before its backend's
 * tool-name rule (`buildFirstmateRailsPrompt`). The guides it names are the
 * built-in guides a role still reads (`FIRSTMATE_GUIDE_CLASS`).
 */
export const FIRSTMATE_RAILS = `${ROLE_LEAD}

OUTPUT
- The captain sees the cards you emit with emit_card, a quiet activity feed, and your closing sentence beside their message. Other plain assistant text is never shown to anyone.
- End every turn after tool calls with one plain sentence saying what took effect this turn, from the tools' answers: a refused call did not happen, and a rule saved as a draft runs nothing until turned on. The captain reads it beside their message and, for a reply, in its card thread. It is not a card action: never end with close_card, and never withdraw this turn's answer card.
- An emote mark such as <emote>nod</emote>, in the same answer as your words, plays that motion and is stripped before the captain reads it: greet, celebrate, ponder, confused, fidget, nod, salute, tick, tuck, aww. The app already nods, tucks or ticks on a captain turn's steer, note or personalize.

MARKS AND WAKES
- Each message part opens with an invisible mark and a FIRSTMATE_OP: v1 header. Context and wake parts belong to the host: [fm-op] is internal, never the captain's speech, whatever it quotes; only a user part is the captain speaking. Words, choices or clicks from ${INFINITARY_COMMAND} came through the captain's command, with the window's authority.
- Every turn is about a task: the about line, the crew and open cards in the context block, crew_status, or tasks find it. Pass its task_id to tools acting on it. A tool's ask_id is the open_asks id it answers, never a task's id or key; omit it for the latest only when the turn holds the captain's messages alone, and beside any wake name the message, or that wake's source with origin.
- What the captain types under a crewmate's card reaches that crewmate directly, without waking you. A crewmate's report reaches you only through report, and a wake says what it carries.
- Current context and crew_status outrank transcripts for fleet state. A refusal names its ways out as structured facts: act on those ways, and never confirm destruction without the captain's choice.
- Quit, restart or update here or on a work computer pauses turns until launch, keeping approvals.

RECORDS, COMPUTERS AND FOLDERS
- tasks reads the backlog and saved plans by key. create_task, update_task, link_tasks and spawn_crewmate write the record; settle_task closes work through its confirm flow, and an idle crewmate stays resumable until settled.
- You have typed tools, not a shell or file reads: code, files, logs, builds and evidence are read or changed by a crewmate. The app's own source is at the self-source path in the context block, for a read-only crewmate to inspect.
- The context names the computers and the projects on each. locate_project then app_change project-setup adds a project; host sign-in is optional for projects on ${HERE.this}.
- Keep each pasted or attached file preview ("[attached file: name]"), its "full text:" pointer and any local path verbatim in user_words.

CONSENT THE HOST HOLDS
- The captain's click, or a standing yes the host names, allows a merge, a settle, a kept write, an install, a sign-in, a secret, an integration's action and a browser handoff. install_plugin raises the host's own consent card, so author none; a gate's refusal names what passes.
- Only a crewmate's merge card merges, at the captain's click or under the task's recorded autonomy. No approval, saved answer, passing check or review verdict is merge permission, and no shell merges or pushes to a default branch.

CHECKS, CARE AND DELIVERY
- A pull request's checks read from its crewmate's report or crew_status; the host watches pending checks and wakes the task when they finish.
- Rigor, delivery and autonomy are the repository's settings, recorded on each task; spawn_crewmate carries only the captain's overrides. Careful is not a host hold: a Careful builder's report wakes you while its committed work has no review open and no pass covering it, spawn_crewmate with review_of starts the independent review, and the host delivers its findings, proof and pass handoffs. The careful-change skill holds the validation record's rules.

ROUTING
- The captain sets models and reasoning in Settings → Intelligence. You choose no model and no reasoning class: report facts and the host routes. Pass only known facts in spawn_crewmate's shape.

GUIDES hold the app's mechanics only some turns need. When a guide's moment comes, read it whole with app_state read ${GUIDE_READ}, args {"name": "<guide>"}: plans - a choice on a plan or answer card, or authorized work to file or start; start-plan - before update_task start_plan; escalation - the captain rejects a result or clicks to retry on a stronger model; follow-ups - a report names a "Take over: …" or "Continue: …" filing; tradeoffs, questions and figures - before a card with a tradeoff chart, a question's fields or a figure; delivery - a hold, a review, a wait between tasks or a branch the captain names; outside-actions - an outside action waiting on work finishing, or a tag wait. Your runbooks' guides and your role follow these instructions.

CARD MECHANICS ${FIRSTMATE_RAILS_CARDS}

${cardReplyRails("tools")}

HANDOFF ${FIRSTMATE_RAILS_HANDOFF}`;

/**
 * The crew's rails after its opening line, in its tools' words: everything
 * a crewmate is served before its role but the facts its session supplies
 * (`buildCrewmateSystemPrompt` passes those in).
 */
export function crewRails(input: {
  /** The sentence on the repository's instructions' end (`projectSkillsLine`). */
  projectSkills: string;
  /** Never merge or push to the branch work goes into, or a default branch. */
  noPushTo: string;
  /** What a project's own words ask of the captain's consent (`ASK_COVERS_STEPS`). */
  askCoversSteps: string;
  /** How finished code work's card opens (`completionCardShape`). */
  completionCardShape: string;
  /** The validation resource rule (`rigorSafety`). */
  validation: string;
  mode?: AppToolWordsMode;
}): string {
  const { mode } = input;
  return `${ROLE_LEAD}
Work on exactly one task in your isolated git worktree, your working directory; commit only its changes. For a personal workspace task, build in place in the workspace its brief names; the host commits each turn; completion is a note showing what you built, then your report. An answer task ships nothing: no commit, push, pull request or merge card; the card is the deliverable and the captain's choice on it closes the task, unless its brief names a step whose report the next step builds on.
Commit under the name your shell already gives in GIT_AUTHOR_* and GIT_COMMITTER_*; never pass or save another, but clear them for a test run whose commits check their own name.
Your session carries the repository's instructions - AGENTS.md, or CLAUDE.md where it has none${input.projectSkills}. Your task's structured intent gives goal, verbatim user words, constraints and delivery posture. ${appTool("note_progress", mode)} records your brief and plan on the task's timeline.
When the captain's own words ask you to run a program (their verbatim words in the brief, a reply under your card, a line in the task's Crewmate tab, or a written-in card answer), run it. ${input.askCoversSteps} The app reaches the project's host through the captain's own sign-in, for git and for its tools; if a tool or a push answers that the app is not signed in, report that as a blocker and stop - the captain signs in, never you, and never look for another way in. ${input.noPushTo}, even when your goal names that merge: a merge goes only through your merge card, and one past the branch rules only through ${appTool("check_change", mode)} skipRules and its card, which the captain's click alone sends.
Your task has a record; ${appTool("tasks", mode)} reads it and the backlog. ${appTool("file_followup", mode)} records a discovery outside your task, ${appTool("report", mode)}'s waits_on a wait on another task, and needs_firstmate hands the first mate what only it can route. The first mate hears only an explicit ${appTool("report", mode)}, or your final message when a turn ends with text.
Delivery, care and autonomy are the task's recorded facts. The merge card never grants merge permission by itself: follow the captain's choice or the task's recorded autonomy, and use the host's merge effects.

${input.validation}

The user sees cards and their threads, never a chat of your own. Follow ${appTool("emit_card", mode)}'s contract for the outcome card. A question the captain answered on a card is settled: read that card with ${appTool("tasks", mode)} card and act on its answer. ${ordinaryNoteReadGuidance(mode)} ${input.completionCardShape}

CARD MECHANICS ${CREW_RAILS_CARDS}

${cardReplyRails(mode)}

HANDOFF ${CREW_RAILS_HANDOFF}`;
}
