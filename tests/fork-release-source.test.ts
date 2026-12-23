import { describe, expect, it } from "vitest";
import { renderUpdater } from "../packaging/linux/render-updater.mjs";
import { releaseSourceFor } from "../src/core/update/releaseSource";
import { loadYamlFile, read, workflowValue } from "./helpers/releaseWorkflows";

type Step = { name?: string; if?: string; env?: Record<string, string> };
type Job = { with?: Record<string, unknown>; steps?: Step[] };
type CalledWorkflow = {
  on: { workflow_call: { inputs: Record<string, { default?: unknown }> } };
  jobs: Record<string, Job>;
};
const { jobs } = loadYamlFile(".github/workflows/fork-builds.yml") as { jobs: Record<string, Job> };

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
      feedBase:
        "https://raw.githubusercontent.com/dbelinsky-accureference/infinitary-apps/fork-feed/",
      tap: null,
    });
    expect(
      releaseSourceFor(
        source.repository,
        source.downloadBase,
        source.releasePage,
        source.tap,
        source.feedBase,
      ),
    ).toMatchObject({
      feedUrl:
        "https://raw.githubusercontent.com/dbelinsky-accureference/infinitary-apps/fork-feed/feeds/",
      tapBuilds: null,
    });
  });

  // The fork's download base is a folder of its origin, which upstream's never is.
  it("give the Ubuntu package an updater that reads only below the fork's releases", () => {
    const template = read("packaging/linux/updater/infinitary-update");
    const render = (downloadBase: string) =>
      renderUpdater(template, { version: "0.8.21-alpha.7", downloadBase, installScript: "true" });
    const { downloadBase } = JSON.parse(read("packaging/fork-release-source.json"));
    expect(render(downloadBase)).toContain(`\nDOWNLOAD_BASE = "${downloadBase}"\n`);
    for (const refused of [
      downloadBase.replace("https:", "http:"),
      downloadBase.slice(0, -1),
      `${downloadBase}../`,
      `${downloadBase}?a=/`,
    ])
      expect(() => render(refused), refused).toThrow("is not an https origin or folder");
  });

  it("give both builds' packages the run's fork version, with no release's notes or diagnostics", () => {
    const version = "0.8.19-alpha.7";
    const contexts = {
      needs: { stable: { outputs: { version, trigger: "Branch push" } } },
      github: { sha: "0123456789abcdef0123456789abcdef01234567" },
    };
    const vars = {
      INFINITARY_UMAMI_HOST: "https://umami.example",
      INFINITARY_UMAMI_WEBSITE_ID: "00000000-0000-4000-8000-000000000000",
    };
    const called = {
      linux: { path: ".github/workflows/linux-packages.yml", builds: ["build", "build-arm64"] },
      windows: { path: ".github/workflows/windows.yml", builds: ["build"] },
    };
    for (const [caller, { path, builds }] of Object.entries(called)) {
      const workflow = loadYamlFile(path) as CalledWorkflow;
      const defaults = Object.entries(workflow.on.workflow_call.inputs).map(
        ([name, input]) => [name, input.default ?? ""] as const,
      );
      const given = Object.entries(jobs[caller]?.with ?? {}).map(
        ([name, value]) =>
          [
            name,
            String(value).includes("${{") ? workflowValue(String(value), contexts) : value,
          ] as const,
      );
      const inputs = Object.fromEntries([...defaults, ...given]);
      for (const build of builds) {
        const steps = workflow.jobs[build]?.steps ?? [];
        const env = (name: string) =>
          steps.flatMap((step) =>
            step.env?.[name] === undefined ? [] : [workflowValue(step.env[name], { inputs, vars })],
          );
        expect(env("RELEASE_VERSION")).toEqual([version]);
        expect(env("INFINITARY_RELEASE_VERSION")).toEqual([version]);
        expect(env("INFINITARY_UMAMI_HOST").filter(Boolean)).toEqual([]);
        expect(env("INFINITARY_UMAMI_WEBSITE_ID").filter(Boolean)).toEqual([]);
        const notes = steps.filter((step) => JSON.stringify(step).includes("release-notes"));
        expect(notes.length).toBeGreaterThan(0);
        const runs = (step: Step) =>
          step.if === undefined ||
          Boolean(
            workflowValue(step.if, {
              inputs,
              vars,
              steps: { catalog: { outcome: "skipped" } },
            }),
          );
        expect(notes.filter(runs).map((step) => `${path} ${build}: ${step.name}`)).toEqual([]);
      }
    }
  });
});
