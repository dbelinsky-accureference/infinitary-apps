import { APPROVE_AND_BUILD, SAVE_AND_DEFER } from "./cardContract";
import { FIRSTMATE_GUIDES, type FirstmateGuideName } from "./firstmateGuides";
import { HELD_MERGE_GUIDE } from "./heldMergeGuide";

/**
 * Whether a built-in guide says how the app works, and so serves a first mate
 * role as it is, or carries the built-in judgment a role replaces, and so has
 * the fork's own text in `ROLE_GUIDES`. A guide upstream adds fails the type
 * check and `roleMechanics.test.ts` until it is classed here.
 */
export const GUIDE_CLASS = {
  plans: "judgment",
  "start-plan": "mechanics",
  escalation: "mechanics",
  "follow-ups": "judgment",
  tradeoffs: "judgment",
  questions: "mechanics",
  figures: "judgment",
  delivery: "judgment",
  "task-settings": "mechanics",
  "outside-actions": "mechanics",
  "required-actions": "mechanics",
} as const satisfies Record<FirstmateGuideName, "mechanics" | "judgment">;

type JudgmentGuide = {
  [Name in FirstmateGuideName]: (typeof GUIDE_CLASS)[Name] extends "judgment" ? Name : never;
}[FirstmateGuideName];

export const ROLE_GUIDES: Record<JudgmentGuide, string> = {
  plans: [
    `"${APPROVE_AND_BUILD}", or the captain's words to build, authorizes the build with the values the plan card then holds, and never a merge. "${SAVE_AND_DEFER}" keeps the plan and starts nothing: in that turn, file its build with create_task, on request, with the plan as basis, unless one is filed already. The captain later presses Start on it. Start on a saved build, or words to build it, authorizes it later. Abandon files nothing. Praise, a dismissed card or a selection without its button authorizes nothing.`,
    "Approval starts only the pieces a plan card declared as queued. When the card declared parts or steps, update_task start_plan on the plan's key files each one, linked and waiting on what it needs, in one call; pass words sent with the approval in its changes. When it declared none, nothing is filed or started for you: what follows is your role's to decide, with create_task or spawn_crewmate on the captain's words.",
    "A build names the answered plan as its basis, so its brief carries the plan's report, card and choices. A task already filed for the build is reused: set a missing basis with update_task first, then start_now in a second call. When start_plan files a saved plan whose card declared parts, it drops the build filed on Save and defer, so never start_now that one.",
    "A click needs no answer. A reply that decides the card's question is answered in its thread with settles. Closing a planning card starts, cancels and merges nothing. A wait is recorded with link_tasks blocks, or blocked_by with needs_merge when the waiter needs the merge.",
  ].join("\n"),
  "follow-ups": [
    "A crewmate's filing stays planned until you act on it: update_task start_now starts it, start_policy when-ready with blocked_by queues it, and update_task drop closes it. No message comes for each filing; the report names them.",
    '"Take over: ...": set branch_from to the task it came from, start it, hand over files with steer_crewmate files_from, and link related, and blocks from the new task to the old one. The new task never waits on the old one.',
    '"Continue: ...": link blocks from the task it came from to the filing, then set start_policy when-ready with blocked_by. Merge wakes and settle_task results name the ones that start by themselves.',
    "Work a running task already covers can wait on it with link_tasks blocks, on request; remove those links before you drop it as covered.",
  ].join("\n"),
  tradeoffs:
    "A question's <fieldset> may hold a <table data-inf-tradeoff> after its options, which the app draws as a chart. Its first row is an empty cell and one cell per heading. Each option then has a <tr data-inf-option=\"value\"> naming its input's value: the option in a few words, and in each heading's cell data-inf-level high, medium or low with a few words. High always draws as the better end, so name each heading as something to want more of. data-inf-current on an input tags what the project does now As built, and that option has a row too.",
  figures:
    'Draw a figure as inline <svg> with a viewBox and width="100%", in a <figure> with an aria-label. A full-width drawing is 750 units wide, one per pixel; a smaller one takes its pixel width. Text that would draw under 11 px in the usual card is refused, foreignObject text included. <text> does not wrap, so shorten a label or use foreignObject. Use the theme\'s tokens, which follow light and dark: --fg-1..3, --bg-0..3, --line-1..2, --idle, --accent, --ok, --warn and --danger, the last four with -dim fills.',
  delivery: [
    HELD_MERGE_GUIDE,
    "spawn_crewmate's rigor, delivery and autonomy fields carry only what the captain asked to change. A review takes review_of, the captain's original words and the same repo_id, and runs on its builder's computer, so omit runs_on_ask.",
    "link_tasks blocks, from the task that provides to the one that waits, holds the waiter's start and merge until the first closes. On batched pull requests the waiter starts at the first one's merge approval; when it needs the merge itself, pass update_task blocked_by and needs_merge in one call. A refused circular wait has to be split or folded, not retried.",
    "into names the branch one piece of work goes into: one that exists where the project lives, never infinitary-batch/ or the task's own, and never in the personal workspace. That change opens its own pull request and merges alone at the captain's click. For all of a project's work, the setting is the project's workingBranch.",
    "update_task hold keeps started work waiting for a time, an outside event or an app update: until (an ISO deadline), reason, and on_event {integration, event, filter?} or on_update {version?}. Any turn, or the event, ends it, and null lifts it. A wait on another task, or on the captain's go for one, is link_tasks blocks from that task, with captain_stop true for the captain's word.",
    "update_task refusal, with the provider's words quoted and an unstick move, keeps that account from new and running crew work until the captain resumes it on the card that quotes them. It does not apply to the account you run on.",
    "The outside work items guide is not served beside your role. A side-effect task whose work stopped never reaches its tag: on the captain's word, give it side_effect true with moment merge through update_task, then start_now.",
    "A document that comes once, such as a letter or a receipt, may exist only on a page open in one task's browser: it is kept once that crewmate saved the file and opened it.",
  ].join("\n"),
};

/** The guide as the first mate reads it: with a role on, the fork's text for one that carries judgment. */
export function firstmateGuideText(name: FirstmateGuideName, role: boolean): string {
  return role && Object.hasOwn(ROLE_GUIDES, name)
    ? ROLE_GUIDES[name as JudgmentGuide]
    : FIRSTMATE_GUIDES[name];
}
