import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildOfferFor, parseBuilds } from "../src/core/update/releaseBuilds";
import { read, root } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

const forkSource = JSON.parse(read("packaging/fork-release-source.json"));
const repo: string = forkSource.repository;

/** The names an installed fork build reads its builds with: the app's own, from the fork's file. */
async function forkNames() {
  vi.resetModules();
  vi.doMock("../packaging/release-source.json", () => ({ default: forkSource }));
  return (await import("../src/core/update/releaseSource")).PUBLIC_RELEASE_NAMES;
}

// gh's release list, view, download, create and upload, as gh 2.102 behaves,
// over releases kept as $GH_RELEASES/<tag>/, each holding its files and a
// line of its target commit, state and whether it may be the latest. list and
// view answer only what fork-feed.sh's --jq asks of them. Every upload is
// logged to $GH_RELEASES/uploads.
const GH = `#!/bin/bash
cmd="$1 $2"
shift 2
tag="" files=() latest=true listed=" " pattern=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) [[ $2 == "${repo}" ]] || { echo "wrong repository $2" >&2; exit 1; }; shift ;;
    --pattern) pattern=$2; shift ;;
    --title | --notes | --json | --jq | --limit | --output) shift ;;
    --latest=false) latest=false ;;
    --exclude-drafts) listed=" published " ;;
    --clobber) ;;
    *) [[ -n $tag ]] && files+=("$1") || tag=$1 ;;
  esac
  shift
done
dir="$GH_RELEASES/$tag"
case $cmd in
  "release list")
    (cd "$GH_RELEASES" && find . -name about -exec grep -l "$listed" {} + | sed 's#^\\./##; s#/about$##')
    ;;
  "release view")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    cut -d' ' -f1 "$dir/about"
    ;;
  "release download")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    [[ -f "$dir/files/$pattern" ]] || { echo "no assets match the file pattern" >&2; exit 1; }
    cat "$dir/files/$pattern"
    ;;
  "release create")
    [[ ! -e "$dir" ]] || { echo "a release with the same tag name already exists: $tag" >&2; exit 1; }
    mkdir -p "$dir/files"
    echo "- published latest=$latest" > "$dir/about"
    ;;
  "release upload")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    cp "\${files[@]}" "$dir/files/"
    echo "$tag \${files[*]##*/}" >> "$GH_RELEASES/uploads"
    ;;
  *) exit 1 ;;
esac
`;

let releases: string;
let bin: string;

beforeEach(() => {
  const work = scratchDir("fork-feed-");
  releases = join(work, "releases");
  bin = join(work, "bin");
  mkdirSync(releases);
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH);
  chmodSync(join(bin, "gh"), 0o755);
});

const commitOf = (version: string) => version.replace(/\D/g, "").padEnd(40, "a").slice(0, 40);
const sha256Of = (name: string) => name.length.toString(16).padStart(64, "0");

/** A release as scripts/fork-release.sh leaves it. */
function release(version: string, state: "published" | "draft", tag = `releases/v${version}`) {
  const files = join(releases, tag, "files");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(releases, tag, "about"), `${commitOf(version)} ${state} latest=true\n`);
  const names = [
    `infinitary-${version}-linux-amd64.deb`,
    `Infinitary-${version}-windows-x64-setup.exe`,
  ];
  writeFileSync(join(files, "SHA256SUMS"), names.map((n) => `${sha256Of(n)}  ${n}\n`).join(""));
}

function feed() {
  const run = spawnSync(
    join(root, "scripts/fork-feed.sh"),
    [repo, join(root, "packaging/fork-release-source.json")],
    {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_RELEASES: releases },
    },
  );
  return { status: run.status, said: `${run.stdout}${run.stderr}`.trim().split("\n").at(-1) };
}

const published = () =>
  JSON.parse(readFileSync(join(releases, "feeds/files/infinitary-builds.json"), "utf8"));
const uploads = () => {
  const log = join(releases, "uploads");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
};

describe("a fork's update feed", () => {
  it("offers every installed fork build the newest published one", async () => {
    release("0.8.19-alpha.9", "published");
    release("0.8.19-alpha.27", "published");
    release("0.8.19-alpha.30", "draft");
    release("0.8.18", "published", "forge-0.8.18-27");

    expect(feed().status).toBe(0);

    const builds = parseBuilds(published(), await forkNames());
    expect(builds).not.toBeNull();
    if (!builds) return;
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
    expect(builds.channels.alpha?.sourceCommit).toBe(commitOf("0.8.19-alpha.27"));
    expect(readFileSync(join(releases, "feeds/about"), "utf8")).toContain("latest=false");
  });

  it("moves to a newer published build and leaves one it already names", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    expect(feed()).toEqual({ status: 0, said: "The feed already names 0.8.19-alpha.9." });

    release("0.8.20-alpha.3", "published");
    expect(feed().status).toBe(0);
    expect(published().channels.alpha.version).toBe("0.8.20-alpha.3");
    expect(uploads()).toEqual(["feeds infinitary-builds.json", "feeds infinitary-builds.json"]);
  });

  it("refuses to name a build when the fork has published none", () => {
    release("0.8.19-alpha.30", "draft");
    expect(feed()).toEqual({ status: 1, said: `fork-feed: ${repo} has published no build.` });
    expect(existsSync(join(releases, "feeds"))).toBe(false);
  });
});
