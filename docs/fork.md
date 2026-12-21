# A fork's builds

A public fork of `infinitary-labs/infinitary-apps` keeps its own patches on a `forge-patches` branch and builds its own Ubuntu package and Windows installer from it in its own GitHub Actions.
Nothing here pushes to upstream or publishes anywhere but the fork's own runs, releases and `fork-feed` branch.

## The branches

`main` mirrors upstream's `main` and takes no commit of its own; `gh repo sync <fork> --branch main` moves it.
`forge-patches` starts at upstream's newest stable tag and carries the fork's patches on top of it.
It is the fork's default branch: GitHub runs a workflow on request only from the default branch, and the release a push makes tags a commit whose workflows the default branch then already holds, which the workflow's own token may do.
Each patch is a pull request into `forge-patches`, merged with a merge commit, and a pushed `forge-patches` is never rebased.
A patch stays small and on its own, so one upstream would want can be offered back under the contributor agreement (`CLA.md`).

## The builds

`fork-builds.yml` runs on every pull request into `forge-patches`, on every push to `forge-patches`, and on request.
They are built as upstream builds a package to try, reporting the fork's own version, which both workflows take as their `package_version` input, and carrying the development release notes placeholder, since upstream's release workflow alone makes a release's notes (`docs/release-notes.md`).
The version is an alpha of the patch after the newest upstream stable the commit holds, numbered by the run: `0.8.19-alpha.27` is run 27 on upstream's `v0.8.18` (`scripts/fork-stable.sh version <revision> <run number>`).
Since `forge-patches` never moves back to an older stable, each push to it builds a newer version than every push before it; a pull request's build follows the stable of the merge commit GitHub tests, the pull request merged into `forge-patches`, and is never published.
A stable's `X.Y.Z` would read as one of upstream's releases, and the alpha shape is the only other one the app's update check reads, so a fork build's update channel is Alpha unless one was chosen under Settings → General → Update channel, a choice every later version keeps, and a fork build turns on what an alpha build turns on, such as the Observe pane (`docs/dev-observe.md`) and the freeze recorder (`docs/freeze-recorder.md`).
It builds them by calling upstream's own `linux-packages.yml` and `windows.yml` (`docs/linux-packages.md`, `docs/windows.md`), so the fork follows upstream's recipe with every stable it takes:

- `linux-packages.yml` builds the x64 and arm64 packages on GitHub's hosted Ubuntu and installs and runs each on a clean copy of its system, Ubuntu 24.04 among them.
- `windows.yml` builds the x64 installer on GitHub's hosted Windows, with no fresh Windows 11 check, which needs upstream's own machine.

Both build with `--publish never`, and neither package is signed, so Windows warns on the installer's first run.
A pull request's and a request's packages stay on the run as its `linux-packages` and `windows-installer` artifacts.
A push to `forge-patches` also publishes a release of the fork tagged `releases/v<version>`, holding the run's x64 Ubuntu package and x64 Windows installer and their `SHA256SUMS` (`scripts/fork-release.sh`).
It takes only the packages named for the run's version, and each build checks that its package reports that version (`scripts/check-linux-package.sh`, and `windows.yml`'s check of the packed app).
A run whose commit holds no stable tag the fork has fails before it builds.
The release is drafted, filled and only then published, so a run stopped part-way leaves a draft, and re-running it completes that same release; re-running a run whose release is published changes nothing.

To install the build the fork's feed offers on Ubuntu 24.04, with `curl` and `jq` installed:

```sh
feed=$(curl -fsSL https://raw.githubusercontent.com/<fork>/fork-feed/feeds/infinitary-builds.json) &&
  deb=$(jq -er '.channels.alpha.systems.linux.x64.deb | "\(.sha256) \(.url)"' <<< "$feed") &&
  rm -rf /tmp/infinitary && mkdir /tmp/infinitary &&
  curl -fL --output /tmp/infinitary/infinitary.deb "${deb#* }" &&
  echo "${deb%% *}  /tmp/infinitary/infinitary.deb" | sha256sum -c &&
  sudo apt install /tmp/infinitary/infinitary.deb
```

Each step runs only once the one before it has succeeded, so a failed download of the feed or the package, or a package whose sum does not match, installs nothing.

A fork build that reports `0.1.30`, from the fork's releases tagged `forge-0.8.18-<run>`, is never offered a fork build: from `forge-0.8.18-18` on it reads a feed on the fork's releases that the fork never publishes, and `forge-0.8.18-9` reads upstream's updates instead, on both channels, so it offers upstream's own builds, whose install would remove the fork's changes.
Install the newest fork build over it by hand, as above.
A copy whose Update channel was set to Stable stays on Stable after that, and is offered nothing until Settings → General → Update channel is set to Alpha, since the fork's feed never names the stable channel.

Both builds carry `packaging/fork-release-source.json` as their release source (the `release_source` input), so the installed app reads its update feed from the fork's `fork-feed` branch and its packages from the fork's releases, and never from upstream's download storage or Homebrew tap: the source's null `tap` turns off the tap upstream's builds fall back to.
It reads its builds file as `feeds/infinitary-builds.json` on the fork's `fork-feed` branch, at the raw address the source's `feedBase` names, and the downloads that file names below `releases/v<version>/` on the fork's releases, where the release's tag puts them.
After each release, the run's `feed` job points that file's alpha channel at the newest published release, with its x64 Ubuntu package and x64 Windows installer and their sums (`scripts/fork-feed.sh`), so an installed x64 `.deb` or Windows fork build offers and installs the fork's next build.
Any other fork package, such as an arm64 `.deb` from a run's artifacts, is told the newer version exists but offered nothing to install.
The job names the newest release published by then, whichever run it belongs to, and runs one at a time, so runs that finish out of order still leave the feed on the newest.
It commits the file to `fork-feed`, which holds nothing else, and pushes it with the workflow's token, starting the branch on its first run.
Once the first push has made the branch, a push replaces its feed in one step, so a run that fails or is cancelled at any point leaves the last feed or the new one, and the next run names the newest.
A push that loses to another writer reads the releases and the branch again and retries, a few times.
The raw address may answer with its copy from up to five minutes before, so an installed copy can find a new feed that much later.
Once the push lands, the job marks the release it names as the fork's Latest on the releases page, which a release never takes when it is published.
Its `repository` is the fork, so Send Feedback files on the fork's own issues.
It sets `activeMarks` to false, so an installed fork build sends no active mark with its update check and Settings → General → Sharing names no one it goes to (`docs/sharing.md`, "The update check's active mark").

## A runbook's roles

The fork lets a runbook replace the first mate's and the crew's built-in rules with roles of its own (`docs/runbooks.md`, "Roles").
Upstream keeps the first mate's prompt one byte-stable text on every request (`docs/orchestrator-contract.md`, "Notes"); the fork's one exception is a first mate role, under which the prompt is the persona line, the rails and the tool-name rule, and it changes only at an idle boundary, where the seat opens again on the record it resumes.
Without a role the prompt, the crew's prompt and the served text are upstream's, byte for byte.

## Taking a new upstream stable

From a clone whose `origin` is the fork and `upstream` is `infinitary-labs/infinitary-apps` (`FORK_REMOTE` and `UPSTREAM_REMOTE` name other remotes):

```sh
scripts/fork-stable.sh take          # the newest stable
scripts/fork-stable.sh take v0.8.19  # a named one
```

It merges the stable into `forge-patches` on a branch of its own, `fork/take-<tag>`, with a merge commit, sends the branch and the tag to the fork, and opens the branch's pull request into `forge-patches` on the fork.
A stable `forge-patches` already holds changes nothing but sending the fork that tag, an alpha tag is refused, and so is an `origin` that is upstream itself or that pushes anywhere but the repository it is read from.
When the merge stops on conflicts, resolve them, commit, and run it again.
Run again, from this clone or another, it resumes the fork's `fork/take-<tag>` branch, catching up a local branch that is behind it and refusing one that has diverged from it, and opens a pull request only when the fork has none open from that branch.
Upstream's checks and the fork's builds then run on that pull request, and merging it with a merge commit publishes the fork's release from the push to `forge-patches`.
`scripts/fork-stable.test.sh` and `scripts/fork-release.test.sh` check both scripts against repositories and a stand-in for `gh` they make, and `fork-builds.yml` runs them before it names a release.
`tests/fork-feed.test.ts` runs the `feed` job's step through bash against a stand-in for `gh` and a local copy of the fork, checks the feed it writes with the app's own reader, as an installed fork build reads it, cancels the step as the runner does at each point of its work, and runs the install block above.
