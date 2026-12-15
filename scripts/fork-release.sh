#!/bin/bash
# fork-release.sh - publishes a fork build as a release of the fork
# (docs/fork.md).
#
# usage: fork-release.sh <repository> <stable tag> <run number> <commit> <linux packages folder> <windows installer folder>
#
# WINDOWS_SUMS holds the Windows build's own SHA256SUMS lines; the Linux
# packages arrive checked by .github/actions/linux-packages.
set -euo pipefail

fail() {
  echo "fork-release: $*" >&2
  exit 1
}

[[ $# -eq 6 ]] || fail "usage: fork-release.sh <repository> <stable tag> <run number> <commit> <linux packages folder> <windows installer folder>"
repo=$1 stable=$2 run=$3 commit=$4 linux=$5 windows=$6
[[ -n "${WINDOWS_SUMS:-}" ]] || fail "WINDOWS_SUMS is empty."
(cd "$windows" && sha256sum --check --quiet <<< "$WINDOWS_SUMS") ||
  fail "the Windows installer does not match its build's SHA256SUMS."

shopt -s nullglob
debs=("$linux"/*-linux-amd64.deb)
installers=("$windows"/*-windows-x64-setup.exe)
[[ ${#debs[@]} -eq 1 ]] || fail "$linux holds ${#debs[@]} x64 Ubuntu packages, not one."
[[ ${#installers[@]} -eq 1 ]] || fail "$windows holds ${#installers[@]} x64 Windows installers, not one."

# forge-, so it never reads as one of upstream's v tags.
tag="forge-${stable#v}-$run"
release=$(mktemp -d)
trap 'rm -rf "$release"' EXIT
cp "${debs[0]}" "$release/infinitary-$tag-linux-amd64.deb"
cp "${installers[0]}" "$release/Infinitary-$tag-windows-x64-setup.exe"
(cd "$release" && sha256sum -- * > SHA256SUMS)

# Drafted first and published last, so a run stopped part-way leaves a draft
# that its re-run, keeping its run number and so its tag, completes, and
# never a public release missing a file. A published release is complete and
# left alone: an upload replacing a file deletes it first.
if ! draft=$(gh release view "$tag" --repo "$repo" --json isDraft --jq .isDraft 2>&1); then
  [[ "$draft" == "release not found" ]] || fail "looking up $tag failed: $draft"
  gh release create "$tag" --repo "$repo" --draft --target "$commit" \
    --title "$tag" --notes "The forge-patches branch at $commit, on upstream $stable (docs/fork.md)."
  draft=true
fi
if [[ "$draft" == true ]]; then
  gh release upload "$tag" "$release"/* --repo "$repo" --clobber
  gh release edit "$tag" --repo "$repo" --draft=false
else
  echo "$tag is already published."
fi
