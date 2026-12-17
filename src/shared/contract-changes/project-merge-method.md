A repository's view and its policy patch (`inf:repos:configure`) gain an optional `mergeMethod`: `squash` or `merge`, the merge the project prefers for its pull requests and batches.
An older home sends no `mergeMethod`, and a reader reads its absence as `squash`, so every project merges as before.
A window shows the Merge method row only from a home that sends the value, so it never sends the patch to a home that would refuse it.
An open batch gains an optional `mergeCommitRefused`: the version whose merge commit the host refused, so the next pass sends that version another way.
A side without it reads nothing new, and a view shows the batch as before.
