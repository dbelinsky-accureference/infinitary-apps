import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PublishedBuilds } from "../src/core/devices/publishedBuilds";
import { BUILDS_URL } from "../src/core/update/releaseBuilds";
import { publicBuildsUrl } from "../src/core/update/releaseSource";
import { buildDownloadUrl, buildUpdateTarget } from "../src/core/update/updateChannels";
import { createUpdateChecker } from "../src/core/update/updateChecker";
import { scratchDir } from "./helpers/scratchDirs";

// A fork's build reads its own GitHub releases and no Homebrew tap (docs/fork.md).
vi.mock("../packaging/release-source.json", () => ({
  default: {
    repository: "someone/infinitary-fork",
    downloadBase: "https://github.com/someone/infinitary-fork/releases/download/",
    releasePage: "https://github.com/someone/infinitary-fork/releases",
    tap: null,
  },
}));

const version = "0.8.18";
const sha256 = "a".repeat(64);
const target = buildUpdateTarget({
  version,
  assetName: `Infinitary-${version}-universal.zip`,
  sha256,
  sourceCommit: "affbc83e0b6ed93d40ca01e6d287823df02e7d39",
});
const deb = { url: buildDownloadUrl(version, `infinitary-${version}-linux-amd64.deb`), sha256 };
const exe = {
  url: buildDownloadUrl(version, `Infinitary-${version}-windows-x64-setup.exe`),
  sha256,
};
const tapBuilds = {
  schemaVersion: 1,
  channels: {
    stable: {
      version,
      releaseUrl: target.releaseUrl,
      sourceCommit: target.sourceCommit,
      systems: { linux: { x64: { deb } }, windows: { x64: { exe } } },
    },
  },
};

function fixture(ownServer: () => Response) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === BUILDS_URL) return Response.json(tapBuilds);
    if (url.startsWith("https://github.com/someone/infinitary-fork/")) return ownServer();
    return new Response("Not Found", { status: 404 });
  };
  return { requests, fetchImpl };
}
const unreachable = () => {
  throw new TypeError("fetch failed");
};
const missing = () => new Response("Not Found", { status: 404 });

describe("a build whose release source names no tap", () => {
  it("reads its builds file from its own releases' feeds release", () => {
    expect(publicBuildsUrl).toBe(
      "https://github.com/someone/infinitary-fork/releases/download/feeds/infinitary-builds.json",
    );
  });

  for (const [said, ownServer] of [
    ["cannot be reached", unreachable],
    ["has no builds file", missing],
  ] as const) {
    it(`offers no other source's build when its own server ${said}`, async () => {
      for (const where of [
        { linux: { chip: "x64", package: "deb" } as const },
        { windows: { chip: "x64" } },
      ]) {
        const f = fixture(ownServer);
        const checker = createUpdateChecker({
          currentVersion: "0.1.30",
          channel: () => "stable",
          ...where,
          fetchImpl: f.fetchImpl,
          openExternal: () => {},
        });
        const status = await checker.getStatus();
        expect(status).toMatchObject({ updateAvailable: false, latestVersion: null });
        expect(f.requests).toEqual([publicBuildsUrl]);
      }
    });
  }

  it("never looks for a paired computer's package on the tap", async () => {
    const f = fixture(missing);
    const published = new PublishedBuilds({
      version,
      dir: join(scratchDir("infinitary-source-no-tap-"), "builds"),
      fetchImpl: f.fetchImpl,
    });
    expect(await published.downloadFor({ system: "linux", chip: "x64", kind: "deb" })).toBeNull();
    expect(f.requests).not.toContain(BUILDS_URL);
  });
});
