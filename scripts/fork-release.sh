#!/bin/bash
# fork-release.sh - publishes a fork build as a release of the fork
# (docs/fork.md).
#
# usage: fork-release.sh <repository> <version> <stable tag> <commit> <linux packages folder> <windows installer folder>
#
# WINDOWS_SUMS holds the Windows build's own SHA256SUMS lines; the Linux
# packages arrive checked by .github/actions/linux-packages.
set -euo pipefail

fail() {
  echo "fork-release: $*" >&2
  exit 1
}

[[ $# -eq 6 ]] || fail "usage: fork-release.sh <repository> <version> <stable tag> <commit> <linux packages folder> <windows installer folder>"
repo=$1 version=$2 stable=$3 commit=$4 linux=$5 windows=$6
[[ -n "${WINDOWS_SUMS:-}" ]] || fail "WINDOWS_SUMS is empty."
(cd "$windows" && sha256sum --check --quiet <<< "$WINDOWS_SUMS") ||
  fail "the Windows installer or zip does not match its build's SHA256SUMS."

# Only the packages named for the release's version, which each build checks
# its package reports (scripts/check-linux-package.sh, windows.yml): an
# installed copy offered a version that reports another would be offered it
# again after installing it.
deb="$linux/infinitary-$version-linux-amd64.deb"
installer="$windows/Infinitary-$version-windows-x64-setup.exe"
zip="$windows/Infinitary-$version-windows-x64.zip"
[[ -f "$deb" ]] || fail "$linux holds no x64 Ubuntu package of $version."
[[ -f "$installer" ]] || fail "$windows holds no x64 Windows installer of $version."
[[ -f "$zip" ]] || fail "$windows holds no x64 Windows zip of $version."

# Under releases/, where the app reads its downloads below its downloadBase
# (packaging/fork-release-source.json), which never reads as one of upstream's v tags.
tag="releases/v$version"
release=$(mktemp -d)
trap 'rm -rf "$release"' EXIT
cp "$deb" "$installer" "$zip" "$release/"
# Each file's own .sha256 is where the app looks up a version the feed no
# longer names (src/core/devices/publishedBuilds.ts).
(
  cd "$release"
  files=(*)
  sha256sum -- "${files[@]}" > SHA256SUMS
  for file in "${files[@]}"; do sha256sum -- "$file" > "$file.sha256"; done
)

# Drafted first and published last, so a run stopped part-way leaves a draft
# that its re-run, keeping its run number and so its tag, completes, and
# never a public release missing a file. A published release is complete and
# left alone: an upload replacing a file deletes it first.
if ! draft=$(gh release view "$tag" --repo "$repo" --json isDraft --jq .isDraft 2>&1); then
  [[ "$draft" == "release not found" ]] || fail "looking up $tag failed: $draft"
  gh release create "$tag" --repo "$repo" --draft --target "$commit" \
    --title "Infinitary $version" --notes "The fork-stable branch at $commit, on upstream $stable (docs/fork.md)."
  draft=true
fi
if [[ "$draft" == true ]]; then
  gh release upload "$tag" "$release"/* --repo "$repo" --clobber
  # The feed job marks Latest, on the newest release (scripts/fork-feed.sh).
  gh release edit "$tag" --repo "$repo" --draft=false --latest=false
else
  echo "$tag is already published."
fi
