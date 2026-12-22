# Review handoffs

An independent review reads one change over many rounds: the builder fixes findings, records live validation, answers questions and moves its head.
This page owns what the reviewer is served: each round in a new conversation, the whole assignment once per conversation, and after that only what changed since the conversation last read it.
It also owns a crewmate's own handoff to a new conversation, which any crewmate can ask for and which never crosses a review round.
What the review judges, its verdict and its rounds are `docs/delivery-rigor.md` ("Careful", "The review history"); how a held message is resent is `docs/inbox.md`.

## A new round, a new conversation

The reviewer is independent of the build: it reads the diff, the change's offer as a pull request would carry it (the merge card the captain read and its risk rationale, and the pull request when one is open), the evidence and what was decided in earlier rounds.
It never reads the builder's account of the change, its reports' text or the result a report declared; of the builder's reports it reads only the answers to its findings, in the reread handoff and the review history.
So each review round opens a new reviewer conversation, and no conversation carries one round's reading into the next.

A round ends with the reviewer's typed verdict.
The first review turn after it that carries the builder's report returned to the reviewer (`Reviews.returnToReview`), or that would assign a head, evidence revision or validation state other than the one the verdict read, opens a new conversation, whatever woke it: the builder's report, the captain's or the first mate's words, or a card answer that comes with a newer commit (`Reviews.roundEndedBy`).
The turn decides it where it reads its assignment (`ReviewReads.refreshReview`), before it moves anything, so no model takes its words in the conversation that judged the last round.
The first turn of a conversation that a restart opened after the verdict, such as a handoff's, decides it the same way.
The host queues a `round` restart on the review's lane (`CrewSessions.queueRoundRestart`), once per verdict, and takes every other restart off the lane, since what each carries, a handoff note or the earlier transcript, belongs to the round that ended.
The turn's words wait for the new conversation: a live crewmate is let go and reopened fresh (`CrewRenewals.renewConversation`), a closed one is reopened on its record and its turn renews it the same way, and a round restart still waiting opens fresh at the next open (`CrewSessions.waitingRestart`).
The review's Activity line for the new round is written once that new conversation is accepted (`CrewSessions.openResumed`), never before an open that can still wait or fail.
That conversation's first turn serves the restart's words, which say a new round opened and name no earlier transcript, and the rest of the first brief, then the turn's words, then the whole assignment under "Current review assignment" (`composePrompt`, `src/core/orchestrator/promptContext.ts`).
The reread handoff carries the builder's report as its answer only when the review's newest verdict handed the builder fixes, whether or not the captain answered the reviewer's card since (`verdictSentFixes`, `src/core/orchestrator/reviewHistory.ts`).
After a proof or ship handoff, or a verdict that handed the builder nothing, it carries none of the report: it says the change moved, or, when nothing moved and it returns for the captain's answer on the reviewer's card since the verdict, that the captain answered and the change, its evidence and its validation state are as the verdict read them.
A reread still on the lane is served by the same rule as of when it was queued (`CrewFacts.deliverableRows`), so one an earlier build queued with a proof report before an update reaches the reviewer without it.
The review history in the assignment keeps each earlier round's findings and the builder's answer the host returned to them, so a later round reads every answer, not only the newest (`docs/delivery-rigor.md`, "The review history").
The same rounds are published as the pull request's Review log with only the words the reviewer and the builder wrote for it (`docs/forge.md`, "The Review log").
Card and reply turns at the verdict's version keep the round's conversation, and so does every turn of a round whose new conversation has not given its verdict yet.

## A crewmate's own handoff to a new conversation

Any crewmate, a reviewer or an unsafe data reader included, can end its conversation and carry on its task in a new one with `fresh_conversation`, giving a handoff note.
It is how a crewmate clears its context instead of compacting it: the new conversation reads the brief and the note, never the earlier chat.
The note is required and trimmed, and holds at most 12,000 characters (`FRESH_CONVERSATION_NOTE_LIMIT`, `src/core/pi/crewmateTaskTools.ts`).
A blank note is refused, and so is a longer one, whose answer names its length and asks for pointers to files and records rather than copies of them.

The call is the turn's last action.
The host keeps a `handoff` restart on the task's lane at once, naming the conversation that asked and the note (`CrewRenewals.acceptHandoff`, `CrewSessions.queueHandoff`), and stops nothing while the turn runs.
When that turn ends, the host lets the conversation go and opens a new one through the same renewal a new round uses (`CrewRenewals.renewConversation`).
The turn's closing words are not a report, so nobody is woken and the task stays open; a handoff is neither a completion nor a review verdict.
The new conversation's first turn serves the restart's words once: that the crewmate asked for a new conversation, the task's key, where the earlier transcript is saved, the brief its first turn served, then the note, said to be context and not a change to the brief or anyone's consent (`crewmateRestartText`).
A clean turn end spends that row, so no later turn serves the note again.
The earlier transcript stays where it was and stays on the task's record of sessions; the task, its working copy, approvals, restrictions, review assignment and waiting messages stay as they were.
A message that arrives after the call is not steered into the conversation that asked: it waits on the lane and reaches the new conversation after the note (`CrewSteer`, `CrewWatch.takesSteersMidTurn`).
The Activity line for the handoff is written once the new conversation is accepted (`CrewSessions.openResumed`).

The call is refused, naming why and changing nothing:

1. While a review's new round is queued or its first turn runs in its new conversation (`CrewSessions.roundRenewing`): a round opens fresh by itself, and a note never crosses into it.
2. In a turn that already recorded the review's typed verdict, which ends the round.
3. From a conversation the task has already left, or once the task closed.
4. From a conversation not yet on the task's record.
5. A second time from the same conversation, so only the first note is carried.

A handoff accepted earlier in a turn whose typed verdict then ends the round is dropped with an Activity line, and the next round opens with no note (`CrewSessions.dropHandoff`).
A handoff from a later turn of the round, such as an answer to the captain at the verdict's version, opens its conversation, and when the builder's version moved meanwhile, that conversation's first turn ends the round before a model reads anything: the handoff is dropped with the same Activity line, and the next round opens with no note for the message that comes for it.

A handoff is kept until its new conversation is accepted, and is never carried twice:

- Its row is kept before anything opens, so after a quit or crash the next launch opens the task fresh with it (`CrewSessions.waitingRestart`); a message the quit cut goes again once its grace passes, into the new conversation.
- One that waits for a model, or whose new conversation was not accepted, stays on the lane and opens fresh once a model can take it.
- One whose new conversation fails to open is said on the task's Activity and wakes the first mate as a failed turn naming the handoff; the note stays on the lane for the next open.
- One whose new conversation's first turn fails at its provider, or is cut by a quit, goes again in that conversation once the provider answers, after a relaunch or the end of its account's hold too, without words that conversation already holds while the app runs (`docs/inbox.md`, "The honest retry").
- A turn that hands off and then fails at the model's context limit opens one new conversation, with the note.
- In a personal workspace, the new conversation opens only once the commits of the turns before it have landed or failed, so its edits never enter them, and a message that arrives meanwhile waits for it (`docs/lessons.md`).
  A Switch now that replaces the crewmate meanwhile opens it on the new model, under the same wait.
- The brief goes once: when the new conversation's first turn also carries the brief's own message, which a quit during the task's first turn put back, the restart's words serve it and that message is spent unsent; a brief with pictures goes again for its pictures alone, since only its message holds them (`placeBriefAgain`).
  Those pictures ride right after the restart, which the turn reads first and keeps when it leaves a message for a later turn, and count against one model request's pictures, so a message past them waits, whole, for the next turn; while a copy is unavailable, the brief's message waits on the lane in those words alone, as any message with an unavailable picture does, and goes once the copy is back (`docs/inbox.md`, "Pictures ride the row by reference").
- A switch to another model or a move to another computer that waits for the same turn's end runs at the end of the new conversation's first turn instead, so only the handoff's conversation serves the brief (`CrewTurns.afterTurn`).
- After a quit before that turn ended, a switch that waited on the record runs as the task reopens, and opens the handoff's conversation fresh on its new model with the note (`CrewSessions.openResumed`).

Pi, Claude and Antigravity crewmates hold it as a tool whether their app tools are served as tools or as commands, since a reader has no shell to hold a command (`docs/axi-commands.md`).
A crewmate on a computer that runs work asks its home with `inf:work:fresh-conversation` (`src/shared/contract-changes/fresh-conversation.md`).
A home from before names no such tool, and a computer from before declares none, so a crewmate there goes without it until both are updated.
The tool grants no first mate tool, no new read or write, and leaves a reader's restrictions as they were.

## The whole assignment

A reviewer conversation that starts - the review's first turn, a new round, a renewed conversation and a restart after the context overflowed (`docs/claude-client.md`) - reads its whole assignment once (`reviewBriefParts`, `src/core/orchestrator/reviewBrief.ts`): the user's words, the goal, the review instructions and scope, the changed-file checklist, the verdict rules, the review history, the live-validation rules, the push condition and the assigned record, the kept proof files, the builder's evidence folder, the merge card the captain read, the steps handed to the captain, the delivery and any repair.
It serves none of the builder's reports.
The push condition sends the reviewer for the result of a check the project requires before a push to that check's output, which the builder saves at the exact head in its evidence folder, never to its reports.
The review instructions ask each finding that claims wrong behaviour for its reproduction path: an entry point the running application has, under a real deployment's configuration and data, each hop as file and line, and the outcome someone observes; a finding with no such path is dropped, or kept as info marked unproven.

The served live-validation record leaves out earlier scenario revisions and every review but the newest, and counts what it left out, naming the `tasks` read of the builder's key with field `live_validation` that serves them and none of the builder's reports.
The rule for a change that outgrew its plan names the builder's `basis` field, read alone, for the plan it is built from.

A review's basis section names the builder it reviews and copies none of the builder's reports.
It says how many the builder's record holds and that the assignment serves none (`basisSectionParts`, `src/core/orchestrator/intentBrief.ts`).
A repair assessment's brief and a plan critique's carry no builder's report, so their basis keeps the builder's or planner's reports as any other basis does (`isHostAssessment`).
A review started before this rule keeps the brief it was started with, and a restart of its conversation serves that brief's basis as this rule writes it: the line pointing at the builder's reports becomes the count, and the result the builder declared is left out (`independentReviewBrief`, `src/core/orchestrator/intentBrief.ts`).

## A handoff inside the same conversation

The host keeps what a reviewer conversation last read of its assignment (`ReviewRead`, `src/core/orchestrator/reviewHandoff.ts`): a digest of each part, the checklist, a digest of each served validation entry and of each review history entry.
It is held on the running task beside the conversation's id (`heldReview`), marked read the way the standing directions are (`crewDirections.ts`), and no longer counts once the conversation is summarized, renewed or reopened.

A later turn of the same round whose assignment changed, before the round's verdict, is served only the difference (`renderReviewHandoff`):

1. A lead line saying the assignment changed since this conversation read it, and the head it read when the head moved.
2. The goal and the sentence naming the assigned commit.
3. When the head moved, the commits and paths since the read head, newest first, up to 50 commits and 300 paths with the counts beyond them.
   A branch rewritten since the read, such as by bringing it up to date, is said as rewritten with the `git range-diff` that lines the two versions up; a range the host could not read is said with the `git log` and `git diff` that read it.
   Then the checklist's count at the new head and the paths that entered or left it.
4. Each other part whose words changed, whole: the scope, the verdict line, the history entries decided since the read (the whole history again when an earlier entry changed), and so on.
5. The live-validation entries changed since the read's state revision, by id: each new or reworded scenario, run, permission or newest review whole, and each one gone by name.
6. What it left out as unchanged, and the `tasks` query on the builder's key with field `live_validation` that reads its earlier validation entries and none of its reports.

A turn whose assignment did not change serves none.
A handoff the conversation has not read yet is not counted as read: the next turn serves the whole assignment again.

## On another computer

A builder on another computer reads its commits since the read head there: the `inf:working-copy:revision` order carries the read head as `since`, and its answer carries the commits and paths (`src/shared/contract-changes/review-since-read.md`).
A computer on an older build is not asked, and the handoff names the git commands that read them instead.

## Tests

`reviewHandoff.test.ts` holds that a second handoff after a read carries only the changed validation entry; that it stays under an eighth of the whole assignment a recorded review re-served when only one permission's state moved (42,580 characters); and, as a bounded check over every pair of 81 records (one scenario, one run, one permission and the newest review, each absent or in one of two versions), that the entries a conversation read with the handoff's changes applied give back the current record, reading the entries from the record itself.
`reviews.version.test.ts` lists the commits and paths since the read head after the builder commits again, through the host's own wiring, and runs a reviewer through a read, two validation changes and a restart: the handoffs carry only the changes, the restart serves the whole assignment with none of the builder's reports, and each served lookup of the builder's validation entries, run through the reviewer's own `tasks` tool, returns them and none of the builder's reports.
`reviews.rounds.test.ts` holds that a builder's answer to a findings verdict opens the next round in a new conversation, which its open asks for fresh, served the whole assignment and no builder's report, with one Activity line; that a third round's conversation reads each earlier finding and the builder's answer to it; that the captain's words at the verdict's version stay in its conversation while a turn that reads a newer commit opens a new one; that a round whose open fails writes its Activity line only when a later open is accepted; that a result the builder declared through its report tool reaches neither the first reviewer conversation nor a later round's, nor a later round of a review whose brief an earlier build saved with it; and that a reread an earlier build queued with a proof report opens the next round without it.
`crewRenewals.freshConversation.test.ts` calls `fresh_conversation` as the task's conversation holds it and holds that the turn that asked ends before one new conversation opens, served the brief and the note once and naming the earlier transcript, which stays unchanged on the record, with no report and no wake; that an unsafe data reader's new conversation keeps its fence and the same tools; that a blank, an oversized or a second note and a call from a conversation the task left are refused; that a message sent after the call waits and reaches the new conversation once, after the note; that the handoff survives a relaunch before its turn ended, a failed open and a wait for a model, opening fresh with the note once; that a handoff from the task's first turn, with a relaunch before or after the cut brief's grace or a provider failure after the call, serves the brief's words once and its pictures once, beside the restart and ahead of a message whose pictures then wait whole for the next turn, whether that message was queued on a backend that takes guidance only at its next turn before or after the call, or once its unavailable copy is back, without its words; that the new conversation's first turn, failed at its provider or cut by a quit, goes again in that conversation with the note, after a relaunch and once its account's spent allowance resets, without the note that conversation already holds, and with the brief's picture again only when it never read the turn that carried it; that a switch to another model asked in the same turn waits for the new conversation's first turn, which alone serves the brief and the note, and after a quit opens the handoff's conversation fresh on the new model; and that a turn that hands off and then reaches the context limit opens one new conversation.
`crewTurns.workspace.test.ts` holds that an ongoing personal task's turn that hands off is committed first and then opens its new conversation with the note, routing nothing; that a Crewmate tab line sent while that commit lands or fails waits and reaches the new conversation once, beside the note, with a failure still told to the first mate; that an earlier turn's commit landing first opens nothing; and that a Switch now in that wait opens the new conversation on the new model only once the commit lands, with the note and the line once.
`reviews.freshConversation.test.ts` holds that a reviewer's handoff its own verdict ends is dropped with one Activity line and the next round opens with no note, that a handoff from a reply turn after the verdict, while the builder commits, opens the next round with no note or earlier transcript, and that the call is refused after the turn's verdict and while the new round's first turn runs.
`toolCrossing.test.ts` holds that the note reaches the home's callback from a computer that runs work, `crewSteer.delivery.test.ts` that the first prompt a relaunch's handoff conversation takes there keeps the restart, the brief and the note when one frame splits it, `placedRestartRecovery.test.ts` that a crewmate there that hands off gets a new conversation there, served the brief and the note once, with the earlier one kept on the record, and `crewSessions.appCommands.test.ts` that every runtime holds the tool with the commands switch off or on, a reader too.
`reviews.wakes.test.ts` holds that a proof read after a clear verdict, with no findings or with an informational note, carries none of the builder's proof report.
`reviewHistory.test.ts` holds that a reread an earlier build recorded with no answer span, in that build's own words, still reads as the builder's answer after a fix handoff, with the captain's card answer between or not, and not after a proof handoff or a verdict that handed the builder no fix.
`reviews.answerReturn.test.ts` holds that the builder's answer to a verdict's fix returns to the reviewer when the captain answered the reviewer's card first, and that after a verdict with only a question for the captain, the captain's As built answer returns with words saying the captain answered and nothing moved.
`crewSession.test.ts` holds that a new round's restart words name no earlier transcript and no task to continue, and `intentBrief.test.ts` that the brief serves no builder's report, asks a behaviour finding for its reproduction path, and points at a plan through a read that returns none of the builder's reports.
`settleOwners.keptMergeRepairs.test.ts` holds that a repair assessment's basis keeps the builder's report.
`workspaceService.test.ts` and `workingCopies.test.ts` hold the commits and paths since a read, here and on another computer.
`workingBranchPrepare.test.ts` holds that only a computer that lists the change is sent the read version.
