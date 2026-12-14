#!/bin/bash
# fork-stable.sh - the upstream stables a fork's `forge-patches` branch
# carries (docs/fork.md).
#
# usage: fork-stable.sh held <revision>
#          Prints the newest upstream stable tag the revision holds.
#        fork-stable.sh take [vX.Y.Z]
#          Merges an upstream stable, by default the newest, into
#          `forge-patches` on a branch of its own with a merge commit, sends
#          that branch and the tag to the fork, and opens the branch's pull
#          request into `forge-patches` on the fork. Run again after
#          resolving a conflict and committing the merge; a stable
#          `forge-patches` already holds changes nothing.
#
# A stable is a bare vX.Y.Z tag; vX.Y.Z-alpha.N is an alpha (docs/alpha.md).
# FORK_REMOTE (default origin) names the fork and UPSTREAM_REMOTE (default
# upstream) the project it was forked from, which this never pushes to.
set -euo pipefail

fork=${FORK_REMOTE:-origin}
upstream=${UPSTREAM_REMOTE:-upstream}
base=forge-patches
stable='^v[0-9]+\.[0-9]+\.[0-9]+$'

newest() { { grep -E "$stable" || true; } | sort -V | tail -n 1; }

held() { git tag --merged "$1" --list 'v*' | newest; }

fail() {
  echo "fork-stable: $*" >&2
  exit 1
}

take() {
  local url repo tag current branch
  url=$(git remote get-url "$fork")
  [[ "$url" != *infinitary-labs/* ]] || fail "$fork is $url, upstream's own repository; set FORK_REMOTE to the fork."
  # owner/name, from an https or ssh address of GitHub.
  repo=$(sed -E 's#^.*github\.com[:/]##; s#\.git$##' <<< "$url")

  git fetch --quiet "$fork" "$base"
  if [[ $# -gt 0 ]]; then
    tag=$1
    [[ "$tag" =~ $stable ]] || fail "$tag is not a stable tag (vX.Y.Z)."
    git fetch --quiet --no-tags "$upstream" "refs/tags/$tag:refs/tags/$tag"
  else
    git fetch --quiet --tags "$upstream"
    tag=$(git ls-remote --tags --refs "$upstream" 'refs/tags/v*' | sed 's#.*refs/tags/##' | newest)
    [[ -n "$tag" ]] || fail "$upstream has no stable tag."
  fi

  current=$(held "$fork/$base")
  if git merge-base --is-ancestor "$tag" "$fork/$base"; then
    echo "$base already holds $tag (its newest stable is $current)."
    return
  fi
  if [[ -n "$current" && $(printf '%s\n%s\n' "$current" "$tag" | newest) != "$tag" ]]; then
    fail "$base holds $current, newer than $tag."
  fi

  branch="fork/take-$tag"
  [[ -z $(git status --porcelain --untracked-files=no) ]] || fail "the working tree has changes; commit or set them aside first."
  if [[ $(git branch --show-current) != "$branch" ]]; then
    if git rev-parse --verify --quiet "refs/heads/$branch" > /dev/null; then
      git switch --quiet "$branch"
    else
      git switch --quiet --no-track -c "$branch" "$fork/$base"
    fi
  fi
  git merge --quiet --no-ff --no-edit -m "chore(fork): take upstream $tag" "$tag" ||
    fail "the merge stopped on conflicts: resolve them, commit, then run this again."

  # The fork's build reads the stable a version holds from the fork's own tags.
  git push --quiet "$fork" "refs/tags/$tag:refs/tags/$tag"
  git push --quiet --set-upstream "$fork" "$branch"
  if gh pr view "$branch" --repo "$repo" --json url --jq .url 2> /dev/null; then
    return
  fi
  gh pr create --repo "$repo" --base "$base" --head "$branch" \
    --title "chore(fork): take upstream $tag" \
    --body "Takes upstream's stable $tag into \`$base\` with a merge commit (docs/fork.md). Upstream's checks and the fork's builds run on this pull request; merge it with a merge commit, and the push to \`$base\` publishes the fork's release."
}

case "${1:-}" in
  held)
    [[ $# -eq 2 ]] || fail "usage: fork-stable.sh held <revision>"
    tag=$(held "$2")
    [[ -n "$tag" ]] || fail "$2 holds no stable tag."
    echo "$tag"
    ;;
  take)
    shift
    take "$@"
    ;;
  *) fail "usage: fork-stable.sh held <revision> | take [vX.Y.Z]" ;;
esac
