# A runbook's role in place of the built-in role text

The fork's issue #14, section 1: the person keeps their own way of working in a personal runbook, and wants the first mate and the crew to follow it without the built-in one arguing with it.

While a runbook with `roles.firstmate` is on, the first mate's prompt is the app's mechanics (`FIRSTMATE_ROLE_MECHANICS`, `../roleMechanics.ts`), then the role, then the guide index of the runbooks that still serve.
The mechanics keep the facts a role cannot know: how cards, wakes, tasks, reviews, consent and the merge work.
How to judge, plan, write and choose is the role's.
The plans, follow-ups, tradeoffs, figures and delivery guides answer with text that says the same of the app and leaves the judgment out (`ROLE_GUIDES`, `../roleGuides.ts`); the other guides are unchanged.
The Common workflows, Rigor levels, Delivery judgment, Commit and PR naming, Testing rules and Outside work items runbooks do not serve that side.

A crew role does the same for a crewmate's prompt (`crewRoleMechanics`).
The sentences the app itself writes in its briefs, wakes and tool descriptions say what the role leaves true (`ROLE_WORDS`, `../roleWords.ts`), and a plan card's careful review ticks arrive unticked with the reason beside them.

Without a role every served text is what it was, so the fixed context does not grow.
With one it shrinks before the role's own words: the built-in text a role removes is larger than the mechanics that stand in for it, and a role at its byte limit stays under both hard lines (`tests/firstmate-fixed-context.test.ts`, `tests/crewmate-fixed-context.test.ts`).
Each rule has one home: the mechanics for what every turn needs, a role guide for what one moment needs, and the tool that enforces it for the rest.
