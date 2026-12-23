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
# target, title and state. view finds drafts too and answers whether one is a
# draft; an upload refuses a name the release already holds unless told to
# --clobber it, which deletes that asset first; edit changes a release's state
# only when told to, and a release it publishes is Latest unless told
# --latest=false, as GitHub's update-release API does. GH_STOP=upload stops
# an upload after its first file, as a cancelled run does, and GH_FAIL=view
# fails a lookup as an unreachable GitHub does.
mkdir -p "$work/bin"
cat > "$work/bin/gh" << 'EOF'
#!/bin/bash
cmd="$1 $2"
tag=$3
shift 3
files=() repo="" target="" title="" draft="" latest="" clobber=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) repo=$2; shift ;;
    --target) target=$2; shift ;;
    --title) title=$2; shift ;;
    --notes | --json | --jq) shift ;;
    --draft) draft=true ;;
    --draft=false) draft=false ;;
    --latest) latest=true ;;
    --latest=false) latest=false ;;
    --clobber) clobber=true ;;
    *) files+=("$1") ;;
  esac
  shift
done
dir="$GH_RELEASES/$repo/$tag"
case $cmd in
  "release view")
    [[ ${GH_FAIL:-} != view ]] || { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
    [[ -d "$dir" ]] || { echo "release not found" >&2; exit 1; }
    [[ $(cat "$dir/about") == *" draft" ]] && echo true || echo false
    ;;
  "release create")
    [[ ! -d "$dir" ]] || { echo "a release with the same tag name already exists: $tag" >&2; exit 1; }
    mkdir -p "$dir/files"
    echo "$target $title $([[ $draft == true ]] && echo draft || echo published)" > "$dir/about"
    [[ ${#files[@]} -eq 0 ]] || cp "${files[@]}" "$dir/files/"
    echo "https://github.com/$repo/releases/tag/$tag"
    ;;
  "release upload")
    [[ -d "$dir" ]] || { echo "release not found" >&2; exit 1; }
    for file in "${files[@]}"; do
      [[ $clobber == true || ! -e "$dir/files/$(basename "$file")" ]] ||
        { echo "asset under the same name already exists: $(basename "$file")" >&2; exit 1; }
    done
    if [[ ${GH_STOP:-} == upload ]]; then
      for file in "${files[@]}"; do rm -f "$dir/files/$(basename "$file")"; done
      cp "${files[0]}" "$dir/files/"
      exit 130
    fi
    cp "${files[@]}" "$dir/files/"
    ;;
  "release edit")
    [[ -d "$dir" ]] || { echo "release not found" >&2; exit 1; }
    [[ $draft != false ]] || sed -i 's/ draft$/ published/' "$dir/about"
    [[ $draft != false ]] || echo "${latest:-true}" > "$dir/latest"
    echo "https://github.com/$repo/releases/tag/$tag"
    ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" GH_RELEASES="$work/releases"
mkdir -p "$GH_RELEASES"

build() {
  rm -rf "$work/linux" "$work/windows"
  mkdir -p "$work/linux/aur" "$work/windows"
  echo "deb $1" > "$work/linux/infinitary-$1-linux-amd64.deb"
  echo rpm > "$work/linux/infinitary-$1-linux-x86_64.rpm"
  echo recipe > "$work/linux/aur/PKGBUILD"
  echo "exe $1" > "$work/windows/Infinitary-$1-windows-x64-setup.exe"
  echo "zip $1" > "$work/windows/Infinitary-$1-windows-x64.zip"
  WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
  export WINDOWS_SUMS
}
commit=0123456789abcdef0123456789abcdef01234567
publish() {
  local code=0
  "$script" someone/apps "0.8.19-alpha.$1" v0.8.18 "$commit" "$work/linux" "$work/windows" > "$work/said" 2>&1 || code=$?
  echo "exit $code"
}
said() { tail -n 1 "$work/said"; }
release() { echo "$GH_RELEASES/someone/apps/releases/v0.8.19-alpha.$1"; }
published() { (cd "$GH_RELEASES/someone/apps/releases" && printf '%s ' *); }
files() { (cd "$(release "$1")/files" && printf '%s ' *); }
sums() {
  printf '%s  %s\n' \
    "$(printf 'exe %s\n' "0.8.19-alpha.$1" | sha256sum | cut -d' ' -f1)" "Infinitary-0.8.19-alpha.$1-windows-x64-setup.exe" \
    "$(printf 'zip %s\n' "0.8.19-alpha.$1" | sha256sum | cut -d' ' -f1)" "Infinitary-0.8.19-alpha.$1-windows-x64.zip" \
    "$(printf 'deb %s\n' "0.8.19-alpha.$1" | sha256sum | cut -d' ' -f1)" "infinitary-0.8.19-alpha.$1-linux-amd64.deb"
}
holds() {
  [[ $(cat "$(release "$1")/files/SHA256SUMS") == "$(sums "$1")" ]] &&
    (cd "$(release "$1")/files" && sha256sum --check --quiet SHA256SUMS && diff SHA256SUMS <(cat -- *.sha256)) && echo ok
}

build 0.8.19-alpha.7
check "a build publishes" "exit 0" "$(publish 7)"
check "... in the fork under its version's tag, at the built commit, published" "$commit Infinitary 0.8.19-alpha.7 published" "$(cat "$(release 7)/about")"
check "... the Ubuntu package, the Windows installer and zip, and their sums, together and beside each" \
  "Infinitary-0.8.19-alpha.7-windows-x64-setup.exe Infinitary-0.8.19-alpha.7-windows-x64-setup.exe.sha256 Infinitary-0.8.19-alpha.7-windows-x64.zip Infinitary-0.8.19-alpha.7-windows-x64.zip.sha256 SHA256SUMS infinitary-0.8.19-alpha.7-linux-amd64.deb infinitary-0.8.19-alpha.7-linux-amd64.deb.sha256 " "$(files 7)"
check "... each the very file its build made" "deb 0.8.19-alpha.7 exe 0.8.19-alpha.7 zip 0.8.19-alpha.7" \
  "$(cat "$(release 7)/files/"{infinitary-*.deb,Infinitary-*.exe,Infinitary-*.zip} | tr '\n' ' ' | sed 's/ $//')"
check "... and the sums of all three, which hold" ok "$(holds 7)"
check "... leaving Latest to the feed job" false "$(cat "$(release 7)/latest")"

check "a re-run of a published build succeeds without sending a file again" "exit 0" "$(GH_STOP=upload publish 7)"
check "... leaving the release as it was" ok "$(holds 7)"

build 0.8.19-alpha.11
check "a release lookup that fails is refused, not taken for a missing release" "exit 1" "$(GH_FAIL=view publish 11)"
check "... saying why" "fork-release: looking up releases/v0.8.19-alpha.11 failed: HTTP 502: Bad Gateway" "$(said)"
check "... and nothing is published" "v0.8.19-alpha.7 " "$(published)"

build 0.8.19-alpha.8
check "a build stopped while it uploads fails" "exit 130" "$(GH_STOP=upload publish 8)"
check "... leaving a draft, never a public release missing a file" "$commit Infinitary 0.8.19-alpha.8 draft" "$(cat "$(release 8)/about")"
check "a re-run of a build stopped while it uploaded succeeds" "exit 0" "$(publish 8)"
check "... publishing the draft it left" "$commit Infinitary 0.8.19-alpha.8 published" "$(cat "$(release 8)/about")"
check "... complete" ok "$(holds 8)"

build 0.8.19-alpha.9
check "packages named for another version are refused" "exit 1" "$(publish 10)"
check "... saying so" "fork-release: $work/linux holds no x64 Ubuntu package of 0.8.19-alpha.10." "$(said)"
check "... and nothing is published" "v0.8.19-alpha.7 v0.8.19-alpha.8 " "$(published)"

echo changed > "$work/windows/Infinitary-0.8.19-alpha.9-windows-x64-setup.exe"
check "an installer that differs from its build's sums is refused" "exit 1" "$(publish 9)"
check "... saying so" "fork-release: the Windows installer or zip does not match its build's SHA256SUMS." "$(said)"
check "... and nothing is published" "v0.8.19-alpha.7 v0.8.19-alpha.8 " "$(published)"

build 0.8.19-alpha.12
mv "$work/windows/Infinitary-0.8.19-alpha.12-windows-x64-setup.exe" "$work/windows/Infinitary-0.8.19-alpha.11-windows-x64-setup.exe"
WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
check "a Windows installer named for another version is refused" "exit 1" "$(publish 12)"
check "... saying so" "fork-release: $work/windows holds no x64 Windows installer of 0.8.19-alpha.12." "$(said)"
check "... and nothing is published" "v0.8.19-alpha.7 v0.8.19-alpha.8 " "$(published)"

build 0.8.19-alpha.9
rm "$work/windows/Infinitary-0.8.19-alpha.9-windows-x64-setup.exe"
WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
check "a build without its Windows installer is refused" "exit 1" "$(publish 9)"
check "... saying so" "fork-release: $work/windows holds no x64 Windows installer of 0.8.19-alpha.9." "$(said)"
check "... and nothing is published" "v0.8.19-alpha.7 v0.8.19-alpha.8 " "$(published)"

build 0.8.19-alpha.9
rm "$work/windows/Infinitary-0.8.19-alpha.9-windows-x64.zip"
WINDOWS_SUMS=$(cd "$work/windows" && sha256sum -- *)
check "a build without its Windows zip is refused" "exit 1" "$(publish 9)"
check "... saying so" "fork-release: $work/windows holds no x64 Windows zip of 0.8.19-alpha.9." "$(said)"
check "... and nothing is published" "v0.8.19-alpha.7 v0.8.19-alpha.8 " "$(published)"

[[ $failures -eq 0 ]] || { echo "$failures failed"; exit 1; }
