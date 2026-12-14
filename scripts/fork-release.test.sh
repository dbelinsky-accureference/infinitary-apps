#!/bin/bash
# fork-release.test.sh - checks scripts/fork-release.sh against a stand-in
# for gh, reading back what each release ends up holding.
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

# gh's release view, create, upload and edit, as gh 2.102 behaves: a release
# is $GH_RELEASES/<owner>/<name>/<tag>, holding its files and a line of its
# target, title and state; view finds drafts too, and an upload refuses a name
# the release already holds unless told to --clobber it. GH_STOP=upload stops
# an upload part-way, as a cancelled run does.
mkdir -p "$work/bin"
cat > "$work/bin/gh" << 'EOF'
#!/bin/bash
cmd="$1 $2"
tag=$3
shift 3
files=() repo="" target="" title="" draft=false clobber=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) repo=$2; shift ;;
    --target) target=$2; shift ;;
    --title) title=$2; shift ;;
    --notes) shift ;;
    --draft) draft=true ;;
    --draft=false) draft=false ;;
    --clobber) clobber=true ;;
    *) files+=("$1") ;;
  esac
  shift
done
dir="$GH_RELEASES/$repo/$tag"
case $cmd in
  "release view") [[ -d "$dir" ]] ;;
  "release create")
    [[ ! -d "$dir" ]] || { echo "a release with the same tag name already exists: $tag" >&2; exit 1; }
    mkdir -p "$dir/files"
    echo "$target $title $([[ $draft == true ]] && echo draft || echo published)" > "$dir/about"
    [[ ${#files[@]} -eq 0 ]] || cp "${files[@]}" "$dir/files/"
    echo "https://github.com/$repo/releases/tag/$tag"
    ;;
  "release upload")
    [[ -d "$dir" ]] || { echo "release not found" >&2; exit 1; }
    [[ ${GH_STOP:-} != upload ]] || { cp "${files[0]}" "$dir/files/"; exit 130; }
    for file in "${files[@]}"; do
      [[ $clobber == true || ! -e "$dir/files/$(basename "$file")" ]] ||
        { echo "asset under the same name already exists: $(basename "$file")" >&2; exit 1; }
    done
    cp "${files[@]}" "$dir/files/"
    ;;
  "release edit")
    [[ -d "$dir" ]] || { echo "release not found" >&2; exit 1; }
    [[ $draft == true ]] || sed -i 's/ draft$/ published/' "$dir/about"
    echo "https://github.com/$repo/releases/tag/$tag"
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
# The exit status; what the script printed last is left in $work/said.
publish() {
  local code=0
  "$script" someone/apps v0.8.18 "$1" "$commit" "$work/linux" "$work/windows" > "$work/said" 2>&1 || code=$?
  echo "exit $code"
}
said() { tail -n 1 "$work/said"; }
release() { echo "$GH_RELEASES/someone/apps/forge-0.8.18-$1"; }
files() { (cd "$(release "$1")/files" && printf '%s ' *); }
# The sums a release of run $1 must carry, from the built files themselves.
sums() {
  printf '%s  %s\n' \
    "$(sha256sum < "$work/windows/Infinitary-0.1.30-windows-x64-setup.exe" | cut -d' ' -f1)" "Infinitary-forge-0.8.18-$1-windows-x64-setup.exe" \
    "$(sha256sum < "$work/linux/infinitary-0.1.30-linux-amd64.deb" | cut -d' ' -f1)" "infinitary-forge-0.8.18-$1-linux-amd64.deb"
}
holds() {
  [[ $(cat "$(release "$1")/files/SHA256SUMS") == "$(sums "$1")" ]] &&
    (cd "$(release "$1")/files" && sha256sum --check --quiet SHA256SUMS) && echo ok
}

check "a build publishes" "exit 0" "$(publish 7)"
check "... in the fork, at the built commit, published" "$commit forge-0.8.18-7 published" "$(cat "$(release 7)/about")"
check "... the Ubuntu package and the Windows installer under the release's name, and their sums" \
  "Infinitary-forge-0.8.18-7-windows-x64-setup.exe SHA256SUMS infinitary-forge-0.8.18-7-linux-amd64.deb " "$(files 7)"
check "... each the very file its build made" "deb exe" \
  "$(cat "$(release 7)/files/"{infinitary-*.deb,Infinitary-*.exe} | tr '\n' ' ' | sed 's/ $//')"
check "... and the sums of both, which hold" ok "$(holds 7)"

rm "$(release 7)/files/SHA256SUMS"
check "a re-run of a published build succeeds over the files it already sent" "exit 0" "$(publish 7)"
check "... and completes the release" ok "$(holds 7)"

check "a build stopped while it uploads fails" "exit 130" "$(GH_STOP=upload publish 8)"
check "... leaving a draft, never a public release missing a file" "$commit forge-0.8.18-8 draft" "$(cat "$(release 8)/about")"
check "a re-run of a build stopped while it uploaded succeeds" "exit 0" "$(publish 8)"
check "... publishing the draft it left" "$commit forge-0.8.18-8 published" "$(cat "$(release 8)/about")"
check "... complete" ok "$(holds 8)"

echo changed > "$work/windows/Infinitary-0.1.30-windows-x64-setup.exe"
check "an installer that differs from its build's sums is refused" "exit 1" "$(publish 9)"
check "... saying so" "fork-release: the Windows installer does not match its build's SHA256SUMS." "$(said)"
check "... and nothing is published" "forge-0.8.18-7 forge-0.8.18-8 " "$(cd "$GH_RELEASES/someone/apps" && printf '%s ' *)"

rm "$work/windows/Infinitary-0.1.30-windows-x64-setup.exe"
WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
check "a build without its Windows installer is refused" "exit 1" "$(publish 10)"
check "... saying so" "fork-release: $work/windows holds 0 x64 Windows installers, not one." "$(said)"
check "... and nothing is published" "forge-0.8.18-7 forge-0.8.18-8 " "$(cd "$GH_RELEASES/someone/apps" && printf '%s ' *)"

[[ $failures -eq 0 ]] || { echo "$failures failed"; exit 1; }
