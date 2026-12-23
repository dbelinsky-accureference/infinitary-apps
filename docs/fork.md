# A fork's builds

This fork of `infinitary-labs/infinitary-apps` keeps a few patches of its own on the `fork-stable` branch and builds an Ubuntu package and a Windows installer from it in its own GitHub Actions.
Nothing here pushes to upstream or publishes anywhere but the fork's own runs, releases and `fork-feed` branch.

## The branches

`fork-stable` starts at an upstream stable tag and carries the fork's patches on top of it.
It is the fork's default branch.
Each patch is a pull request into `fork-stable`, merged with a merge commit, and a pushed `fork-stable` is never rebased.
A patch stays small and on its own, so one upstream would want can be offered back under the contributor agreement (`CLA.md`).
`forge-patches` holds the fork's 0.8.19 alphas and takes no more changes.

## The builds

`fork-builds.yml` runs on a pull request into `fork-stable`, on a push to it, and on request, except when only docs, release notes or Markdown at the root changed.
It calls upstream's own `linux-packages.yml` and `windows.yml` (`docs/linux-packages.md`, `docs/windows.md`) with `build_only`, so they build the x64 Linux packages and the Windows installer and nothing else: no ARM64 package, no other distribution's check and no Windows-only tests.

| Started by | Builds | Installs on Ubuntu 26.04 and Windows Server 2025 | Publishes |
| --- | --- | --- | --- |
| Pull request | yes | no | no |
| Request | yes | yes | no |
| Push to `fork-stable` | yes | yes | yes, once both installs pass |

The Ubuntu install also opens the app and runs a crew turn (`scripts/check-linux-package.sh`); the Windows install only asks the installed app its version.
No typecheck or test suite runs there, so run `pnpm check:changed` and the affected tests before every push.

The version is an alpha of the patch after the newest upstream stable the commit holds, numbered by the run: `0.8.21-alpha.70` is run 70 on upstream's `v0.8.20` (`scripts/fork-stable.sh version <revision> <run number>`).
So each push builds a newer version than the last, and a fork build's update channel is Alpha unless one was chosen under Settings → General → Update channel.
Neither package is signed, so Windows warns on the installer's first run.

A push publishes a release tagged `releases/v<version>` with the Ubuntu package, the Windows installer and zip, their `SHA256SUMS` and a `.sha256` beside each (`scripts/fork-release.sh`).
It is drafted, filled and only then published, so re-running a stopped run completes the same release, and re-running a finished one changes nothing.

## The update feed

Both packages carry `packaging/fork-release-source.json` as their release source (the `release_source` input), so an installed copy reads its updates from the fork alone, never from upstream's download storage or Homebrew tap.
After each release the `feed` job names the newest published one in `feeds/infinitary-builds.json` on the `fork-feed` branch (`scripts/fork-feed.sh`), and an installed Ubuntu or Windows copy offers it.
GitHub may serve the previous feed for about five minutes.
A paired Windows PC whose work keeps its own copy catches up with its home from the release's zip (`docs/devices.md`, "Updating a Windows PC").

Updates with no password (`docs/linux-packages.md`) do not work in a fork build: GitHub redirects a release's downloads, and that updater follows no redirect.
Do not tick "From now on, install updates with no password" beside Install: every install then fails until Turn off is pressed in the same row.
Install with the password, or with the block below.
For an account whose `sudo` asks for no password, the app takes the no-password route by itself, so use the block there.

Settings → General → Sharing names Infinitary Labs for the update check's active mark, but a fork build sends the mark with its feed read, which goes to GitHub.

## Installing a build

Before the first build on a newer upstream stable, let running work finish, quit Infinitary and copy its record, since an older version may refuse a record a newer one has opened.
The record is `firstmate.db*`, `saved-data-format.json` and the `knowledge` folder in `~/.config/infinitary` on Linux and `%APPDATA%\infinitary` on Windows:

```sh
mkdir -m 700 ~/infinitary-backup &&
  (cd ~/.config/infinitary && cp -a firstmate.db* saved-data-format.json knowledge ~/infinitary-backup/)
```

To install the build the fork's feed offers on Ubuntu, with `curl` and `jq` installed:

```sh
feed=$(curl -fsSL https://raw.githubusercontent.com/<fork>/fork-feed/feeds/infinitary-builds.json) &&
  deb=$(jq -er '.channels.alpha.systems.linux.x64.deb | "\(.sha256) \(.url)"' <<< "$feed") &&
  rm -rf /tmp/infinitary && mkdir /tmp/infinitary &&
  curl -fL --output /tmp/infinitary/infinitary.deb "${deb#* }" &&
  echo "${deb%% *}  /tmp/infinitary/infinitary.deb" | sha256sum -c &&
  sudo apt install /tmp/infinitary/infinitary.deb
```

On Windows, run the installer from the fork's latest release.
Install on the home computer first, then on the computers that join it.

### Coming from a 0.8.19 alpha

A 0.8.19 alpha offers this version as an ordinary update, but this version does not open a record in which a project has a saved merge method: it says a different version made the record, and leaves every file as it was.
So before installing on either computer, quit Infinitary, make the backup above and run the check, here in PowerShell on Windows with SQLite's command line (`winget install SQLite.SQLite`):

```powershell
sqlite3 -readonly "$env:APPDATA\infinitary\firstmate.db" "SELECT count(*) FROM repos WHERE merge_method IS NOT NULL"
```

On Linux the file is `~/.config/infinitary/firstmate.db`.
Install when it prints `0`, or `no such column`.
For any other number, clear the value first (`docs/saved-data-compatibility.md`, "The column the fork's 0.8.19 alphas added").

## Going back

Everything done in the app since the backup is then missing from its record; commits and pull requests are not affected.

1. Quit Infinitary and move `firstmate.db*`, `saved-data-format.json` and `knowledge` out of its folder.
2. Copy the backup's files in.
3. Install the older package from the fork's releases, on Ubuntu with `sudo apt install --allow-downgrades ./<package>.deb`.

## Taking a new upstream stable

From a clone whose `origin` is the fork and `upstream` is `infinitary-labs/infinitary-apps` (`FORK_REMOTE` and `UPSTREAM_REMOTE` name other remotes):

```sh
scripts/fork-stable.sh take          # the newest stable
scripts/fork-stable.sh take v0.8.21  # a named one
```

It merges the stable into `fork-stable` on a branch of its own, `fork/take-<tag>`, sends the branch and the tag to the fork, and opens the pull request.
When the merge stops on conflicts, resolve them, commit, and run it again: it resumes the same branch and pull request.
It refuses an alpha tag, a stable older than the one held, and an `origin` that is upstream itself.
Merging that pull request with a merge commit publishes the fork's next release.

`scripts/fork-stable.test.sh` and `scripts/fork-release.test.sh` check both scripts against repositories and a stand-in for `gh` they make, and `fork-builds.yml` runs them before it builds.
`tests/fork-feed.test.ts` runs the `feed` job's step and the Ubuntu install block above.
