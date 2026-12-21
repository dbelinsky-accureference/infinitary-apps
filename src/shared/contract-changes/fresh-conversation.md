# A crewmate hands off to a fresh conversation

A computer that runs work asks its home `inf:work:fresh-conversation` when a crewmate there calls `fresh_conversation`, carrying the handoff `note`, and the home answers in words.
The home keeps the note on the task's lane and opens the task's next conversation with it once the turn that asked ends.
A home from before never names `fresh_conversation` among a conversation's tools, so a computer serves it only to a home that answers it.
A computer from before serves only the tools it declares, so its crewmates go without the tool until it updates.
