# Hooks

A person's own hooks hold for crew work on every model: Claude's client, Pi and Antigravity.
A hook is a command written for Claude Code's hooks, and Infinitary runs it itself at the action gate ([action gate](action-gate.md)), before each crewmate call and after it.
A hook before a call can stop it, or hold it for the captain's yes; a hook after a call can fail its result, and its words reach the crewmate with that result.
An organization's administrator can set hooks of their own in its policy, which run ahead of the person's on every model, except that on Claude one Claude Code's own managed settings also hold runs under Claude Code's rules ("An organization's hooks", below).
The policy can also require a clean answer from one of the organization's hooks before each crewmate call that is not a read, and before each change the app itself makes to a task's working copy, on every computer or on Windows computers only ("Required hook answers", below).

## The Hooks row

Settings, General has a Hooks row under Crew actions, off by default (`HooksRow.tsx`).
Turned on, it lists every hook found, each with:

- when it runs, before or after a call, and which calls it covers on every model, read from its matcher;
- its exact command;
- each file the command names, with the first 16 hex characters of the SHA-256 of its bytes and a Read button that shows its text, as the source holds it at that fingerprint or as its kept copy (`inf:settings:hooks:file`);
- its time limit, its own or 60 seconds, at most 10 minutes;
- where it was found.

Above the list, a line says hooks run on the computer that runs the crewmate, in its working copy, and that what the programs a command starts do is not kept.
No hook runs until the person presses its Turn on.
A hook Infinitary does not run is listed as Not run, with the reason: another event than `PreToolUse` or `PostToolUse` (`Stop`, `SessionStart` and the rest), a hook type other than `command`, a command longer than 8,192 characters, a command naming a file over 1 MiB under the home or project folder, a command naming a file from the project's folder that has no kept copy, which would run what the crewmate's working copy holds (a user hook's `$CLAUDE_PROJECT_DIR/...`, `./...` or `../...` anywhere in the line, or a relative path where the line names its program or the script a shell or interpreter runs, such as `.claude/hooks/guard.sh` or `bash scripts/check.sh`; for a project hook, such a file missing from the project's folder), a matcher that is not a regular expression, a time limit that is not between 1 second and 10 minutes, or more than 64 hooks.
Turning the row off stops every hook at once and keeps what was turned on, so turning it on again restores them.
An organization's hooks list above the person's under Set by your organization, whether the row is on or off, read-only, each with its sources ("An organization's hooks").

## Where hooks come from

`findHooks` (`src/core/hooks/hookSources.ts`) reads three sources, each time the list is read:

- The `hooks` key of the person's Claude Code user settings, read through the client library's own settings reader, its user tier alone.
- Each project's `.claude/settings.json` and `.claude/settings.local.json`, read from the project's own folder, never a task's working copy; a project's hook covers only that project's tasks.
- Hooks written in the row's Add a hook form, kept in Settings.

A crewmate cannot add, change or turn on a hook: it writes only in its working copy, which is never a source.
The first mate reads the list through the `hooks` catalog line and says which hooks are on; its offer opens Settings, General, and it never turns one on.
Plugin hooks never reach a crewmate.

## Kept copies

Turning a hook on keeps a copy of its command and of each file its command names (`HomeHooks`, `src/core/hooks/homeHooks.ts`, the one writer, under `userData/hooks/files/<sha256>/<name>`).
A file counts when a word of the command, quotes taken off, names a regular file under the home folder or the project's folder, directly or through `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (`hookCommandFiles`, `src/core/hooks/hookCommand.ts`).
The command that runs names each kept copy in place of the file; what the named programs read when they run is not kept.
Only kept copies run.
A source that changed since, in its command, matcher, time limit or any file's bytes, shows Changed beside the approved copy, which keeps running until the person presses Turn on again; a hook no longer found shows Removed and keeps running until turned off.
Turn on names the fingerprint of what the person saw, and the home refuses it when the source changed since.
The kept copies cross with the record in a home move and stream to each computer that keeps a copy of it (`RECORD_ROOTS`, [devices](devices.md)).

## An organization's hooks

An administrator sets hooks in the policy key `hooks`, in Claude Code's own `hooks` shape ([administrator policy](managed-policy.md)), so a company's Claude Code hooks carry over unchanged.
Every source's hooks join, each hook once, and an unreadable source adds none; a task runs the hooks of its effective policy, the strictest of its home's and its computer's (`taskPolicy`).
Infinitary reads them from its own policy, never from Claude Code's settings files.

Each `command` hook at `PreToolUse` or `PostToolUse` runs ahead of the person's hooks at every crewmate call it covers, whether or not Hooks is on (`organizationRuns`, `src/core/hooks/organizationHooks.ts`).
It runs as written, with no kept copy, since the administrator installed what it runs: each program the line runs, and each script a shell or interpreter it names runs, is an absolute path, and no word names a file from the project's folder (`organizationCommandProblem`, `src/core/hooks/hookCommand.ts`).
A hook written another way stops every call it covers, and fails every result after one, rather than being left out, so a policy written wrong fails closed: a command that is missing, not absolute or from the project's folder, a matcher that is not a regular expression (it then covers every call), a time limit not between 1 second and 10 minutes, or `args`.
The first found, in that order, is the one that stops them, so a matcher covers every call only when the command is written right.
Another event or hook type is listed as Not run and does nothing.
Infinitary does not read Claude Code's `if` filter: such a hook runs on every call its matcher covers, and its Settings row shows the rule and says so.
Its answers are read as the person's are ("Answers"), except on Claude for a hook left to the client (below) and while hook answers are required ("Required hook answers"); an organization's stop or ask is the answer without the person's hooks running, and after a call the organization's hooks run first and every hook still runs.

`allowManagedHooksOnly: true` keeps only the organization's hooks: the person's and projects' hooks run nowhere, the Hooks switch shows Off with the policy's sources, and every change to the list is refused with `PolicyLocked` (`HomeHooks`).
The person's approved copies stay kept, and run again once the key goes.
On a computer that runs work, that computer's own policy's hooks join those the home sent, and its own `allowManagedHooksOnly` leaves only the organization's (`homeCrewHooks`, `src/core/helper/homeActionGate.ts`).

On Claude, while hook answers are not required, a hook the client's own managed tier already runs in every session is left to the client, so the same command never gates one call twice (`clientRunsOnce`, `src/core/claude/claudeOrganizationHooks.ts`): the managed tier's command hooks with the same event, matcher and command that stop every call they cover, unless that tier sets `disableAllHooks`; a tier hook marked `async`, `asyncRewake` or `once`, or limited by `if`, stops no call or only some, so the organization's hook still runs at the gate ([harness policies](harness-policies.md), "Claude Code's hooks").
Such a hook is run by Claude's client under Claude Code's own rules instead of the ones above: a time limit, or a program that cannot start (exit 126 or 127), lets the call run; its ask is not held for the captain's yes under Full access; it runs beside the person's hooks rather than before them, so its stop does not keep theirs from running; and its stop writes no action-gate line on the task's timeline.
While hook answers are required on the computer that runs the call, no hook is left to the client: every organization hook runs at the gate as well, read at each call, since the client's own rules let a call run on answers Infinitary refuses (`clientRunsOnce`'s `required`).
The Settings list and the organization's policy row say so in one line each.

## The wire

A hook reads Claude Code's hook input on standard input and answers as Claude Code reads an answer, so a script written for Claude Code works unchanged on every model (`src/core/hooks/hookWire.ts`).
Each runtime's calls are named as Claude Code names them: Pi's `bash`, `read`, `write`, `edit`, `grep`, `find` and `ls` become `Bash`, `Read`, `Write`, `Edit` or `MultiEdit`, `Grep`, `Glob` and `LS` with Claude Code's field names, Antigravity's calls by their protocol kind, and the app's own tools `mcp__infinitary__<name>`.
A path is absolute, from the working copy when the call named it relative.
`cwd` and `CLAUDE_PROJECT_DIR` are the task's working copy, and `session_id` is the crewmate's conversation.

## Answers

The organization's hooks whose matcher covers the call run at once, then every turned-on hook of the person's that covers it (`beforeCall`, `afterCall`, `src/core/hooks/hookStep.ts`).

Before a call:

- Exit 2, `deny`, `block` or `continue: false` stops the call, and no yes lifts it.
- `ask` stops the call until the captain's yes on a consent card covers that exact call, once, as any gate stop's yes does.
- `allow` never skips a later step of the gate.
- Any other non-zero exit lets the call go on to the gate, as Claude Code does, and the crewmate reads the hook's words: with the call's result on Claude and Pi, or with the gate's stop, and leading the next prompt on Antigravity.
- A hook that cannot start, whose kept copy is missing, or that runs past its time limit stops the call.

While hook answers are required, an organization's hook is read more strictly before a call, and a call no organization hook covers stops ("Required hook answers").
When hooks disagree, a stop wins over an ask.
After a call, exit 2, `decision: "block"`, `continue: false`, a hook that cannot start or one past its limit fails the result: the crewmate reads the call as failed with the hook's words.
`additionalContext` joins the result's words.

A hook's stop, ask or failed result is a line on the task's timeline, with step `hook`, the hook's source and command, and its answer.

## Required hook answers

The policy key `requireHookAnswers` ([administrator policy](managed-policy.md)) makes the organization's hooks a step every call must pass: `everywhere` requires their answers on every computer, and `windows` on a Windows computer only.
Each computer reads it from its own policy at each call (`requiresHookAnswers`, `src/core/hooks/requiredAnswers.ts`): the home for the crewmates it runs, and a computer that runs work for its own ("On another computer").
While it is unset, or `windows` on a Mac or Linux computer, hooks run as the sections above say.

While answers are required on the computer that runs the call (`beforeCall`, `src/core/hooks/hookStep.ts`):

- A call the gate's first step passes as a read or one of the app's own tools (`claudePass`, `piPass`, `acpPass`; [action gate](action-gate.md), "The order") needs no answer, and its hooks run and are read as "Answers" says.
- Every other call needs an answer, an edit inside the working copy included.
  It runs the organization's `PreToolUse` hooks whose matcher covers it, and only once each answers clean does it go on to the person's hooks and the rest of the gate.
- A call no organization hook covers stops, and no yes lifts it.
  Its words name Required hook answers and the call's tool, as the timeline line does.
  A hook for another system does not count as covering ("A hook for another system", below), and a hook written in a way Infinitary refuses counts and stops the call ("An organization's hooks").
- Each change the app itself makes to a task's working copy is a `WorkingCopy` call that needs the same answer ("Working-copy calls", below).

The matcher to use is `^(?!(?:Read|Grep|Glob|LS|NotebookRead|TodoWrite|TodoRead|ToolSearch)$|mcp__infinitary__)`: it covers every call that needs an answer, `WorkingCopy` included, and leaves out the reads Claude's client and Pi name and the app's own tools, which need none.
`*`, or an empty matcher, covers every call, reads included.
A narrower matcher stops every call it leaves out, such as a web fetch or a `WorkingCopy` call.
A call is asked once, as the crewmate makes it: what the program it runs does inside it, such as a Git push a script makes, is not asked again.

An organization's hook before a call that needs an answer is read more strictly than "Answers" reads a hook (`requiredPreAnswer`, `src/core/hooks/hookWire.ts`):

- Exit 0 with nothing but white space on standard output answers clean.
- Exit 0 with one JSON object answers by its fields, read as Claude Code reads them: `continue: false`, `deny` or `block` stops the call, `ask` holds it for the captain's yes on this exact call, and `allow`, `approve` or no decision answers clean.
- Exit 2 stops the call with the hook's standard error as its words.
- Every other answer stops the call, with words saying why: another exit code, a hook that cannot start, runs past its time limit or is cancelled, standard output past 64 KiB or not UTF-8 text, output that is not one JSON object, `continue` that is not `true` or `false`, `hookSpecificOutput` that is not an object, a `decision` or `permissionDecision` holding anything but the five words above, the two disagreeing, or the object or its `hookSpecificOutput` naming one field more than once, since a JSON reader keeps only its last value.

The person's hooks, and an organization's hook after a call, are read as "Answers" says.
In Settings, the organization's policy row names Required hook answers with Every computer or Windows computers only, and what that means ([administrator policy](managed-policy.md), "In Settings").

## A hook for another system

While answers are required, each organization hook is sorted by the system its command is written for (`commandSystem`, `src/core/hooks/hookCommand.ts`; `requiredRuns`, `src/core/hooks/organizationHooks.ts`).
Each word the line runs is read, as `organizationCommandProblem` reads them: the program it runs, and the script a shell or interpreter it names runs, never an argument or a switch.
A word that starts with a drive letter and a slash or backslash, such as `C:\`, or with `\\`, is written for Windows, and one that starts with a single `/` is written for a Mac or Linux.

- A hook whose words are written only for this computer's system, or for neither, runs.
- A hook whose words are written only for the other system is never run here and does not count as covering a call.
  One written in a way Infinitary refuses still stops every call it covers here ("An organization's hooks"), such as `C:\Tools\python.exe tools/guard.py`, whose script is a relative path.
  A drive path written with forward slashes, which a Mac or Linux reads as relative, is read for this as Windows reads it, so such a hook is left out unless the policy writes it wrong another way, which then stops every call it covers here.
  The Hooks row lists it as Not run: "It is written for another system, so this computer does not run it."
- A hook whose words are written for both stops every call it covers, and fails every result after one, on every computer.
  The Hooks row marks it Stops every call: "It runs programs written for more than one system, so it stops every call it covers."

One policy can therefore hold a hook for each system, such as `/opt/company/guard` and `C:\Program Files\Company\guard.exe` under the same matcher, and each computer runs its own.
While answers are not required, every organization hook runs on every computer, whatever system it was written for, and the person's hooks are never sorted.
There, on a Mac or Linux, a drive path written with forward slashes, such as `C:/Tools/guard.exe`, is a relative path the shell would look for in the project's folder, so the hook is refused as running a file from it.

## Working-copy calls

While answers are required, the app asks the organization's hooks before it changes a task's working copy, its refs or its project's clone itself, as a crewmate's call would be asked (`WorkingCopyHooks`, `src/core/hooks/workingCopyHooks.ts`).
A computer whose policy requires none reads no git and makes no folder for it.

Each change is a `PreToolUse` call with `tool_name` `WorkingCopy` and a `tool_input` of four fields:

- `operation`: which change, named below;
- `task`: the task's id, which is also the call's `session_id`;
- `repository`: the project's address with any user name or password taken out, a review's being its builder's, or null for a task with no project;
- `branch`: the task's branch, a branch a cut-short removal left with no folder included, and for a working copy the home holds no record of, the branch it has checked out where it is, or null when the change does not know it yet.

`cwd` and `CLAUDE_PROJECT_DIR` are the task's working copy, or, where the change has none to name yet, a folder the app keeps for the task.
Only the organization's hooks of the policy of the computer making the change are asked, never the person's; a computer that runs work asks its own policy's, not those the home sent.
A hook for another system is left out as it is for a crewmate's call, and a change no organization hook covers is refused.
The Hooks row names `WorkingCopy` in a matcher as changes to a task's working copy.

| `operation` | The change |
| --- | --- |
| `prepare` | Making a task's working copy at its start, or a reviewer's for the version it reads, and the home's default workspace the first time a task with no project needs it |
| `seed` | Taking the home's default workspace into a computer that runs work, for a task with no project |
| `source-ref` | Handing a source task's kept work to a computer that runs work: fetching it into the working copy there, and at the home, fetching the default branch that computer started from into the clone, or naming the work under a stand-in ref for its bundle |
| `install` | Installing a working copy's dependencies |
| `artifact` | Writing a workflow artifact into a working copy |
| `revision` | Reading a builder's version for its review, which may fetch the review's base into the clone, and fetching the default branch into the clone to read whether a task's new version is the change a review passed; a reading that names no task uses the default branch as last fetched |
| `adopt-branch` | Moving a task's mark to the branch it was rebuilt on |
| `route` | Recording where a live task's branch is pushed, and setting its working copy's addresses to match, when its project turns out to contribute through a fork, or its route or address changes |
| `keep` | Saving what a working copy holds that never merged, on a computer that runs work, once its conversation closes |
| `move-in`, `move-out` | Bringing a task's work into a computer when it moves there, and deleting the copy it left |
| `bring-home` | Bringing a task's branch or kept work from a computer that runs work into the project's clone at the home, at a turn's end, a move, a close or a clean-up |
| `land` | Merging a task into the project in the home's own clone, for a task on any computer |
| `retire` | Deleting a working copy or a left-over task branch, at a close or a clean-up, and the home's copy of the branch of a task that ran on another computer |

A computer that runs work asks before each order that changes something (`WORKING_COPY_ORDERS`, `src/core/helper/workingCopyOrders.ts`), and the home asks before its own (`WorkspaceService.askBeforeChange`).
An order sent again is answered as it was, without asking again, except a `keep` and a `prepare` whose first try may have changed something, which run again and ask again, and a `keep` or `retire` its hooks refused, which asks again.
A refused change does not happen, and what asked for it fails with the words "The organization's hooks refused the `<operation>` of this task's working copy." and the hook's own.
A hook's `ask` refuses it too, since no person can answer a hook's question about the app's own change.
A refused start fails with those words, a refused merge merges nothing, a refused `bring-home` leaves the home's copy of the branch where it was, a refused `route` leaves the task's push addresses, and its project's route and address with them, as they were, and a refused `keep` or `retire` at a close keeps the working copy, on whichever computer it is, and its branch, and notes why with the hook's words, while the task still closes.
The person's own discard of such a copy is refused with those words and removes nothing.
A computer that runs work answers a `keep` or `retire` its hooks refused as a refusal with their words (`required-hook-answers.md`), so the home keeps the copy and notes it as it does for its own hooks, rather than waiting for the link; a link that drops still waits for the next contact.
A copy a contact finds refused is noted the same way, once, even when the feed already said its work could not be saved, and is not listed among the copies whose work could not be saved; a left-over working copy whose clean-up is refused stays, and the feed says so once with the hook's words.
A `bring-home` refused at a turn's end, or for a copy a task left on a computer it moved off, notes once that the work was not brought to this computer, with the hook's words, until a later one goes through.

The orders that only read (status, checking a source's files, bundling and reading a task's work) ask nothing.
Neither does a change that undoes one the hooks allowed, such as clearing up after a start that failed or undoing a move, nor the warm working-copy pool's own upkeep.

## Where it runs

Hooks run on the computer that runs the crewmate, under its task's process root, with the system shell (`runHook`, `src/core/hooks/hookRunner.ts`).

- Claude: the crewmate's `PreToolUse` hook runs them before the gate, and an in-app `PostToolUse` hook runs the after-call ones, whose failure the model reads after the call (`claudeActionGate`).
  The client waits for both callbacks as long as a timer can, since a callback it gives up on lets its call run (`GATE_HOOK_TIMEOUT_SECONDS`).
- Pi: `beforeToolCall` and `afterToolCall` (`gatePiCalls`); a failed result is an error carrying the hook's words.
- Antigravity: the permission ask the program sends before every call runs them first, and a stopped call's words lead the next prompt (`CrewGate`).
  The program's own after-call hook can only replace a call's result, is not given the result, and leaves the result as it was when it fails to run or times out, so it cannot fail a result as a hook that cannot start must here.
  The app runs the after-call hooks itself when the program reports a call done; one that fails the result ends the turn, and its words lead the next prompt.

### On another computer

The approved copies travel in the personal set under `.infinitary-hooks/<sha256>/<name>` ([personal resources](personal-resources.md), "One set, kept on each computer"), sent while Hooks is on, whether or not the personal instructions and skills are.
Each prompt carries the task's turned-on hooks as they stand (`hooks`, `personal-hooks` contract change), and the computer runs them from the set it keeps.
A copy the computer does not keep yet stops the call it covers, with words saying so.
A computer without the change is sent no message while the task has a hook turned on, so the task waits there until it updates (`hooksRefusal`); one without the `organization-hooks` change waits the same way while the task has an organization's hook.
An administrator's policy that keeps personal resources off a computer keeps the copies off too, so a covered call stops there.
Whether hook answers are required is read from the policy of the computer that runs the call (`homeCrewHooks`, `src/core/helper/homeActionGate.ts`), so the home's `requireHookAnswers` does not reach a call another computer runs, which that computer's own policy decides; the organization's hooks the home sent count there as covering a call, beside that computer's own.

## Cost

A hook runs outside the heavy-run line, so a slow one, such as a whole-project type check after every edit, slows every call it covers.
