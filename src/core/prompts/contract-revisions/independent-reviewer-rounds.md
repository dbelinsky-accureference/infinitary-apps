# Each review round is read by an independent reviewer

Outside request: item 1, "Independent reviewer", of https://github.com/dbelinsky-accureference/forge/issues/3.
It asks for a fresh reviewer conversation each review round, with a brief that leaves out the builder's report, so the reviewer sees the diff, the pull request and the earlier rounds' findings and answers only, and for a reproduction-path rule for behaviour findings.

- **A new conversation each round.**
  A round ends with the reviewer's typed verdict, and the first review turn after it that carries the builder's returned report, or would assign a head, evidence revision or validation state other than the one the verdict read, opens a new conversation, whatever woke it (`Reviews.roundEndedBy`, `CrewSessions.queueRoundRestart`, `CrewRenewals.renewConversation`).
  Its restart words (`crewmateRestartText`, home: the restart wake) say a new review round opened a new conversation, read by an independent reviewer holding nothing of earlier rounds beyond what the assignment serves: the review history's findings and the answers to them, and the message that follows.
  They name no earlier transcript and serve no "You are continuing your task" line.
  Card and reply turns at the verdict's version keep the round's conversation.
- **No builder's report in the assignment.**
  The review brief's report part is gone, and a handoff inside a round no longer serves the builder's newest report.
  The reviewer reads the change's offer as a pull request would carry it, the merge card and its risk rationale, and of the builder's reports only its answers to findings.
  The review instruction judges the change against the user's words alone, names the evidence folder and the live-validation record as the test record in place of the builder's Verified section, and drops "beside the builder's reasons for it".
  The steps part reads the saved offer only.
  The review basis counts the builder's reports and says the assignment serves none.
  A review an earlier build commissioned keeps its saved brief, and a restart of its conversation serves that brief's basis the same way: the line pointing at the builder's reports becomes the count, and the result the builder declared is left out.
- **The push condition reads the check's output in the evidence folder** (home: the push condition part of the brief, and the careful-change skill for the builder).
  Its lead now says the builder saves the check's output at the exact head in its evidence folder, where the reviewer reads the result, never in the builder's reports.
  Owed reads "when the builder's evidence folder holds no passing result" and confirm reads "from its output in the builder's evidence folder"; what each holds or clears is unchanged.
  The careful-change skill tells the builder to save that output at each version in its evidence folder, where its reviewer reads it.
- **The reread handoff keeps the builder's report** as its answer to the earlier findings, only when the review's newest verdict handed the builder fixes.
  A card answer the host relayed to the builder since that verdict does not change that, and a newer verdict that handed the builder nothing means the report answers no finding.
  `REVIEW_HANDOFF_NEXT.reread` and the honor rule call it the builder's answer.
  After a proof or ship handoff, or a verdict that handed the builder nothing, the handoff's words in place of the report say the last verdict raised no finding to answer and the change, its evidence or its validation state moved since.
  When nothing moved and the reread returns for the captain's answer on the reviewer's card since that verdict, they say instead: "the captain answered your Review finding card since your last verdict, and the change, its evidence and its validation state are as that verdict read them."
  A reread an earlier build queued before an update is served by the same rule, as of when it was queued, so a proof report it carried never reaches the reviewer.
- **The builder's answers stay in the review history** (home: the review history, `reviewHistory`).
  Each answer a reread returned is a history line, "The builder <key> answered: ...", under the round it answers, so a later round's new conversation reads every answer, not only the newest.
- **The fix handoff asks for an answer, not a build account** (home: `REVIEW_HANDOFF_NEXT.fix`).
  It adds: "Your next report without a check-back is your answer to these findings, which a new reviewer conversation reads: for each finding, the fix and its commit, or why you dispute it or cannot make it, and no account of how you built the change."
- **The reproduction-path rule** (home: the review instruction part of the brief).
  A finding that claims wrong behaviour names an entry point the running application has, under a real deployment's configuration and data, each hop as file:line and the observed outcome.
  The reviewer shows each hop reachable from the code, drops a finding whose path needs inputs, states or configuration no deployment has, and keeps one it cannot path as info marked unproven.

These are a crewmate's brief, a wake, a restart's words and the careful-change skill, whose sentences it only adds to.
The Firstmate's prompt and tools are unchanged, and no fixed context grows.

The served-sentence list from `node scripts/served-sentences.ts`, run against the change's base, marks nothing, since it reads the fixed prompts and tools and every sentence this revision removes or alters is in a brief, a wake or a restart's words.

- Crewmate: removed or altered sentences, 0.
- First mate: removed or altered sentences, 0.

The brief, wake and restart sentences it does alter, each marked:

- "...against the user's words above and the builder's report below."
  Altered to "...against the user's words above."
  Dropped: the builder's report.
- "Do not run tests: the builder's Verified section is the test record, together with the builder's evidence folder, which this brief names below when there is one (...)"
  Altered: the evidence folder and the live-validation record are the test record.
  Dropped: the builder's Verified section.
- "Read each part of the change beside the builder's reasons for it, and ask whether the goal needs what that part leaves in the code."
  Altered to "Ask of each part of the change whether the goal needs what that part leaves in the code."
  Dropped: "beside the builder's reasons for it".
- "A builder's report the host returns to you at the same version is its answer to your findings and takes a verdict."
  Kept, reworded to "A builder's answer to your findings that the host returns to you at the same version takes a verdict."
- "The builder's report:" and the report itself.
  Dropped.
- "Review any steps the builder hands to the captain, in the saved offer below or in the builder's report."
  Altered to "...in the saved offer below."
  Dropped: "or in the builder's report".
- The push condition's lead, "The builder runs it beside this review and states its result at the exact head in its report."
  Altered to "The builder runs it beside this review and saves its output at the exact head in its evidence folder, which this brief names: read the result there, never in the builder's reports."
- `PUSH_CONDITION_OWED`, "when the builder's report shows no passing result" and "A result the builder reports as failed".
  Altered to "when the builder's evidence folder holds no passing result" and "A result that output shows failed".
- `PUSH_CONDITION_CONFIRM`, "from the builder's report and evidence".
  Altered to "from its output in the builder's evidence folder".
- The review basis, "...your review assignment carries the newest as the builder's report. Read earlier ones with the tasks query, key <builder>, field reports, only when a finding turns on them."
  Altered to "Your review is independent of them, and your assignment serves none."
- A handoff's "The builder's newest report:" and "The builder's newest report is the host handoff above."
  Dropped, and its left-out line no longer names the builder's reports.
- A handoff's left-out line, "The builder's record holds the validation entries named before: read them with tasks, key <builder>, only when a finding turns on them."
  Altered to "...read them with tasks, key <builder>, field live_validation, only when a finding turns on them.": a read by key alone serves the builder's reports.
- The brief's "The builder's task record, this review's parent, also holds <what was left out>, left out here; read them with tasks only when a finding turns on them."
  Altered to "...read them with tasks, key <builder>, field live_validation, only when a finding turns on them."
- The outgrown-plan rule's "Read that plan with tasks: the builder's task record, this review's parent, names the task it is built from as its basis."
  Altered to "...names the task it is built from in its basis field, which field basis reads alone."
- `REVIEW_HANDOFF_NEXT.reread`, "...that the builder's report disputes...".
  Kept, reworded to "...that the builder's answer disputes...".
