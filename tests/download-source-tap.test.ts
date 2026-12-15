import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ACTIVE_MARK_FILE, ACTIVE_MARK_HEADER } from "../src/core/update/activeMark";
import { PACKAGE_TYPE_FILE } from "../src/core/update/linuxInstall";
import type { MacUpdateDriver } from "../src/core/update/macUpdates";
import {
  buildDownloadUrl,
  buildsUrlOf,
  buildUpdateTarget,
  INFINITARY_TAP,
  type TapNames,
} from "../src/core/update/updateChannels";
import { scratchDir } from "./helpers/scratchDirs";

const own = "https://github.com/someone/infinitary-fork/";
const namedTap: TapNames = { ...INFINITARY_TAP, repo: "someone/homebrew-tap" };
const version = "0.8.18";
const sha256 = "a".repeat(64);

async function buildWith(tap: string | null, activeMarks?: boolean) {
  vi.resetModules();
  vi.doMock("../packaging/release-source.json", () => ({
    default: {
      repository: "someone/infinitary-fork",
      downloadBase: `${own}releases/download/`,
      releasePage: `${own}releases`,
      tap,
      ...(activeMarks === undefined ? {} : { activeMarks }),
    },
  }));
  const { createUpdateChecker, createInstalledUpdateChecker } = await import(
    "../src/core/update/updateChecker"
  );
  const { PublishedBuilds } = await import("../src/core/devices/publishedBuilds");
  const { publicBuildsUrl } = await import("../src/core/update/releaseSource");
  return { createUpdateChecker, createInstalledUpdateChecker, PublishedBuilds, publicBuildsUrl };
}

function tapBuilds(names: TapNames) {
  const target = buildUpdateTarget(
    {
      version,
      assetName: `Infinitary-${version}-universal.zip`,
      sha256,
      sourceCommit: "affbc83e0b6ed93d40ca01e6d287823df02e7d39",
    },
    names,
  );
  const download = (asset: string) => ({ url: buildDownloadUrl(version, asset, names), sha256 });
  return {
    schemaVersion: 1,
    channels: {
      stable: {
        version,
        releaseUrl: target.releaseUrl,
        sourceCommit: target.sourceCommit,
        systems: {
          linux: { x64: { deb: download(`infinitary-${version}-linux-amd64.deb`) } },
          windows: { x64: { exe: download(`Infinitary-${version}-windows-x64-setup.exe`) } },
        },
      },
    },
  };
}

function fixture(ownServer: () => Response) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === buildsUrlOf(INFINITARY_TAP)) return Response.json(tapBuilds(INFINITARY_TAP));
    if (url === buildsUrlOf(namedTap)) return Response.json(tapBuilds(namedTap));
    if (url.startsWith(own)) return ownServer();
    return new Response("Not Found", { status: 404 });
  };
  return { requests, fetchImpl };
}
const unreachable = () => {
  throw new TypeError("fetch failed");
};
const missing = () => new Response("Not Found", { status: 404 });
const installations = [
  { linux: { chip: "x64", package: "deb" } as const },
  { windows: { chip: "x64" } },
];

describe("a build whose release source names no tap", () => {
  it("reads its builds file from its own releases' feeds release", async () => {
    const { publicBuildsUrl } = await buildWith(null);
    expect(publicBuildsUrl).toBe(`${own}releases/download/feeds/infinitary-builds.json`);
  });

  for (const [said, ownServer] of [
    ["cannot be reached", unreachable],
    ["has no builds file", missing],
  ] as const) {
    it(`offers no other source's build when its own server ${said}`, async () => {
      const { createUpdateChecker, publicBuildsUrl } = await buildWith(null);
      for (const where of installations) {
        const f = fixture(ownServer);
        const checker = createUpdateChecker({
          currentVersion: "0.1.30",
          channel: () => "stable",
          ...where,
          fetchImpl: f.fetchImpl,
        });
        const status = await checker.getStatus();
        expect(status).toMatchObject({ updateAvailable: false, latestVersion: null });
        expect(f.requests).toEqual([publicBuildsUrl]);
      }
    });
  }

  it("offers no build its own feed names on Infinitary's tap", async () => {
    const { createUpdateChecker, publicBuildsUrl } = await buildWith(null);
    for (const where of installations) {
      const f = fixture(() => Response.json(tapBuilds(INFINITARY_TAP)));
      const checker = createUpdateChecker({
        currentVersion: "0.1.30",
        channel: () => "stable",
        ...where,
        fetchImpl: f.fetchImpl,
      });
      const status = await checker.getStatus();
      expect(status).toMatchObject({ updateAvailable: false, latestVersion: null });
      expect(f.requests).toEqual([publicBuildsUrl]);
    }
  });

  it("sends a failed check's releases button to its own releases page", async () => {
    const { createUpdateChecker } = await buildWith(null);
    for (const where of installations) {
      const opened: string[] = [];
      const checker = createUpdateChecker({
        currentVersion: "0.1.30",
        channel: () => "stable",
        ...where,
        fetchImpl: fixture(() => new Response("Unavailable", { status: 503 })).fetchImpl,
        openExternal: (url) => {
          opened.push(url);
        },
      });
      expect(await checker.checkNow()).toMatchObject({ phase: "error" });
      await checker.openReleasePage();
      expect(opened).toEqual([`${own}releases`]);
    }
  });

  it("looks for a paired computer's package only in its own releases", async () => {
    const { PublishedBuilds } = await buildWith(null);
    const f = fixture(missing);
    const published = new PublishedBuilds({
      version,
      dir: join(scratchDir("infinitary-source-no-tap-"), "builds"),
      fetchImpl: f.fetchImpl,
    });
    expect(await published.downloadFor({ system: "linux", chip: "x64", kind: "deb" })).toBeNull();
    expect(f.requests).not.toEqual([]);
    expect(f.requests.filter((url) => !url.startsWith(own))).toEqual([]);
  });
});

describe("a build whose release source names its own tap", () => {
  it("offers that tap's build when its own server has no builds file", async () => {
    const { createUpdateChecker, publicBuildsUrl } = await buildWith(namedTap.repo);
    for (const where of installations) {
      const f = fixture(missing);
      const checker = createUpdateChecker({
        currentVersion: "0.1.30",
        channel: () => "stable",
        ...where,
        fetchImpl: f.fetchImpl,
      });
      const status = await checker.getStatus();
      expect(status).toMatchObject({ updateAvailable: true, latestVersion: version });
      expect(f.requests).toEqual([publicBuildsUrl, buildsUrlOf(namedTap)]);
    }
  });

  it("finds a paired computer's package on that tap when its own server has none", async () => {
    const { PublishedBuilds } = await buildWith(namedTap.repo);
    const f = fixture(missing);
    const published = new PublishedBuilds({
      version,
      dir: join(scratchDir("infinitary-source-named-tap-"), "builds"),
      fetchImpl: f.fetchImpl,
    });
    expect(
      await published.downloadFor({ system: "linux", chip: "x64", kind: "deb" }),
    ).toMatchObject({
      url: buildDownloadUrl(version, `infinitary-${version}-linux-amd64.deb`, namedTap),
      sha256,
    });
  });
});

describe("whether a build's installed copies send the active mark", () => {
  for (const [activeMarks, sent] of [
    [undefined, "day, month"],
    [false, null],
  ] as const) {
    it(`sends ${sent ?? "none"} when its release source says ${activeMarks}`, async () => {
      const { createInstalledUpdateChecker, publicBuildsUrl } = await buildWith(null, activeMarks);
      const resourcesDir = scratchDir("infinitary-source-marks-resources-");
      writeFileSync(join(resourcesDir, PACKAGE_TYPE_FILE), "deb");
      const linuxData = scratchDir("infinitary-source-marks-linux-");
      const linuxMarks: (string | null)[] = [];
      await createInstalledUpdateChecker({
        app: {
          version: "0.1.30",
          packaged: true,
          userDataDir: linuxData,
          platform: "linux",
          resourcesDir,
        },
        openExternal: () => {},
        env: {},
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
          if (String(url) === publicBuildsUrl)
            linuxMarks.push(new Headers(init?.headers).get(ACTIVE_MARK_HEADER));
          return Response.json({ schemaVersion: 1, channels: {} });
        }) as typeof fetch,
      }).checkNow();

      const macData = scratchDir("infinitary-source-marks-mac-");
      const macMarks: (string | null)[] = [];
      const driver: MacUpdateDriver = {
        installation: { kind: "direct" },
        check: async (_channel, mark) => {
          macMarks.push(mark?.value ?? null);
          mark?.answered();
          return null;
        },
        download: async () => {},
        install: async () => {},
      };
      await createInstalledUpdateChecker({
        app: { version: "0.1.30", packaged: true, userDataDir: macData },
        openExternal: () => {},
        env: {},
        macDriver: driver,
        fetchImpl: (async () => Response.json({})) as typeof fetch,
      }).checkNow();

      expect({ linux: linuxMarks, mac: macMarks }).toEqual({ linux: [sent], mac: [sent] });
      const kept = [linuxData, macData].map((dir) => readdirSync(dir).includes(ACTIVE_MARK_FILE));
      expect(kept).toEqual([sent !== null, sent !== null]);
    });
  }
});
