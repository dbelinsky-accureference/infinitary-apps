import { describe, expect, it } from "vitest";
import { releaseSourceFor } from "../src/core/update/releaseSource";
import { loadYamlFile, read } from "./helpers/releaseWorkflows";

type Job = { with?: Record<string, string> };
const jobs = (loadYamlFile(".github/workflows/fork-builds.yml") as { jobs: Record<string, Job> })
  .jobs;

describe("a fork's builds", () => {
  it("give both builds' packages the fork's own releases and no tap", () => {
    const given = ["linux", "windows"].map((id) => jobs[id]?.with?.release_source);
    expect(given).toEqual([
      "packaging/fork-release-source.json",
      "packaging/fork-release-source.json",
    ]);
    const source = JSON.parse(read(String(given[0])));
    // `repository` also names the tracker Send Feedback files on, and the fork has no issues.
    expect(source).toEqual({
      repository: "infinitary-labs/infinitary-apps",
      downloadBase: "https://github.com/dbelinsky-accureference/infinitary-apps/releases/download/",
      releasePage: "https://github.com/dbelinsky-accureference/infinitary-apps/releases",
      tap: null,
    });
    expect(
      releaseSourceFor(source.repository, source.downloadBase, source.releasePage, source.tap),
    ).toMatchObject({
      feedUrl:
        "https://github.com/dbelinsky-accureference/infinitary-apps/releases/download/feeds/",
      tapBuilds: null,
    });
  });
});
