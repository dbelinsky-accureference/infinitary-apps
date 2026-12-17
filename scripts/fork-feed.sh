#!/bin/bash
# fork-feed.sh - points the fork's update feed at its newest published build
# (docs/fork.md).
#
# usage: fork-feed.sh <repository> <release source file>
#
# The feed is infinitary-builds.json on the fork's `feeds` release, where an
# installed fork build reads it below its release source's downloadBase. It
# names the newest published release whatever run writes it, so runs that
# finish out of order still leave it on the newest.
set -euo pipefail

fail() {
  echo "fork-feed: $*" >&2
  exit 1
}

[[ $# -eq 2 ]] || fail "usage: fork-feed.sh <repository> <release source file>"
repo=$1 source=$2
base=$(jq -er .downloadBase "$source")
page=$(jq -er .releasePage "$source")
file=infinitary-builds.json

version=$(gh release list --repo "$repo" --exclude-drafts --limit 1000 --json tagName --jq '.[].tagName' |
  sed -n 's#^releases/v##p' | sort -V | tail -n 1)
[[ -n "$version" ]] || fail "$repo has published no build."
tag="releases/v$version"
commit=$(gh release view "$tag" --repo "$repo" --json targetCommitish --jq .targetCommitish)
sums=$(gh release download "$tag" --repo "$repo" --pattern SHA256SUMS --output -)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The builds file's first schema (src/core/update/releaseBuilds.ts), on the
# alpha channel the fork's X.Y.Z-alpha.N versions follow.
jq -n --arg version "$version" --arg page "$page" --arg commit "$commit" \
  --arg prefix "$base$tag/" --arg sums "$sums" '
  def download($name):
    ($sums | split("\n") | map(capture("^(?<sha256>[0-9a-f]{64})  (?<name>.+)$")?) |
      map(select(.name == $name)) | .[0].sha256 // error("SHA256SUMS names no \($name)")) as $sha256 |
    { url: ($prefix + $name), sha256: $sha256 };
  { schemaVersion: 1,
    channels: { alpha: {
      version: $version, releaseUrl: $page, sourceCommit: $commit,
      systems: {
        linux: { x64: { deb: download("infinitary-\($version)-linux-amd64.deb") } },
        windows: { x64: { exe: download("Infinitary-\($version)-windows-x64-setup.exe") } } } } } }
' > "$work/$file"

if ! current=$(gh release download feeds --repo "$repo" --pattern "$file" --output - 2>&1); then
  case $current in
    "release not found")
      gh release create feeds --repo "$repo" --latest=false --title "Update feed" \
        --notes "The fork's update feed, which installed fork builds read (docs/fork.md)." ;;
    "no assets match the file pattern") ;;
    *) fail "reading the feed failed: $current" ;;
  esac
elif [[ $(jq -S . <<< "$current") == $(jq -S . "$work/$file") ]]; then
  echo "The feed already names $version."
  exit 0
fi
gh release upload feeds "$work/$file" --repo "$repo" --clobber
echo "The feed names $version."
