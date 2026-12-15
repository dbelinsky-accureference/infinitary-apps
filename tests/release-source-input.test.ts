import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadYamlFile, workflowValue } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

type Step = { if?: string; run?: string; env?: Record<string, string> };
type Job = { steps?: Step[] };
const jobsOf = (file: string) =>
  (loadYamlFile(`.github/workflows/${file}`) as { jobs: Record<string, Job> }).jobs;

const BUILD = /^pnpm build$/;
const builds = [
  ...Object.entries(jobsOf("linux-packages.yml")).map(([id, job]) => ({ id, job })),
  ...Object.entries(jobsOf("windows.yml")).map(([id, job]) => ({ id: `windows ${id}`, job })),
].filter(({ job }) => job.steps?.some((step) => BUILD.test(step.run?.trim() ?? "")));

const forkSource = (repository: string) =>
  JSON.stringify({
    repository,
    downloadBase: `https://github.com/${repository}/releases/download/`,
    releasePage: `https://github.com/${repository}/releases`,
    tap: null,
  });

describe("a caller's release source", () => {
  it("is what each package build carries when given, and the source's own when not", () => {
    expect(builds.map(({ id }) => id)).toEqual(["build", "build-arm64", "windows build"]);
    for (const { id, job } of builds) {
      const steps = job.steps ?? [];
      const writes = steps.findIndex((step) => step.env?.RELEASE_SOURCE);
      const built = steps.findIndex((step) => BUILD.test(step.run?.trim() ?? ""));
      expect(writes, id).toBeGreaterThanOrEqual(0);
      expect(writes, id).toBeLessThan(built);
      const step = steps[writes] as Step;
      const given = (release_source: string) => ({
        inputs: { release_source },
        steps: { reuse: { outputs: {} } },
      });
      expect(workflowValue(step.if ?? "true", given("")), id).toBeFalsy();
      expect(workflowValue(step.if ?? "true", given("fork.json")), id).toBeTruthy();
      const env = Object.fromEntries(
        Object.entries(step.env ?? {}).map(([name, value]) => [
          name,
          String(workflowValue(value, given("fork.json"))),
        ]),
      );

      const dir = scratchDir("infinitary-release-source-input-");
      mkdirSync(join(dir, "packaging"));
      const fork = forkSource("someone/fork");
      writeFileSync(join(dir, "fork.json"), fork);
      execFileSync("bash", ["-c", step.run ?? ""], { cwd: dir, env: { ...process.env, ...env } });
      expect(readFileSync(join(dir, "packaging/release-source.json"), "utf8"), id).toBe(fork);
    }
  });
});
