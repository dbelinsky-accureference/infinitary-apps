#!/bin/bash
# fork-feed.sh - points the fork's update feed at its newest published build
# (docs/fork.md).
#
# usage: fork-feed.sh <repository> <release source file>
#
# Run in a clone of the fork that may push to its origin. The feed is
# feeds/infinitary-builds.json, the only file on the branch whose raw address
# is the release source's feedBase. Once the first run has made that branch,
# a push moves it in one step, so however a later run ends, the branch holds
# the last feed or the new one.
set -euo pipefail

fail() {
  echo "fork-feed: $*" >&2
  exit 1
}

[[ $# -eq 2 ]] || fail "usage: fork-feed.sh <repository> <release source file>"
repo=$1 source=$2
base=$(jq -er .downloadBase "$source")
page=$(jq -er .releasePage "$source")
feed_base=$(jq -er .feedBase "$source")
[[ $feed_base =~ ^https://raw\.githubusercontent\.com/"$repo"/([^/]+)/$ ]] ||
  fail "feedBase $feed_base is not a branch of $repo."
branch=${BASH_REMATCH[1]}
export GIT_AUTHOR_NAME="github-actions[bot]"
export GIT_AUTHOR_EMAIL="41898283+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL

# Each attempt reads everything afresh, so one whose push lost to another
# writer names the newest build published by its retry.
for attempt in 1 2 3 4 5; do
  version=$(gh release list --repo "$repo" --exclude-drafts --limit 1000 --json tagName --jq '.[].tagName' |
    sed -n 's#^releases/v##p' | sort -V | tail -n 1)
  [[ -n "$version" ]] || fail "$repo has published no build."
  tag="releases/v$version"
  commit=$(gh release view "$tag" --repo "$repo" --json targetCommitish --jq .targetCommitish)
  sums=$(gh release download "$tag" --repo "$repo" --pattern SHA256SUMS --output -)
  feed=$(jq -n --arg version "$version" --arg page "$page" --arg commit "$commit" \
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
          windows: { x64: {
            exe: download("Infinitary-\($version)-windows-x64-setup.exe"),
            zip: download("Infinitary-\($version)-windows-x64.zip") } } } } } }
  ' | git hash-object -w --stdin)

  parent=()
  if [[ -n $(git ls-remote origin "refs/heads/$branch") ]]; then
    git fetch --quiet --no-tags origin "refs/heads/$branch"
    if [[ $(git rev-parse --verify --quiet FETCH_HEAD:feeds/infinitary-builds.json) == "$feed" ]]; then
      said="The feed already names $version."
      break
    fi
    parent=(-p FETCH_HEAD)
  fi
  feeds=$(printf '100644 blob %s\tinfinitary-builds.json\n' "$feed" | git mktree)
  tree=$(printf '040000 tree %s\tfeeds\n' "$feeds" | git mktree)
  next=$(git commit-tree "$tree" "${parent[@]}" -m "Name $version in the update feed")
  if git push --quiet origin "$next:refs/heads/$branch"; then
    said="The feed names $version."
    break
  fi
  [[ $attempt -lt 5 ]] || fail "pushing the feed to $branch failed $attempt times."
  sleep "$attempt"
done
# For the releases page: installed copies and the documented install read the feed.
gh release edit "$tag" --repo "$repo" --latest > /dev/null
echo "$said"
