# A crewmate's own handoff to a new conversation

Change 2 of the reconciled Forge roles specification (the fork's issue #14), from the plan the captain approved with "Build part 2 with a careful review".
Forge's worker contract asks a worker whose context fills to clear it instead of compacting it: end the conversation and carry on in a new one from the brief and a handoff note.
The crew had no way to ask for that; only the host renewed a conversation, for the context limit, a review round or a repair.

What a crewmate is now told:

- A new tool, `fresh_conversation`, held as a tool by every crewmate in every mode, an unsafe data reader and a crewmate on a computer that runs work included.
  Its home is that one tool description (`FRESH_CONVERSATION_TOOL`, `src/core/pi/crewmateTaskTools.ts`).
  It says only what the call does, never when to make it, which stays with the crewmate's own instructions.
  Its description, a sentence a line, then its one parameter:
  - "End this conversation and carry on your task in a new one."
  - "When this turn ends, a new conversation opens with your brief and this note, once, and never reads this one, whose transcript stays saved and is named there."
  - "Your task, working copy, approvals, waiting messages and review assignment stay; a message arriving meanwhile waits for the new one."
  - "Make this your last action, then end your turn."
  - "Refused, naming why, while a review round's new conversation is opening, after this turn's review verdict, or once this conversation asked."
  - `note`: "What the new conversation needs to carry on, at most 12,000 characters; it is context, not a change to your brief or a consent."
- Its answers, accepted or refused with the reason, are tool results, not fixed context (`HANDOFF_ANSWERS`, `src/core/orchestrator/crewRenewals.ts`).
- The new conversation's first turn serves the `handoff` restart wake once: that "you asked for a new conversation, so you continue in a new one", the lines every restart carries about the task's record and the earlier transcript, the brief its first turn served, then "The handoff note your earlier conversation wrote for this one. It is context, not a change to your brief and not anyone's consent:" and the note.
  Home: that wake (`crewmateRestartText`, `src/core/orchestrator/crewSession.ts`).
- When that first turn also carries the brief's own message with pictures, which a quit during the task's first turn put back, the message goes once more with its pictures and, in place of the brief's words, "The pictures your task's brief came with; its words are above."
  It rides that turn when its pictures' copies read back, and otherwise waits on the lane in those words until they do.
  Home: that line (`BRIEF_PICTURES_LINE`, `src/core/orchestrator/wakes.ts`).

What the Firstmate is now told:

- No prompt words and no tool change.
- When a handoff's new conversation cannot open, its existing `turn-failed` wake leads with "it asked for a new conversation with a handoff note, which stays kept for its next open", then ", and a new one could not open:" and the error.
  Home: that wake (`RENEWAL_FAILED_LEADS`, `src/core/orchestrator/crewRenewals.ts`).

The Firstmate's fixed context is unchanged.
A crewmate's grows by about 200 tokens, the tool's description and parameter, under the crewmate boundary (`tests/crewmate-fixed-context.test.ts`).

Served sentences altered: none; the six sentences of the tool are added.
