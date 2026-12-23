import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { buildOfferFor, parseBuilds } from "../src/core/update/releaseBuilds";
import { loadYamlFile, read, root } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";
import { baseEnv } from "./helpers/standInGh";

const forkSource = JSON.parse(read("packaging/fork-release-source.json"));
const repo: string = forkSource.repository;

async function forkRelease() {
  vi.resetModules();
  vi.doMock("../packaging/release-source.json", () => ({ default: forkSource }));
  return await import("../src/core/update/releaseSource");
}

type Step = { run?: string };
const { jobs } = loadYamlFile(".github/workflows/fork-builds.yml") as {
  jobs: { feed: { steps: Step[] } };
};
const feedStep = jobs.feed.steps.find((step) => step.run?.includes("fork-feed.sh"))?.run;
assert(feedStep, "fork-builds.yml's feed job runs no fork-feed.sh");

// gh 2.102's release commands as the feed job calls them. GH_STOP="<command>"
// holds that command until the run is stopped, as a GitHub call still in
// flight when a run is cancelled; GH_FAIL="download <tag>" fails that
// download, as an unreachable GitHub does.
const GH = `#!/bin/bash
cmd="$1 $2"
shift 2
tag="" latest="" drafts=true pattern="" output="" fields="" query=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --repo) [[ $2 == "${repo}" ]] || { echo "wrong repository $2" >&2; exit 1; }; shift ;;
    --pattern) pattern=$2; shift ;;
    --json) fields=$2; shift ;;
    --jq) query=$2; shift ;;
    --output) output=$2; shift ;;
    --limit) shift ;;
    --latest) latest=true ;;
    --exclude-drafts) drafts=false ;;
    *) tag=$1 ;;
  esac
  shift
done
if [[ \${GH_STOP:-} == "$cmd" ]]; then
  touch "$GH_RELEASES/stopped"
  sleep 30
fi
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
    jq -n --arg tag "$tag" --arg commit "$commit" '{tagName: $tag, name: "Infinitary", targetCommitish: $commit}' | answer
    ;;
  "release download")
    [[ \${GH_FAIL:-} != "download $tag" ]] || { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    [[ -f "$dir/files/$pattern" ]] || { echo "no assets match the file pattern" >&2; exit 1; }
    [[ $output == - ]] || { echo "only --output - is stood in for" >&2; exit 1; }
    cat "$dir/files/$pattern"
    ;;
  "release edit")
    [[ -f "$dir/about" ]] || { echo "release not found" >&2; exit 1; }
    [[ $latest == true ]] || { echo "only --latest is stood in for" >&2; exit 1; }
    find "$GH_RELEASES" -name about -exec sed -i 's/latest=true/latest=false/' {} +
    sed -i 's/latest=false/latest=true/' "$dir/about"
    ;;
  *) exit 1 ;;
esac
`;

let work: string;
let releases: string;
let bin: string;
let origin: string;
let checkout: string;

function git(cwd: string, ...args: string[]) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", env: baseEnv(work) });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
}

function writeExecutable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

function cloneOfTheFork(name: string) {
  const dir = join(work, name);
  mkdirSync(dir);
  git(dir, "init", "--quiet", "--initial-branch=fork-stable");
  git(dir, "remote", "add", "origin", origin);
  symlinkSync(join(root, "scripts"), join(dir, "scripts"));
  symlinkSync(join(root, "packaging"), join(dir, "packaging"));
  return dir;
}

beforeEach(() => {
  work = scratchDir("fork-feed-");
  releases = join(work, "releases");
  bin = join(work, "bin");
  origin = join(work, "origin.git");
  mkdirSync(releases);
  mkdirSync(bin);
  writeExecutable(join(bin, "gh"), GH);
  writeFileSync(join(work, "step.sh"), feedStep);
  git(work, "init", "--quiet", "--bare", "--initial-branch=fork-stable", origin);
  checkout = cloneOfTheFork("checkout");
});

const commitOf = (version: string) => version.replace(/\D/g, "").padEnd(40, "a").slice(0, 40);
const sha256Of = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

/** A release of the fork whose packages' bytes are their own names. */
function release(version: string, state: "published" | "draft", tag = `releases/v${version}`) {
  const files = join(releases, tag, "files");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(releases, tag, "about"), `${commitOf(version)} ${state} latest=false\n`);
  const names = [
    `infinitary-${version}-linux-amd64.deb`,
    `Infinitary-${version}-windows-x64-setup.exe`,
    `Infinitary-${version}-windows-x64.zip`,
  ];
  writeFileSync(join(files, "SHA256SUMS"), names.map((n) => `${sha256Of(n)}  ${n}\n`).join(""));
}

const stepEnv = (env: Record<string, string> = {}) => ({
  ...baseEnv(work),
  PATH: `${bin}:${hostEnv().PATH}`,
  GH_RELEASES: releases,
  GITHUB_REPOSITORY: repo,
  GH_TOKEN: "stand-in",
  ...env,
});

// Run as the runner runs a step with no shell named: its script in a file, through bash -e.
function feed(env: Record<string, string> = {}) {
  const run = spawnSync("bash", ["-e", join(work, "step.sh")], {
    cwd: checkout,
    encoding: "utf8",
    env: stepEnv(env),
  });
  return { status: run.status, said: run.stdout.trim(), complaint: run.stderr.trim() };
}

/** The feed's bytes as raw.githubusercontent.com serves them at `revision`, or null. */
function publishedText(revision = "fork-feed") {
  const show = spawnSync("git", ["show", `${revision}:feeds/infinitary-builds.json`], {
    cwd: origin,
    encoding: "utf8",
    env: baseEnv(work),
  });
  return show.status === 0 ? show.stdout : null;
}
const published = (): unknown => JSON.parse(publishedText() ?? "null");
const feedVersion = (revision = "fork-feed") =>
  (
    JSON.parse(publishedText(revision) ?? "null") as {
      channels: { alpha: { version: string } };
    } | null
  )?.channels.alpha.version;
const feedCommits = () => Number(git(origin, "rev-list", "--count", "fork-feed"));
const branchFiles = () => git(origin, "ls-tree", "-r", "--name-only", "fork-feed").split("\n");
const latest = () =>
  readdirSync(releases, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith("about"))
    .filter((path) => readFileSync(join(releases, path), "utf8").includes("latest=true"))
    .map((path) => path.replace(/\/about$/, ""));

describe("a fork's update feed", () => {
  it("offers an installed fork build on Alpha the newest published one, and Stable nothing", async () => {
    release("0.8.19-alpha.9", "published");
    release("0.8.19-alpha.27", "published");
    release("0.8.19-alpha.30", "draft");
    release("0.8.18", "published", "forge-0.8.18-27");

    expect(feed()).toMatchObject({ status: 0, said: "The feed names 0.8.19-alpha.27." });

    expect(branchFiles()).toEqual(["feeds/infinitary-builds.json"]);
    const builds = parseBuilds(published(), (await forkRelease()).PUBLIC_RELEASE_NAMES);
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
    // The copy a paired Windows PC takes to catch up with its home (docs/devices.md).
    expect(
      buildOfferFor(builds, "alpha", { system: "windows", chip: "x64", kind: "zip" })?.download,
    ).toEqual(download("Infinitary-0.8.19-alpha.27-windows-x64.zip"));
    expect(buildOfferFor(builds, "alpha", { system: "linux", chip: "arm64", kind: "deb" })).toEqual(
      { version: "0.8.19-alpha.27", releaseUrl: forkSource.releasePage, download: null },
    );
    expect(
      buildOfferFor(builds, "stable", { system: "linux", chip: "x64", kind: "deb" }),
    ).toBeNull();
    expect(builds.channels.alpha?.sourceCommit).toBe(commitOf("0.8.19-alpha.27"));
    expect(latest()).toEqual([tag]);
  });

  it("is read where the fork's release source sends an installed fork build", async () => {
    const { publicBuildsUrl } = await forkRelease();
    expect(publicBuildsUrl).toBe(
      `https://raw.githubusercontent.com/${repo}/fork-feed/feeds/infinitary-builds.json`,
    );
  });

  it("moves to a newer published build and leaves one it already names", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    const tip = git(origin, "rev-parse", "fork-feed");
    expect(feed()).toMatchObject({ status: 0, said: "The feed already names 0.8.19-alpha.9." });
    expect(git(origin, "rev-parse", "fork-feed")).toBe(tip);

    release("0.8.20-alpha.3", "published");
    expect(feed()).toMatchObject({ status: 0, said: "The feed names 0.8.20-alpha.3." });
    expect(feedVersion()).toBe("0.8.20-alpha.3");
    expect(feedVersion("fork-feed^")).toBe("0.8.19-alpha.9");
    expect(feedCommits()).toBe(2);
    expect(latest()).toEqual(["releases/v0.8.20-alpha.3"]);
  });

  it("names the newest build after losing its push to another writer, keeping that writer's feed in the history", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    release("0.8.19-alpha.11", "draft");
    const rival = cloneOfTheFork("rival");
    // Between reading the branch and pushing to it, alpha.11 is published and
    // another run's feed job names it.
    writeExecutable(
      join(checkout, ".git/hooks/pre-push"),
      `#!/bin/bash
[[ ! -e "${work}/raced" ]] || exit 0
touch "${work}/raced"
unset $(git rev-parse --local-env-vars)
printf '%s published latest=false\\n' ${commitOf("0.8.19-alpha.11")} > "${releases}/releases/v0.8.19-alpha.11/about"
cd "${rival}" && bash -e "${work}/step.sh" > /dev/null
`,
    );

    expect(feed()).toMatchObject({ status: 0, said: "The feed already names 0.8.19-alpha.11." });
    expect(feedVersion()).toBe("0.8.19-alpha.11");
    expect(feedVersion("fork-feed^")).toBe("0.8.19-alpha.9");
    expect(feedCommits()).toBe(2);
    expect(latest()).toEqual(["releases/v0.8.19-alpha.11"]);
  });

  it("fails without touching the feed when reading a release fails", () => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    expect(feed({ GH_FAIL: "download releases/v0.8.19-alpha.10" })).toMatchObject({
      status: 1,
      complaint: "HTTP 502: Bad Gateway",
    });
    expect(feedVersion()).toBe("0.8.19-alpha.9");
    expect(latest()).toEqual(["releases/v0.8.19-alpha.9"]);
  });

  it("refuses to name a build when the fork has published none", () => {
    release("0.8.19-alpha.30", "draft");
    expect(feed()).toMatchObject({
      status: 1,
      complaint: `fork-feed: ${repo} has published no build.`,
    });
    expect(published()).toBeNull();
  });
});

// The runner cancels a step by sending SIGINT to its shell, SIGTERM 7.5 s
// later, and then killing what is left of the job's processes
// (https://github.com/actions/runner/blob/55f52e57985ab40b2bce0e5747564787525abaae/src/Runner.Sdk/ProcessInvoker.cs#L829).
async function cancel(step: ChildProcess) {
  const exited = (ms: number) =>
    new Promise<boolean>((done) => {
      if (step.exitCode !== null || step.signalCode !== null) return done(true);
      const timer = setTimeout(() => done(false), ms);
      step.once("exit", () => {
        clearTimeout(timer);
        done(true);
      });
    });
  step.kill("SIGINT");
  if (!(await exited(300))) {
    step.kill("SIGTERM");
    await exited(300);
  }
  try {
    process.kill(-(step.pid as number), "SIGKILL");
  } catch {
    // The whole group had already exited.
  }
}

async function until(done: () => boolean) {
  for (let waited = 0; !done(); waited += 20) {
    if (waited > 3000) throw new Error("the feed job never reached the point it stops at");
    await new Promise((wake) => setTimeout(wake, 20));
  }
}

describe("a cancelled feed job", () => {
  const holdPushes = () =>
    writeExecutable(
      join(origin, "hooks/pre-receive"),
      `#!/bin/bash
while read -r old new ref; do
  [[ $new == 0000000000000000000000000000000000000000 ]] && continue
  touch "${releases}/stopped"
  sleep 30
done
`,
    );

  it.each([
    { at: "reading the newest release", stop: "release download", feeds: ["0.8.19-alpha.9"] },
    { at: "pushing the new feed", stop: "push", feeds: ["0.8.19-alpha.9", "0.8.19-alpha.10"] },
    { at: "marking the release Latest", stop: "release edit", feeds: ["0.8.19-alpha.10"] },
  ])("leaves a readable feed when cancelled while $at", async ({ stop, feeds }) => {
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    release("0.8.19-alpha.10", "published");
    if (stop === "push") holdPushes();

    const step = spawn("bash", ["-e", join(work, "step.sh")], {
      cwd: checkout,
      env: stepEnv(stop === "push" ? {} : { GH_STOP: stop }),
      detached: true,
      stdio: "ignore",
    });
    await until(() => existsSync(join(releases, "stopped")));
    await cancel(step);

    expect(feeds).toContain(feedVersion());
    rmSync(join(origin, "hooks/pre-receive"), { force: true });
    expect(feed()).toMatchObject({ status: 0 });
    expect(feedVersion()).toBe("0.8.19-alpha.10");
    expect(latest()).toEqual(["releases/v0.8.19-alpha.10"]);
  });
});

// curl serves each address from SERVED, in a file named by the address's
// sha256, and ends with its last byte missing, as curl's exit 18 does, when
// CURL_PARTIAL names the address.
const CURL = `#!/bin/bash
output="" url=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --output) output=$2; shift ;;
    -*) ;;
    *) url=$1 ;;
  esac
  shift
done
file="$SERVED/$(printf %s "$url" | sha256sum | cut -c1-64)"
[[ -f $file ]] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
[[ -n $output ]] || output=/dev/stdout
if [[ \${CURL_PARTIAL:-} == "$url" ]]; then
  head -c -1 "$file" > "$output"
  echo "curl: (18) end of response with 1 bytes missing" >&2
  exit 18
fi
cat "$file" > "$output"
`;

describe("the documented Ubuntu install", () => {
  const fenced = read("docs/fork.md").split("To install the build the fork's feed offers")[1];
  const block = fenced?.match(/```sh\n([\s\S]*?)```/)?.[1] ?? "";
  assert(block, "docs/fork.md shows no install block");

  let served: string;
  let installDir: string;
  let installs: string;
  const serve = (url: string, bytes: string) => writeFileSync(join(served, sha256Of(url)), bytes);
  const deb = "infinitary-0.8.19-alpha.9-linux-amd64.deb";
  const debUrl = `https://github.com/${repo}/releases/download/releases/v0.8.19-alpha.9/${deb}`;
  let feedUrl: string;

  beforeEach(async () => {
    served = join(work, "served");
    installDir = join(work, "install");
    installs = join(work, "apt-installs");
    mkdirSync(served);
    writeExecutable(join(bin, "curl"), CURL);
    writeExecutable(join(bin, "sudo"), '#!/bin/bash\nexec "$@"\n');
    writeExecutable(join(bin, "apt"), `#!/bin/bash\necho "$*" >> "${installs}"\n`);
    release("0.8.19-alpha.9", "published");
    expect(feed().status).toBe(0);
    feedUrl = (await forkRelease()).publicBuildsUrl;
    serve(feedUrl, publishedText() ?? "");
  });

  function install(env: Record<string, string> = {}) {
    const script = block.replaceAll("<fork>", repo).replaceAll("/tmp/infinitary", installDir);
    const run = spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: { ...hostEnv(), PATH: `${bin}:${hostEnv().PATH}`, SERVED: served, ...env },
    });
    return {
      said: `${run.stdout}${run.stderr}`,
      installed: existsSync(installs) ? readFileSync(installs, "utf8").trim().split("\n") : [],
    };
  }

  it("installs the package the feed names once its bytes match the feed's sum", () => {
    serve(debUrl, deb);
    expect(install().installed).toEqual([`install ${installDir}/infinitary.deb`]);
  });

  // The feed ends in a newline, so the cut leaves JSON that still parses.
  it("installs nothing when the feed's download stops part-way", () => {
    serve(debUrl, deb);
    expect(install({ CURL_PARTIAL: feedUrl }).installed).toEqual([]);
  });

  it("installs nothing when the package's download stops part-way", () => {
    serve(debUrl, deb);
    expect(install({ CURL_PARTIAL: debUrl }).installed).toEqual([]);
  });

  it("installs nothing when the package's bytes do not match the feed's sum", () => {
    serve(debUrl, `${deb} with other bytes`);
    const { said, installed } = install();
    expect(said).toContain("FAILED");
    expect(installed).toEqual([]);
  });
});
