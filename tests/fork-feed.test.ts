import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { buildOfferFor, parseBuilds } from "../src/core/update/releaseBuilds";
import { read, root } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

const forkSource = JSON.parse(read("packaging/fork-release-source.json"));
const repo: string = forkSource.repository;

async function forkNames() {
  vi.resetModules();
  vi.doMock("../packaging/release-source.json", () => ({ default: forkSource }));
  return (await import("../src/core/update/releaseSource")).PUBLIC_RELEASE_NAMES;
}

// gh 2.102 and the release-asset API as recovery depends on them: a download
// from a release with no asset says so apart from a pattern miss, an
// --output - download alone writes to stdout, an upload replaces a same-named
// asset only with --clobber, a rename refuses a name another asset holds, and
// one release at a time is Latest. GH_STOP=upload or GH_STOP=delete stops a
// run there, as a cancelled run does; GH_FAIL="download <tag>" fails that
// download and GH_FAIL=rename the first rename, as an unreachable GitHub does.
const GH = `#!/bin/bash
if [[ $1 == api ]]; then
  method=$3 endpoint=$4 rename=\${6#name=}
  id=\${endpoint#repos/${repo}/releases/assets/}
  dir="$GH_RELEASES/\${id%%:*}/files" name=\${id#*:}
  [[ -f "$dir/$name" ]] || { echo "HTTP 404: Not Found" >&2; exit 1; }
  case $method in
    DELETE) rm "$dir/$name"; [[ \${GH_STOP:-} != delete ]] || exit 130 ;;
    PATCH)
      if [[ \${GH_FAIL:-} == rename && ! -e "$GH_RELEASES/refused" ]]; then
        touch "$GH_RELEASES/refused"; echo "HTTP 502: Bad Gateway" >&2; exit 1
      fi
      [[ ! -e "$dir/$rename" ]] || { echo "HTTP 422: Validation Failed (already_exists)" >&2; exit 1; }
      mv "$dir/$name" "$dir/$rename" ;;
  esac
  exit 0
fi
cmd="$1 $2"
shift 2
tag="" files=() latest="" drafts=true pattern="" output="" fields="" query="" clobber=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) [[ $2 == "${repo}" ]] || { echo "wrong repository $2" >&2; exit 1; }; shift ;;
    --pattern) pattern=$2; shift ;;
    --json) fields=$2; shift ;;
    --jq) query=$2; shift ;;
    --output) output=$2; shift ;;
    --title | --notes | --limit) shift ;;
    --latest) latest=true ;;
    --latest=false) latest=false ;;
    --exclude-drafts) drafts=false ;;
    --clobber) clobber=true ;;
    *) [[ -n $tag ]] && files+=("$1") || tag=$1 ;;
  esac
  shift
done
answer() {
  jq -c --arg fields "$fields" '
    def pick: with_entries(select(.key as $k | $fields | split(",") | index($k)));
    if type == "array" then map(pick) else pick end' | jq -r "\${query:-.}"
}
dir="$GH_RELEASES/$tag"
case $cmd in
  "release list")
    (cd "$GH_RELEASES" && find . -name about | sed 's#^\\./##; s#/about$##' | sort) |
      while read -r each; do
        read -r commit state _ < "$GH_RELEASES/$each/about"
        [[ $drafts == true || $state == published ]] || continue
        jq -n --arg tag "$each" --arg state "$state" '{tagName: $tag, name: "Infinitary", isDraft: ($state == "draft")}'
      done | jq -s . | answer
    ;;
  "release view")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    read -r commit state _ < "$dir/about"
    (cd "$dir/files" && ls) | jq -R --arg api "https://api.github.com/repos/${repo}/releases/assets/$tag:" '{name: ., apiUrl: ($api + .)}' |
      jq -s --arg tag "$tag" --arg commit "$commit" '{tagName: $tag, name: "Infinitary", targetCommitish: $commit, assets: .}' | answer
    ;;
  "release download")
    [[ \${GH_FAIL:-} != "download $tag" ]] || { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    [[ -n $(ls "$dir/files") ]] || { echo "no assets to download" >&2; exit 1; }
    [[ -f "$dir/files/$pattern" ]] || { echo "no assets match the file pattern" >&2; exit 1; }
    case $output in
      -) cat "$dir/files/$pattern" ;;
      "") cp "$dir/files/$pattern" . ;;
      *) cp "$dir/files/$pattern" "$output" ;;
    esac
    ;;
  "release create")
    [[ ! -e "$dir" ]] || { echo "a release with the same tag name already exists: $tag" >&2; exit 1; }
    mkdir -p "$dir/files"
    echo "- published latest=\${latest:-true}" > "$dir/about"
    ;;
  "release edit")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    [[ $latest == true ]] || { echo "only --latest is stood in for" >&2; exit 1; }
    find "$GH_RELEASES" -name about -exec sed -i 's/latest=true/latest=false/' {} +
    sed -i 's/latest=false/latest=true/' "$dir/about"
    ;;
  "release upload")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    for file in "\${files[@]}"; do
      name=\${file##*/}
      [[ -e "$dir/files/$name" ]] || continue
      [[ $clobber == true ]] || { echo "asset under the same name already exists: $name" >&2; exit 1; }
      rm "$dir/files/$name"
    done
    [[ \${GH_STOP:-} != upload ]] || exit 130
    cp "\${files[@]}" "$dir/files/"
    echo "$tag \${files[*]##*/}" >> "$GH_RELEASES/uploads"
    ;;
  *) exit 1 ;;
esac
`;

let work: string;
let releases: string;
let bin: string;

beforeEach(() => {
  work = scratchDir("fork-feed-");
  releases = join(work, "releases");
  bin = join(work, "bin");
  mkdirSync(releases);
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH);
  chmodSync(join(bin, "gh"), 0o755);
});

const commitOf = (version: string) => version.replace(/\D/g, "").padEnd(40, "a").slice(0, 40);
const sha256Of = (name: string) => name.length.toString(16).padStart(64, "0");

function release(version: string, state: "published" | "draft", tag = `releases/v${version}`) {
  const files = join(releases, tag, "files");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(releases, tag, "about"), `${commitOf(version)} ${state} latest=false\n`);
  const names = [
    `infinitary-${version}-linux-amd64.deb`,
    `Infinitary-${version}-windows-x64-setup.exe`,
  ];
  writeFileSync(join(files, "SHA256SUMS"), names.map((n) => `${sha256Of(n)}  ${n}\n`).join(""));
}

function feed(env: Record<string, string> = {}) {
  const run = spawnSync(
    join(root, "scripts/fork-feed.sh"),
    [repo, join(root, "packaging/fork-release-source.json")],
    {
      cwd: work,
      encoding: "utf8",
      env: { ...hostEnv(), PATH: `${bin}:${hostEnv().PATH}`, GH_RELEASES: releases, ...env },
    },
  );
  return { status: run.status, said: `${run.stdout}${run.stderr}`.trim().split("\n").at(-1) };
}

const published = () =>
  JSON.parse(readFileSync(join(releases, "feeds/files/infinitary-builds.json"), "utf8"));
const feedFiles = () => readdirSync(join(releases, "feeds/files"));
const latest = () =>
  readdirSync(releases, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith("about"))
    .filter((path) => readFileSync(join(releases, path), "utf8").includes("latest=true"))
    .map((path) => path.replace(/\/about$/, ""));
const uploads = () => {
  const log = join(releases, "uploads");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
};

describe("a fork's update feed", () => {
  it("offers an installed fork build on Alpha the newest published one, and Stable nothing", async () => {
    release("0.8.19-alpha.9", "published");
    release("0.8.19-alpha.27", "published");
    release("0.8.19-alpha.30", "draft");
    release("0.8.18", "published", "forge-0.8.18-27");

    expect(feed().status).toBe(0);

    const builds = parseBuilds(published(), await forkNames());
    assert(builds, "an installed fork build refuses the feed");
    const tag = "releases/v0.8.19-alpha.27";
    const download = (name: string) => ({
      url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
      sha256: sha256Of(name),
    });
    expect(buildOfferFor(builds, "alpha", { system: "linux", chip: "x64", kind: "deb" })).toEqual({
      version: "0.8.19-alpha.27",
      releaseUrl: forkSource.releasePage,
      download: download("infinitary-0.8.19-alpha.27-linux-amd64.deb"),
    });
    expect(buildOfferFor(builds, "alpha", { system: "windows", chip: "x64", kind: "exe" })).toEqual(
      {
        version: "0.8.19-alpha.27",
        releaseUrl: forkSource.releasePage,
        download: download("Infinitary-0.8.19-alpha.27-windows-x64-setup.exe"),
      },
    );
    expect(buildOfferFor(builds, "alpha", { system: "linux", chip: "arm64", kind: "deb" })).toEqual(
      { version: "0.8.19-alpha.27", releaseUrl: forkSource.releasePage, download: null },
    );
    expect(
      buildOfferFor(builds, "stable", { system: "linux", chip: "x64", kind: "deb" }),
    ).toBeNull();
    expect(builds.channels.alpha?.sourceCommit).toBe(commitOf("0.8.19-alpha.27"));
    expect(latest()).toEqual([tag]);
  });

  it("moves to a newer published build and leaves one it already names", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    expect(feed()).toEqual({ status: 0, said: "The feed already names 0.8.19-alpha.9." });

    release("0.8.20-alpha.3", "published");
    expect(feed().status).toBe(0);
    expect(published().channels.alpha.version).toBe("0.8.20-alpha.3");
    expect(uploads()).toEqual([
      "feeds infinitary-builds.next.json",
      "feeds infinitary-builds.next.json",
    ]);
    expect(feedFiles()).toEqual(["infinitary-builds.json"]);
    expect(latest()).toEqual(["releases/v0.8.20-alpha.3"]);
  });

  it("keeps the last feed and its Latest while its replacement uploads, and replaces both on the next run", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    expect(feed({ GH_STOP: "upload" }).status).toBe(130);
    expect(published().channels.alpha.version).toBe("0.8.19-alpha.9");
    expect(latest()).toEqual(["releases/v0.8.19-alpha.9"]);

    expect(feed()).toEqual({ status: 0, said: "The feed names 0.8.19-alpha.10." });
    expect(published().channels.alpha.version).toBe("0.8.19-alpha.10");
    expect(feedFiles()).toEqual(["infinitary-builds.json"]);
    expect(latest()).toEqual(["releases/v0.8.19-alpha.10"]);
  });

  it("puts its replacement in place when stopped after removing the last feed", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    expect(feed({ GH_STOP: "delete" }).status).toBe(130);
    expect(feedFiles()).toEqual(["infinitary-builds.json"]);
    expect(published().channels.alpha.version).toBe("0.8.19-alpha.10");

    expect(feed()).toEqual({ status: 0, said: "The feed already names 0.8.19-alpha.10." });
    expect(latest()).toEqual(["releases/v0.8.19-alpha.10"]);
  });

  it("renames its replacement again when GitHub refuses the first rename", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    expect(feed({ GH_FAIL: "rename" }).status).toBe(0);
    expect(feedFiles()).toEqual(["infinitary-builds.json"]);
    expect(published().channels.alpha.version).toBe("0.8.19-alpha.10");
  });

  it("writes the first feed when the run that made its release stopped before uploading", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed({ GH_STOP: "upload" }).status).toBe(130);
    expect(feedFiles()).toEqual([]);

    expect(feed()).toEqual({ status: 0, said: "The feed names 0.8.19-alpha.9." });
    expect(published().channels.alpha.version).toBe("0.8.19-alpha.9");
  });

  it("fails without touching the feed when reading it fails", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    expect(feed({ GH_FAIL: "download feeds" })).toEqual({
      status: 1,
      said: "fork-feed: reading the feed failed: HTTP 502: Bad Gateway",
    });
    expect(published().channels.alpha.version).toBe("0.8.19-alpha.9");
  });

  it("refuses to name a build when the fork has published none", () => {
    release("0.8.19-alpha.30", "draft");
    expect(feed()).toEqual({ status: 1, said: `fork-feed: ${repo} has published no build.` });
    expect(existsSync(join(releases, "feeds"))).toBe(false);
  });
});
