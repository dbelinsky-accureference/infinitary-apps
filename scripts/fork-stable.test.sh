#!/bin/bash
# fork-stable.test.sh - checks scripts/fork-stable.sh against throwaway
# repositories. The fork's forge-patches starts with no patch, as a new fork's
# does, so only a merge commit keeps a take from fast-forwarding it onto
# upstream's history.
set -euo pipefail

script=$(cd "$(dirname "$0")" && pwd)/fork-stable.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Stand-in GIT_AUTHOR_EMAIL=stand-in@example.com
export GIT_COMMITTER_NAME=Stand-in GIT_COMMITTER_EMAIL=stand-in@example.com

failures=0
check() {
  local what=$1 want=$2 got=$3
  if [[ "$got" == "$want" ]]; then
    echo "ok - $what"
  else
    echo "not ok - $what: wanted [$want], got [$got]"
    failures=$((failures + 1))
  fi
}
outcome() {
  local out code=0
  out=$("$script" "$@" 2>&1) || code=$?
  echo "exit $code: $(tail -n 1 <<< "$out")"
}

# gh's pr list and pr create, over pull requests kept one a line as
# "repo base head head-repo state url"; pr list answers in JSON, through --jq
# when asked, as gh does.
mkdir -p "$work/bin" "$work/github.com/someone"
cat > "$work/bin/gh" << 'EOF'
#!/bin/bash
cmd="$1 $2"
shift 2
filter=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) repo=$2 ;;
    --base) base=$2 ;;
    --head) head=$2 ;;
    --state) state=$2 ;;
    --jq) filter=$2 ;;
  esac
  shift
done
case $cmd in
  "pr list")
    json=$(awk -v r="$repo" -v b="$base" -v h="$head" -v s="$state" '$1 == r && $2 == b && $3 == h && $5 == s {
      split($4, from, "/")
      printf "{\"url\":\"%s\",\"headRepositoryOwner\":{\"login\":\"%s\"},\"headRepository\":{\"name\":\"%s\"}}\n", $6, from[1], from[2]
    }' "$GH_PRS" | jq -s .)
    if [[ -n "$filter" ]]; then jq -r "$filter" <<< "$json"; else echo "$json"; fi
    ;;
  "pr create")
    url="https://github.com/$repo/pull/$(($(wc -l < "$GH_PRS") + 1))"
    echo "$repo $base $head $repo open $url" >> "$GH_PRS"
    echo "$url"
    ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" GH_PRS="$work/prs"
touch "$GH_PRS"
opened() { grep -c "^someone/apps forge-patches $1 someone/apps open " "$GH_PRS" || true; }

commit() { echo "$2" > "$1" && git add "$1" && git commit --quiet -m "$2"; }

git init --quiet -b trunk "$work/upstream"
cd "$work/upstream"
commit app.txt one && git tag v1.0.0
commit app.txt two && git tag v1.0.1-alpha.1
commit app.txt three && git tag v1.1.0
commit app.txt four && git tag v1.1.1-alpha.1

# The fork's branch starts at the stable without the fork holding its tag.
fork="$work/github.com/someone/apps.git"
git init --quiet --bare -b trunk "$fork"
git -C "$work/upstream" push --quiet "$fork" 'v1.0.0^{commit}:refs/heads/forge-patches'
git clone --quiet -b forge-patches "$fork" "$work/clone"
cd "$work/clone"
git remote add upstream "$work/upstream"

check "a stable forge-patches holds changes nothing" "exit 0: forge-patches already holds v1.0.0 (its newest stable is v1.0.0)." \
  "$(outcome take v1.0.0)"
check "... and stays on its branch" "forge-patches $(git rev-parse v1.0.0)" "$(git branch --show-current) $(git rev-parse HEAD)"
check "... but sends the fork the tag its build reads" "$(git rev-parse v1.0.0)" "$(git ls-remote origin refs/tags/v1.0.0 | cut -f1)"
check "held names the newest stable a revision holds" v1.0.0 "$("$script" held HEAD)"
check "version is an alpha of the next patch, numbered by the run" 1.0.1-alpha.7 "$("$script" version HEAD 7)"
check "... and refuses a run that is not a number" "exit 1: fork-stable: 07 is not a run number." "$(outcome version HEAD 07)"

# Another fork's pull request from a branch of the same name.
echo "someone/apps forge-patches fork/take-v1.1.0 other/apps open https://github.com/someone/apps/pull/99" >> "$GH_PRS"
check "take merges the newest stable" "exit 0: https://github.com/someone/apps/pull/2" "$(outcome take)"
check "held skips alphas" v1.1.0 "$("$script" held v1.1.1-alpha.1)"
check "version follows the newest stable a revision holds" 1.1.1-alpha.12 "$("$script" version v1.1.1-alpha.1 12)"
check "take merges on a branch of its own" fork/take-v1.1.0 "$(git branch --show-current)"
check "the merge's parents are forge-patches and the stable" \
  "$(git rev-parse origin/forge-patches) $(git rev-parse v1.1.0)" "$(git log -1 --format=%P)"
check "the merge says what it takes" "chore(fork): take upstream v1.1.0" "$(git log -1 --format=%s)"
check "the fork holds the branch" "$(git rev-parse HEAD)" \
  "$(git ls-remote origin refs/heads/fork/take-v1.1.0 | cut -f1)"
check "the fork holds the tag" "$(git rev-parse v1.1.0)" "$(git ls-remote origin refs/tags/v1.1.0 | cut -f1)"
check "the pull request goes into forge-patches from the fork" 1 "$(opened fork/take-v1.1.0)"

merge=$(git rev-parse HEAD)
check "a second take finds its pull request" "exit 0: https://github.com/someone/apps/pull/2" "$(outcome take)"
check "... and keeps the merge" "$merge" "$(git rev-parse HEAD)"

# Other clones take at another time, so a fresh merge there could never equal this one.
export GIT_AUTHOR_DATE=2001-01-01T00:00:00 GIT_COMMITTER_DATE=2001-01-01T00:00:00
git clone --quiet -b forge-patches "$fork" "$work/second"
git -C "$work/second" remote add upstream "$work/upstream"
check "a take from another clone resumes the fork's branch" "exit 0: https://github.com/someone/apps/pull/2" \
  "$(cd "$work/second" && outcome take)"
check "... at the fork's merge" "$merge" "$(git -C "$work/second" rev-parse HEAD)"

git clone --quiet --single-branch -b forge-patches "$fork" "$work/single"
git -C "$work/single" remote add upstream "$work/upstream"
check "a take from a single-branch clone resumes the fork's branch" "exit 0: https://github.com/someone/apps/pull/2" \
  "$(cd "$work/single" && outcome take)"
check "... at the fork's merge" "$merge" "$(git -C "$work/single" rev-parse HEAD)"

git clone --quiet --single-branch -b fork/take-v1.1.0 "$fork" "$work/taker"
git -C "$work/taker" remote add upstream "$work/upstream"
check "a take from a clone of the take branch alone finds its pull request" "exit 0: https://github.com/someone/apps/pull/2" \
  "$(cd "$work/taker" && outcome take v1.1.0)"
check "... and keeps the merge" "$merge" "$(git -C "$work/taker" rev-parse HEAD)"

commit review.txt "a review edit"
git push --quiet origin HEAD
check "a take from a clone behind the fork's branch catches up" "exit 0: https://github.com/someone/apps/pull/2" \
  "$(cd "$work/second" && outcome take)"
check "... to the fork's branch" "$(git rev-parse HEAD)" "$(git -C "$work/second" rev-parse HEAD)"

(cd "$work/second" && commit second.txt "work of its own")
commit first.txt "more review"
git push --quiet origin HEAD
check "a take whose branch diverged from the fork's is refused" \
  "exit 1: fork-stable: fork/take-v1.1.0 and origin/fork/take-v1.1.0 have diverged; reconcile them, then run this again." \
  "$(cd "$work/second" && outcome take)"
check "... and keeps its own work" "work of its own" "$(git -C "$work/second" log -1 --format=%s)"
unset GIT_AUTHOR_DATE GIT_COMMITTER_DATE

sed -i 's/ someone\/apps open / someone\/apps closed /' "$GH_PRS"
check "a take whose pull request was closed opens another" "exit 0: https://github.com/someone/apps/pull/3" "$(outcome take)"

git push --quiet origin HEAD:forge-patches
check "an alpha is refused" "exit 1: fork-stable: v1.1.1-alpha.1 is not a stable tag (vX.Y.Z)." \
  "$(outcome take v1.1.1-alpha.1)"

git -C "$work/upstream" switch --quiet -c side v1.1.0
(cd "$work/upstream" && commit other.txt five && git tag v1.2.0)
git config commit.gpgSign true
git config gpg.program false
check "a merge that fails for another reason says so" "exit 1: fork-stable: the merge of v1.2.0 failed; git said why above." \
  "$(outcome take v1.2.0)"
git merge --abort
git config --unset commit.gpgSign

git switch --quiet -c patch origin/forge-patches
commit app.txt "a fork patch"
git push --quiet origin HEAD:forge-patches
(cd "$work/upstream" && commit app.txt six && git tag v1.3.0)
check "a merge that stops on conflicts says so" \
  "exit 1: fork-stable: the merge stopped on conflicts: resolve them, commit, then run this again." \
  "$(outcome take v1.3.0)"
git checkout --quiet --theirs app.txt
git add app.txt
git commit --quiet --no-edit
check "a take resolved by hand opens its pull request once run again" "exit 0: https://github.com/someone/apps/pull/4" \
  "$(outcome take v1.3.0)"
check "... and sends the resolved merge" "$(git rev-parse HEAD)" \
  "$(git ls-remote origin refs/heads/fork/take-v1.3.0 | cut -f1)"

git remote set-url --push origin "https://token@github.com/infinitary-labs/infinitary-apps.git"
check "a fork that pushes elsewhere than it is read from is refused, naming no credential" \
  "exit 1: fork-stable: origin pushes to infinitary-labs/infinitary-apps, not to someone/apps, which it is read from." \
  "$(outcome take)"
git remote set-url --push origin "ssh://git@ssh.github.com:443/Other/apps.git"
check "a push over GitHub's ssh port names its repository" \
  "exit 1: fork-stable: origin pushes to other/apps, not to someone/apps, which it is read from." \
  "$(outcome take)"
git remote set-url --push origin "https://GitHub.COM/Other/apps.git"
check "a push to GitHub's host in capitals names its repository" \
  "exit 1: fork-stable: origin pushes to other/apps, not to someone/apps, which it is read from." \
  "$(outcome take)"

# git pushes to every push address a remote has.
git init --quiet --bare "$work/github.com/other/apps.git"
git remote set-url --push origin "$fork"
git remote set-url --add --push origin "$work/github.com/other/apps.git"
check "a fork with a second push address elsewhere is refused" \
  "exit 1: fork-stable: origin pushes to other/apps, not to someone/apps, which it is read from." \
  "$(outcome take)"
check "... and that address receives nothing" "" "$(git -C "$work/github.com/other/apps.git" for-each-ref)"
git config --unset-all remote.origin.pushurl
ln -s someone "$work/github.com/Someone"
ln -s github.com "$work/GitHub.COM"
git remote set-url --push origin "$work/GitHub.COM/Someone/apps.git"
check "the same fork, its host and owner spelled in other cases, is no other repository" "exit 0: https://github.com/someone/apps/pull/4" \
  "$(outcome take v1.3.0)"
git config --unset remote.origin.pushurl

git remote set-url origin https://github.com/infinitary-labs/infinitary-apps.git
check "upstream's own repository is never the fork" \
  "exit 1: fork-stable: origin is infinitary-labs/infinitary-apps, upstream's own repository; set FORK_REMOTE to the fork." \
  "$(outcome take)"

[[ $failures -eq 0 ]] || { echo "$failures failed"; exit 1; }
