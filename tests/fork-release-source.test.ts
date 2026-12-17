import { describe, expect, it } from "vitest";
import { releaseSourceFor } from "../src/core/update/releaseSource";
import { loadYamlFile, read, workflowValue } from "./helpers/releaseWorkflows";

type Step = { name?: string; if?: string; env?: Record<string, string> };
type Job = { with?: Record<string, string>; steps?: Step[] };
const jobsOf = (path: string) => (loadYamlFile(path) as { jobs: Record<string, Job> }).jobs;
const jobs = jobsOf(".github/workflows/fork-builds.yml");

describe("a fork's builds", () => {
  it("give both builds' packages the fork's own releases and no tap", () => {
    const given = ["linux", "windows"].map((id) => jobs[id]?.with?.release_source);
    expect(given).toEqual([
      "packaging/fork-release-source.json",
      "packaging/fork-release-source.json",
    ]);
    const source = JSON.parse(read(String(given[0])));
    expect(source).toEqual({
      repository: "dbelinsky-accureference/infinitary-apps",
      downloadBase: "https://github.com/dbelinsky-accureference/infinitary-apps/releases/download/",
      releasePage: "https://github.com/dbelinsky-accureference/infinitary-apps/releases",
      tap: null,
      activeMarks: false,
    });
    expect(
      releaseSourceFor(source.repository, source.downloadBase, source.releasePage, source.tap),
    ).toMatchObject({
      feedUrl:
        "https://github.com/dbelinsky-accureference/infinitary-apps/releases/download/feeds/",
      tapBuilds: null,
    });
  });

  it("give both builds' packages the run's fork version, with no release's notes or diagnostics", () => {
    const version = "0.8.19-alpha.7";
    const needs = { stable: { outputs: { version } } };
    const given = ["linux", "windows"].map((id) =>
      workflowValue(String(jobs[id]?.with?.package_version), { needs }),
    );
    expect(given).toEqual([version, version]);

    const inputs = { version: "", package_version: version };
    const vars = { INFINITARY_UMAMI_HOST: "https://umami.example" };
    const builds = [
      ...["build", "build-arm64"].map((id) => jobsOf(".github/workflows/linux-packages.yml")[id]),
      jobsOf(".github/workflows/windows.yml").build,
    ];
    for (const build of builds) {
      const steps = build?.steps ?? [];
      const env = (name: string) =>
        steps.flatMap((step) =>
          step.env?.[name] === undefined ? [] : [workflowValue(step.env[name], { inputs, vars })],
        );
      expect(env("RELEASE_VERSION")).toEqual([version]);
      expect(env("INFINITARY_RELEASE_VERSION")).toEqual([version]);
      expect(env("INFINITARY_UMAMI_HOST").filter(Boolean)).toEqual([]);
      const notes = steps.filter((step) => JSON.stringify(step).includes("release-notes"));
      expect(notes.length).toBeGreaterThan(0);
      const runs = (step: Step) =>
        step.if === undefined || Boolean(workflowValue(step.if, { inputs, vars }));
      expect(notes.filter(runs).map((step) => step.name)).toEqual([]);
    }
  });
});
