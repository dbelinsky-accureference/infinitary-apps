import { describe, expect, it } from "vitest";
import { releaseSourceFor } from "../src/core/update/releaseSource";
import { loadYamlFile, read } from "./helpers/releaseWorkflows";

type Job = { uses?: string; with?: Record<string, string> };
const jobs = (loadYamlFile(".github/workflows/fork-builds.yml") as { jobs: Record<string, Job> })
  .jobs;

describe("a fork's builds", () => {
  it("give both builds' packages the fork's own release source and no tap", () => {
    const given = ["linux", "windows"].map((id) => jobs[id]?.with?.release_source);
    expect(given).toEqual([
      "packaging/fork-release-source.json",
      "packaging/fork-release-source.json",
    ]);
    const { repository, downloadBase, releasePage, tap } = JSON.parse(read(String(given[0])));
    expect(releaseSourceFor(repository, downloadBase, releasePage, tap)).toMatchObject({
      feedUrl: `https://github.com/${repository}/releases/download/feeds/`,
      releasesUrl: `https://github.com/${repository}/releases`,
      tapBuilds: null,
    });
  });
});
