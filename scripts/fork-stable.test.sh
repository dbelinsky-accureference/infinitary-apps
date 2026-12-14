#!/bin/bash
# fork-stable.test.sh - runs scripts/fork-stable.sh against an upstream and a
# fork made here, with a stand-in for gh that records what it was asked. Its
# forge-patches carries no patch yet, as a new fork's does, so only a merge
# commit keeps the take from fast-forwarding it onto upstream's history.
# fork-builds.yml runs it before it names a release from the script.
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

mkdir -p "$work/bin" "$work/github.com/someone"
cat > "$work/bin/gh" << 'EOF'
#!/bin/bash
echo "$*" >> "$GH_LOG"
if [[ "$1 $2" == "pr view" ]]; then
  [[ -f "$GH_LOG.opened" ]] || exit 1
  echo https://github.com/someone/apps/pull/1
elif [[ "$1 $2" == "pr create" ]]; then
  touch "$GH_LOG.opened"
fi
EOF
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" GH_LOG="$work/gh.log"
touch "$GH_LOG"

commit() { echo "$2" > "$1" && git add "$1" && git commit --quiet -m "$2"; }

git init --quiet -b trunk "$work/upstream"
cd "$work/upstream"
commit app.txt one && git tag v1.0.0
commit app.txt two && git tag v1.0.1-alpha.1
commit app.txt three && git tag v1.1.0
commit app.txt four && git tag v1.1.1-alpha.1

git init --quiet --bare -b trunk "$work/github.com/someone/apps.git"
git push --quiet "$work/github.com/someone/apps.git" v1.0.0:refs/heads/forge-patches v1.0.0
git clone --quiet -b forge-patches "$work/github.com/someone/apps.git" "$work/clone"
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
check "the pull request goes into forge-patches on the fork" 1 \
  "$(grep -c -- '^pr create --repo someone/apps --base forge-patches --head fork/take-v1.1.0 ' "$GH_LOG")"

merge=$(git rev-parse HEAD)
"$script" take > /dev/null
check "a second take keeps the merge" "$merge" "$(git rev-parse HEAD)"
check "a second take opens no second pull request" 1 "$(grep -c '^pr create' "$GH_LOG")"

git push --quiet origin HEAD:forge-patches
check "a stable forge-patches holds changes nothing" "forge-patches already holds v1.1.0 (its newest stable is v1.1.0)." \
  "$("$script" take v1.1.0)"
check "an alpha is refused" "fork-stable: v1.1.1-alpha.1 is not a stable tag (vX.Y.Z)." \
  "$("$script" take v1.1.1-alpha.1 2>&1 || true)"

git remote set-url origin https://github.com/infinitary-labs/infinitary-apps.git
check "upstream's own repository is never the fork" \
  "fork-stable: origin is https://github.com/infinitary-labs/infinitary-apps.git, upstream's own repository; set FORK_REMOTE to the fork." \
  "$("$script" take 2>&1 || true)"

[[ $failures -eq 0 ]] || { echo "$failures failed"; exit 1; }
