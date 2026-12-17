#!/bin/bash
# fork-stable.sh - the upstream stables a fork's `forge-patches` branch
# carries (docs/fork.md).
#
# usage: fork-stable.sh held <revision> | version <revision> <run number> | take [vX.Y.Z]
#
# FORK_REMOTE (default origin) names the fork and UPSTREAM_REMOTE (default
# upstream) the project it was forked from, which this never pushes to.
set -euo pipefail

fork=${FORK_REMOTE:-origin}
upstream=${UPSTREAM_REMOTE:-upstream}
base=forge-patches
stable='^v[0-9]+\.[0-9]+\.[0-9]+$'

newest() { { grep -E "$stable" || true; } | sort -V | tail -n 1; }

held() { git tag --merged "$1" --list 'v*' | newest; }

# owner/name, lower-cased as GitHub matches it, from any form of GitHub
# address git takes (https, ssh, ssh over port 443, user@host:path) or a local
# path ending in github.com/<owner>/<name>, as the tests' fork does. Any other
# address is kept whole but for its credentials.
repo_of() {
  tr '[:upper:]' '[:lower:]' <<< "$1" |
    sed -E 's#^[a-z+]+://([^@/]*@)?(ssh\.)?github\.com(:[0-9]+)?/##; s#^([^@/:]*@)?github\.com:##; s#^/.*/github\.com/##
      s#^([a-z+]+://)[^@/]*@#\1#; s#/$##; s#\.git$##'
}

fail() {
  echo "fork-stable: $*" >&2
  exit 1
}

take() {
  local repo push tag current branch pr
  repo=$(repo_of "$(git remote get-url "$fork")")
  [[ "$repo" != infinitary-labs/* ]] || fail "$fork is $repo, upstream's own repository; set FORK_REMOTE to the fork."
  # The pull request opens where the fork is read from, so every push must land there too.
  while read -r push; do
    [[ $(repo_of "$push") == "$repo" ]] || fail "$fork pushes to $(repo_of "$push"), not to $repo, which it is read from."
  done < <(git remote get-url --push --all "$fork")

  git fetch --quiet "$fork" "+refs/heads/$base:refs/remotes/$fork/$base"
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
    # The fork's build names its release from the fork's own tags.
    git push --quiet "$fork" "refs/tags/$tag:refs/tags/$tag"
    echo "$base already holds $tag (its newest stable is $current)."
    return
  fi
  if [[ -n "$current" && $(printf '%s\n%s\n' "$current" "$tag" | newest) != "$tag" ]]; then
    fail "$base holds $current, newer than $tag."
  fi

  branch="fork/take-$tag"
  [[ -z $(git status --porcelain --untracked-files=no) ]] || fail "the working tree has changes; commit or set them aside first."
  local sent=""
  if git ls-remote --exit-code --heads "$fork" "$branch" > /dev/null; then
    git fetch --quiet "$fork" "+refs/heads/$branch:refs/remotes/$fork/$branch"
    sent="$fork/$branch"
  fi
  if git rev-parse --verify --quiet "refs/heads/$branch" > /dev/null; then
    [[ $(git branch --show-current) == "$branch" ]] || git switch --quiet "$branch"
    [[ -z "$sent" ]] || git merge --quiet --ff-only "$sent" ||
      fail "$branch and $sent have diverged; reconcile them, then run this again."
  elif [[ -n "$sent" ]]; then
    git switch --quiet --no-track -c "$branch" "$sent"
  else
    git switch --quiet --no-track -c "$branch" "$fork/$base"
  fi
  if ! git merge --quiet --no-ff --no-edit -m "chore(fork): take upstream $tag" "$tag"; then
    [[ -z $(git diff --name-only --diff-filter=U) ]] ||
      fail "the merge stopped on conflicts: resolve them, commit, then run this again."
    fail "the merge of $tag failed; git said why above."
  fi

  git push --quiet --set-upstream "$fork" "refs/tags/$tag:refs/tags/$tag" "refs/heads/$branch:refs/heads/$branch"
  # A pull request from another fork may share the branch's name.
  pr=$(gh pr list --repo "$repo" --base "$base" --head "$branch" --state open \
    --json url,headRepository,headRepositoryOwner \
    --jq "map(select((.headRepositoryOwner.login + \"/\" + .headRepository.name | ascii_downcase) == \"$repo\"))[0].url // empty")
  if [[ -n "$pr" ]]; then
    echo "$pr"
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
  # The fork's builds are alphas of the patch after their stable, so each push
  # to forge-patches, which never moves back to an older stable, publishes a
  # build newer than the last.
  version)
    [[ $# -eq 3 ]] || fail "usage: fork-stable.sh version <revision> <run number>"
    [[ "$3" =~ ^[1-9][0-9]*$ ]] || fail "$3 is not a run number."
    tag=$(held "$2")
    [[ -n "$tag" ]] || fail "$2 holds no stable tag."
    IFS=. read -r major minor patch <<< "${tag#v}"
    echo "$major.$minor.$((patch + 1))-alpha.$3"
    ;;
  take)
    shift
    take "$@"
    ;;
  *) fail "usage: fork-stable.sh held <revision> | version <revision> <run number> | take [vX.Y.Z]" ;;
esac
