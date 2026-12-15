# A fork's builds

A public fork of `infinitary-labs/infinitary-apps` keeps its own patches on a `forge-patches` branch and builds its own Ubuntu package and Windows installer from it in its own GitHub Actions.
Nothing here pushes to upstream or publishes anywhere but the fork's own runs and releases.

## The branches

`main` mirrors upstream's `main` and takes no commit of its own; `gh repo sync <fork> --branch main` moves it.
`forge-patches` starts at upstream's newest stable tag and carries the fork's patches on top of it.
It is the fork's default branch: GitHub runs a workflow on request only from the default branch, and the release a push makes tags a commit whose workflows the default branch then already holds, which the workflow's own token may do.
Each patch is a pull request into `forge-patches`, merged with a merge commit, and a pushed `forge-patches` is never rebased.
A patch stays small and on its own, so one upstream would want can be offered back under the contributor agreement (`CLA.md`).

## The builds

`fork-builds.yml` runs on every pull request into `forge-patches`, on every push to `forge-patches`, and on request.
They are built as upstream builds a package to try: they report `package.json`'s version and carry the development release notes placeholder.
Upstream's release notes catalog refuses a version upstream has published from any commit but the one it published it from, so a fork commit cannot carry the stable's own version.
It builds them by calling upstream's own `linux-packages.yml` and `windows.yml` (`docs/linux-packages.md`, `docs/windows.md`), so the fork follows upstream's recipe with every stable it takes:

- `linux-packages.yml` builds the x64 and arm64 packages on GitHub's hosted Ubuntu and installs and runs each on a clean copy of its system, Ubuntu 24.04 among them.
- `windows.yml` builds the x64 installer on GitHub's hosted Windows, with no fresh Windows 11 check, which needs upstream's own machine.

Both build with `--publish never`, and neither package is signed, so Windows warns on the installer's first run.
A pull request's and a request's packages stay on the run as its `linux-packages` and `windows-installer` artifacts.
A push to `forge-patches` also publishes a release of the fork, `forge-<stable>-<run number>` after the newest upstream stable the commit holds (`scripts/fork-stable.sh held <revision>`), holding the x64 Ubuntu package and the x64 Windows installer under that name, and their `SHA256SUMS` (`scripts/fork-release.sh`).
A run whose commit holds no stable tag the fork has fails before it builds.
The release is drafted, filled and only then published, so a run stopped part-way leaves a draft, and re-running it completes that same release; re-running a run whose release is published changes nothing.

To install the newest on Ubuntu 24.04:

```sh
rm -rf /tmp/infinitary
gh release download --repo <fork> --pattern '*-linux-amd64.deb' --dir /tmp/infinitary
sudo apt install --reinstall /tmp/infinitary/infinitary-*-linux-amd64.deb
```

Successive fork packages usually report the same version, so a plain `apt install` keeps an earlier fork build installed; `--reinstall` replaces it.

Both builds carry `packaging/fork-release-source.json` as their release source (the `release_source` input), so the installed app looks for updates in the fork's own releases alone and never in upstream's download storage or Homebrew tap.
It reads its builds file as `infinitary-builds.json` on a release tagged `feeds`, which the fork does not publish, so a fork build offers no update.
Its `repository` is the fork, so Send Feedback files on the fork's own issues.
It sets `activeMarks` to false, so an installed fork build sends no active mark with its update check and Settings → General → Sharing names no one it goes to (`docs/sharing.md`, "The update check's active mark").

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
