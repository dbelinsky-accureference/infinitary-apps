#!/bin/bash
# fork-release.test.sh - checks scripts/fork-release.sh against a stand-in
# for gh that keeps each release's files, so a check reads what was published.
set -euo pipefail
export LC_ALL=C

script=$(cd "$(dirname "$0")" && pwd)/fork-release.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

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

# gh's release view, create and upload: a release is a folder under
# $GH_RELEASES holding its files, and its target and title.
mkdir -p "$work/bin"
cat > "$work/bin/gh" << 'EOF'
#!/bin/bash
cmd="$1 $2"
tag=$3
shift 3
files=() target="" title=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo | --notes) shift ;;
    --target) target=$2; shift ;;
    --title) title=$2; shift ;;
    --clobber) ;;
    *) files+=("$1") ;;
  esac
  shift
done
dir="$GH_RELEASES/$tag"
case $cmd in
  "release view") [[ -d "$dir" ]] ;;
  "release create")
    [[ ! -d "$dir" ]] || { echo "a release with the same tag name already exists: $tag" >&2; exit 1; }
    mkdir -p "$dir/files"
    echo "$target $title" > "$dir/about"
    cp "${files[@]}" "$dir/files/"
    echo "$cmd" >> "$GH_RELEASES/calls"
    ;;
  "release upload")
    cp "${files[@]}" "$dir/files/"
    echo "$cmd" >> "$GH_RELEASES/calls"
    ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" GH_RELEASES="$work/releases"
mkdir -p "$GH_RELEASES"

mkdir -p "$work/linux/aur" "$work/windows"
echo deb > "$work/linux/infinitary-0.1.30-linux-amd64.deb"
echo rpm > "$work/linux/infinitary-0.1.30-linux-x86_64.rpm"
echo recipe > "$work/linux/aur/PKGBUILD"
echo exe > "$work/windows/Infinitary-0.1.30-windows-x64-setup.exe"
echo zip > "$work/windows/Infinitary-0.1.30-windows-x64.zip"
WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
export WINDOWS_SUMS
commit=0123456789abcdef0123456789abcdef01234567
publish() { outcome someone/apps v0.8.18 "$1" "$commit" "$work/linux" "$work/windows"; }
files() { (cd "$GH_RELEASES/$1/files" && printf '%s ' *); }

check "a build publishes" "exit 0: " "$(publish 7)"
check "... the Ubuntu package and the Windows installer under the release's name, and their sums" \
  "Infinitary-forge-0.8.18-7-windows-x64-setup.exe SHA256SUMS infinitary-forge-0.8.18-7-linux-amd64.deb " \
  "$(files forge-0.8.18-7)"
check "... each the very file its build made" "deb exe" \
  "$(cat "$GH_RELEASES/forge-0.8.18-7/files/"{infinitary-*.deb,Infinitary-*.exe} | tr '\n' ' ' | sed 's/ $//')"
check "... and its sums hold for them" "ok" \
  "$(cd "$GH_RELEASES/forge-0.8.18-7/files" && sha256sum --check --quiet SHA256SUMS && echo ok)"
check "... at the built commit" "$commit forge-0.8.18-7" "$(cat "$GH_RELEASES/forge-0.8.18-7/about")"

rm "$GH_RELEASES/forge-0.8.18-7/files/SHA256SUMS"
check "a re-run of a published build succeeds" "exit 0: " "$(publish 7)"
check "... sending its files to the same release" "release create release upload" \
  "$(tr '\n' ' ' < "$GH_RELEASES/calls" | sed 's/ $//')"
check "... and completes it" "ok" \
  "$(cd "$GH_RELEASES/forge-0.8.18-7/files" && sha256sum --check --quiet SHA256SUMS && echo ok)"

echo changed > "$work/windows/Infinitary-0.1.30-windows-x64-setup.exe"
check "an installer that differs from its build's sums is refused" \
  "exit 1: fork-release: the Windows installer does not match its build's SHA256SUMS." "$(publish 8)"
check "... and nothing is published" "forge-0.8.18-7 " "$(cd "$GH_RELEASES" && printf '%s ' forge-*)"

rm "$work/windows/Infinitary-0.1.30-windows-x64-setup.exe"
WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
check "a build without its Windows installer is refused" \
  "exit 1: fork-release: $work/windows holds 0 x64 Windows installers, not one." "$(publish 9)"

[[ $failures -eq 0 ]] || { echo "$failures failed"; exit 1; }
