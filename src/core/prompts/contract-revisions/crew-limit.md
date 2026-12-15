# A limit on running crewmates

From the captain's ask that the app hold a new crewmate's start while too many crewmates already run, on each computer and in each project, with reviews counted apart.
Settings → Intelligence gains Crewmates running at once: the most crewmates that are not reviews, and apart from them the most reviews, each computer runs at once, null for no limit.
The crew-limit action line owns changing it when asked; its current value is `{ builders, reviews }`.
`app_change project-settings` gains `crewLimit`: the most of a project's crewmates that are not reviews running at once on every computer together, or null for no limit; the project's settings value reads it as `crewLimit`, null when it has none.
A start past either limit waits in line with words that name the full pool and starts by itself once one of that pool finishes; the host holds it, so no rule asks the first mate to count.
The action enum grows by one name; the crew-limit line's words are read through app_state, and the project-settings line grows by about 30 tokens by the app's count.
