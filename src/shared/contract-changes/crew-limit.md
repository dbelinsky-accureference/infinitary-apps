Views may send `inf:settings:crew-limit:get`, which answers the app's limit on running crewmates on each computer, `{ builders, reviews }` with each a whole number from 1 to 99 or null for no limit, and `inf:settings:crew-limit:set`, which saves one and answers it.
A window controlling a home without the change gets an error for either request, so its Settings row stays disabled.
A project (`RepoView`) may carry `crewLimit`, the most of its crewmates that are not reviews running at once on every computer together; a home without the change sends none, which reads as no limit.
`inf:repos:configure` takes an optional `crewLimit`: a whole number from 1 to 99, or null for no limit.
A home without the change reads the patch strictly, so it refuses a view's `crewLimit` with its reason and changes nothing.
A view without the change ignores `crewLimit`.
