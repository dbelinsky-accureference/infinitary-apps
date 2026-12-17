# A project's merge method

A project now keeps the merge it prefers, a squash (the default) or a merge commit (`docs/forge.md`, "A project's merge method").
The captain chooses it in Settings or through the first mate, and a merge card's click, a batch and a merge past the branch rules follow it.

- **The first mate may set it** (home: the `project-settings` action's line, `src/shared/actions.ts`).
  The list of what that action changes gains, after `decisionCards`: "mergeMethod (the merge the project prefers for its pull requests and batches: squash, the default, or merge for a merge commit; under merge, where the project allows no merge commit, a pull request merges another allowed way and its answer says so, and a batch keeps each change's commit another allowed way or waits; a merge past GitHub's branch rules sends exactly the method or is refused)".
  It costs about 75 tokens where the action's line is served.
- **A crewmate's merge past the rules names the project's method** (home: `check_change`'s `skipRules` parameter, `SKIP_RULES_DESCRIPTION`).
  Its `method` takes `squash` or `merge` where it took `squash` alone.
- **The refusal names the method that passes** (home: the refusal that answers `skipRules`, `MergeReviews.prepareSkipReview`).
  A method other than the project's is refused with "Merge review refused: this project's merges use squash, so a merge that skips the branch rules sends squash. Name method squash.", or the same naming a merge commit and `merge`.
  A holding rule set that does not allow the project's method is refused with "the rule set ... allows no squash merge, the method this project's merges use." or "... allows no merge commit, ...".
  A repository whose own merge buttons disable it is refused with "the repository's settings on GitHub allow no squash merge, the method this project's merges use." or "... allow no merge commit, ...".
- **A held approval names the method its skip card sends** (home: `keptNote`, the words beside a kept approval GitHub's rules hold, `src/core/orchestrator/mergeAuthorization.ts`).
  Where the sign-in may skip the rules, they say "with squash allowed" or "with a merge commit allowed", and steer to "prepare check_change skipRules at <head> with method squash" (or `merge`).
- **A merge that went another way says so** (home: the merge's answer, `preferredMethodWords`).
  A merge-commit project whose settings allow no merge commit merges another allowed way, and the answer adds "It merged as a squash: the project allows no merge commit." or "It merged as a rebase merge: ...".

The Firstmate's prompt is unchanged; its fixed context grows by the action line's clause only where that line is served.
A crewmate's fixed context grows by about 15 tokens in the `skipRules` description.

Removed or altered served sentences, before and after:

- `check_change` · `skipRules` description.
  Before: "With pull, prepare a GitHub merge past branch rules your sign-in may skip, failed checks included: headSha is the version read; method squash."
  After: "With pull, prepare a GitHub merge past branch rules your sign-in may skip, failed checks included: headSha is the version read; method is the project's merge method, squash unless the project merges with merge commits (a refusal names it)."
- The `project-settings` action's line: its first sentence, "Change costLimit (...), ..., origin (the folder’s current git address, never a git configuration write).", gains the `mergeMethod` clause above after `decisionCards (...)`; nothing else in it changes.
- The refusal "Merge review refused: a merge that skips the branch rules uses squash only." becomes the method-naming refusal above.
- `keptNote`, for the protected and review stops a skip may pass.
  Before: "... may skip every rule set that holds it, with squash allowed: <rules>. Steer the crewmate to prepare check_change skipRules at <head> and put up its merge card, ..."
  After: "... may skip every rule set that holds it, with squash allowed: <rules>. Steer the crewmate to prepare check_change skipRules at <head> with method squash and put up its merge card, ..." (or "with a merge commit allowed" and "with method merge").
- The refusal "the rule set ... allows no squash merge, the one method the app sends." becomes "the rule set ... allows no squash merge, the method this project's merges use." (or "no merge commit").
