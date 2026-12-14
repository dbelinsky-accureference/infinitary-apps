#!/bin/bash
# fork-stable.test.sh - runs scripts/fork-stable.sh against an upstream, a
# fork and a stand-in for gh made here. The fork's forge-patches starts with
# no patch, as a new fork's does, so only a merge commit keeps a take from
# fast-forwarding it onto upstream's history.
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
# What the script printed, behind "status 0:" when it did not refuse.
refusal() {
  local out
  if out=$("$script" "$@" 2>&1); then echo "status 0: $out"; else echo "$out"; fi
}

# gh's pr list and pr create, over pull requests kept one a line as
# "repo base head state url".
mkdir -p "$work/bin" "$work/github.com/someone"
cat > "$work/bin/gh" << 'EOF'
#!/bin/bash
cmd="$1 $2"
shift 2
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) repo=$2 ;;
    --base) base=$2 ;;
    --head) head=$2 ;;
    --state) state=$2 ;;
  esac
  shift
done
case $cmd in
  "pr list") awk -v r="$repo" -v b="$base" -v h="$head" -v s="$state" \
    '$1 == r && $2 == b && $3 == h && $4 == s { print $5; exit }' "$GH_PRS" ;;
  "pr create")
    url="https://github.com/$repo/pull/$(($(wc -l < "$GH_PRS") + 1))"
    echo "$repo $base $head open $url" >> "$GH_PRS"
    echo "$url"
    ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" GH_PRS="$work/prs"
touch "$GH_PRS"
opened() { grep -c "^someone/apps forge-patches $1 open " "$GH_PRS" || true; }

commit() { echo "$2" > "$1" && git add "$1" && git commit --quiet -m "$2"; }

git init --quiet -b trunk "$work/upstream"
cd "$work/upstream"
commit app.txt one && git tag v1.0.0
commit app.txt two && git tag v1.0.1-alpha.1
commit app.txt three && git tag v1.1.0
commit app.txt four && git tag v1.1.1-alpha.1

fork="$work/github.com/someone/apps.git"
git init --quiet --bare -b trunk "$fork"
git -C "$work/upstream" push --quiet "$fork" v1.0.0:refs/heads/forge-patches v1.0.0
git clone --quiet -b forge-patches "$fork" "$work/clone"
cd "$work/clone"
git remote add upstream "$work/upstream"

check "held names the newest stable a revision holds" v1.0.0 "$("$script" held HEAD)"

"$script" take > /dev/null
check "held skips alphas" v1.1.0 "$("$script" held v1.1.1-alpha.1)"
check "take merges on a branch of its own" fork/take-v1.1.0 "$(git branch --show-current)"
check "the merge's parents are forge-patches and the stable" \
  "$(git rev-parse origin/forge-patches) $(git rev-parse v1.1.0)" "$(git log -1 --format=%P)"
check "the merge says what it takes" "chore(fork): take upstream v1.1.0" "$(git log -1 --format=%s)"
check "the fork holds the branch" "$(git rev-parse HEAD)" \
  "$(git ls-remote origin refs/heads/fork/take-v1.1.0 | cut -f1)"
check "the fork holds the tag" "$(git rev-parse v1.1.0)" "$(git ls-remote origin refs/tags/v1.1.0 | cut -f1)"
check "the pull request goes into forge-patches on the fork" 1 "$(opened fork/take-v1.1.0)"

merge=$(git rev-parse HEAD)
"$script" take > /dev/null
check "a second take keeps the merge" "$merge" "$(git rev-parse HEAD)"
check "a second take opens no second pull request" 1 "$(opened fork/take-v1.1.0)"

git clone --quiet -b forge-patches "$fork" "$work/second"
git -C "$work/second" remote add upstream "$work/upstream"
# A later date, so a fresh merge there could never equal the first clone's.
(cd "$work/second" && GIT_AUTHOR_DATE=2001-01-01T00:00:00 GIT_COMMITTER_DATE=2001-01-01T00:00:00 "$script" take > /dev/null) || true
check "a take from another clone resumes the fork's branch" "$merge" "$(git -C "$work/second" rev-parse HEAD)"
check "a take from another clone opens no second pull request" 1 "$(opened fork/take-v1.1.0)"

sed -i 's/ open / closed /' "$GH_PRS"
"$script" take > /dev/null
check "a take whose pull request was closed opens another" 1 "$(opened fork/take-v1.1.0)"

git push --quiet origin HEAD:forge-patches
check "a stable forge-patches holds changes nothing" "forge-patches already holds v1.1.0 (its newest stable is v1.1.0)." \
  "$("$script" take v1.1.0)"
check "an alpha is refused" "fork-stable: v1.1.1-alpha.1 is not a stable tag (vX.Y.Z)." \
  "$(refusal take v1.1.1-alpha.1)"

git -C "$work/upstream" switch --quiet -c side v1.1.0
(cd "$work/upstream" && commit other.txt five && git tag v1.2.0)
git config commit.gpgSign true
git config gpg.program false
check "a merge that fails for another reason says so" "fork-stable: the merge of v1.2.0 failed; git said why above." \
  "$(refusal take v1.2.0 | tail -n 1)"
git merge --abort
git config --unset commit.gpgSign

git switch --quiet -c patch origin/forge-patches
commit app.txt "a fork patch"
git push --quiet origin HEAD:forge-patches
(cd "$work/upstream" && commit app.txt six && git tag v1.3.0)
check "a merge that stops on conflicts says so" \
  "fork-stable: the merge stopped on conflicts: resolve them, commit, then run this again." \
  "$(refusal take v1.3.0 | tail -n 1)"
git checkout --quiet --theirs app.txt
git add app.txt
git commit --quiet --no-edit
"$script" take v1.3.0 > /dev/null
check "a take resolved by hand is sent once run again" "$(git rev-parse HEAD)" \
  "$(git ls-remote origin refs/heads/fork/take-v1.3.0 | cut -f1)"
check "a take resolved by hand opens its pull request" 1 "$(opened fork/take-v1.3.0)"

git remote set-url --push origin "$work/github.com/infinitary-labs/infinitary-apps.git"
check "a fork that pushes elsewhere than it is read from is refused" \
  "fork-stable: origin pushes to $work/github.com/infinitary-labs/infinitary-apps.git, not to someone/apps, which it is read from." \
  "$(refusal take)"
git config --unset remote.origin.pushurl

git remote set-url origin https://github.com/infinitary-labs/infinitary-apps.git
check "upstream's own repository is never the fork" \
  "fork-stable: origin is infinitary-labs/infinitary-apps, upstream's own repository; set FORK_REMOTE to the fork." \
  "$(refusal take)"

[[ $failures -eq 0 ]] || { echo "$failures failed"; exit 1; }
