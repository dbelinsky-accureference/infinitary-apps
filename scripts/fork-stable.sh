#!/bin/bash
# fork-stable.sh - the upstream stables a fork's `forge-patches` branch
# carries (docs/fork.md).
#
# usage: fork-stable.sh held <revision> | take [vX.Y.Z]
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

repo_of() { sed -E 's#^.*github\.com[:/]##; s#\.git$##' <<< "$1"; }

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
    [[ $(repo_of "$push") == "$repo" ]] || fail "$fork pushes to $push, not to $repo, which it is read from."
  done < <(git remote get-url --push --all "$fork")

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
    elif git ls-remote --exit-code --heads "$fork" "$branch" > /dev/null; then
      git fetch --quiet "$fork" "$branch"
      git switch --quiet -c "$branch" --track "$fork/$branch"
    else
      git switch --quiet --no-track -c "$branch" "$fork/$base"
    fi
  fi
  if ! git merge --quiet --no-ff --no-edit -m "chore(fork): take upstream $tag" "$tag"; then
    [[ -z $(git diff --name-only --diff-filter=U) ]] ||
      fail "the merge stopped on conflicts: resolve them, commit, then run this again."
    fail "the merge of $tag failed; git said why above."
  fi

  # The fork's build reads the stable a version holds from the fork's own tags.
  git push --quiet --set-upstream "$fork" "refs/tags/$tag:refs/tags/$tag" "refs/heads/$branch:refs/heads/$branch"
  pr=$(gh pr list --repo "$repo" --base "$base" --head "$branch" --state open --json url --jq '.[0].url // empty')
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
  take)
    shift
    take "$@"
    ;;
  *) fail "usage: fork-stable.sh held <revision> | take [vX.Y.Z]" ;;
esac
