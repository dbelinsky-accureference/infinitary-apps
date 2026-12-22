# A runbook's roles replace the built-in rules

A runbook may now declare a first mate role, a crew role or both, and while the person chooses it as the role provider in Settings → Runbooks, its roles replace the built-in rules of their side (`docs/runbooks.md`, "Roles").
The ask was to run the first mate and the crew under another method's main session and subagent definitions while keeping what they need to make cards and use the app's features.

What the first mate is now told:

- Without a role, nothing: the prompt, the guide index and every guide read are the built-in ones, byte for byte.
- Under a first mate role, its prompt is its persona line, the rails (`FIRSTMATE_RAILS`, `src/core/prompts/roleRails.ts`) and its backend's tool-name rule, in place of the core, the fleet text, the card authoring text, the reply rule and the hand-over text.
  The rails say how the app works: output and its routes, marks and wakes, the record, computers and folders, consent the host holds, check readings, care and delivery facts, routing, the guides it still reads, the reply rule's mechanics, and the card and hand-over contracts' mechanical parts, tagged `firstmate-rails` in `src/core/prompts/cardContract.ts` so no rule is a second copy.
  They name every attribute the card frame acts on in a body, including a full-screen part (`data-inf-expand`), a task link (`data-inf-task`) and Check all (`data-inf-check-all`), which the built-in prompts leave unnamed.
  The role then goes through the appended door, before the guide index, which leaves out the rules built-ins' guides.
- The `firstmate.guide` read answers each own guide by its class (`FIRSTMATE_GUIDE_CLASS`): under a role, `follow-ups` answers only its takeover and continuation steps, `delivery` leaves out how to act on a captain's decision or an unstarted dependency, and `tradeoffs` and `figures` answer only the markup the card frame draws.
  It answers by the role selection the running turn was served, the provider's own guide included, so a switch turned during a turn changes no read until the next one.
- A role that cannot be read, or one the policy holds, leaves the built-in rules serving, and one line of the appended text says so.

Homes: the rails are the prompt under a role; the guide classes are the `firstmate.guide` read's; the notice is the appended text's.
Under a role the first mate's fixed context is about 2,300 tokens smaller before the role, which may take up to 8,192 bytes (`RUNBOOK_ROLE_MAX_BYTES`, held by `tests/firstmate-fixed-context.test.ts`).
