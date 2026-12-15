import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { loadYamlFile, workflowString, workflowValue } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

type Step = { if?: string; run?: string; env?: Record<string, string> };
type Workflow = {
  on: {
    workflow_call: {
      inputs: { release_source?: { required?: boolean; type?: string; default?: string } };
    };
  };
  jobs: Record<string, { steps?: Step[] }>;
};

const BUILD = /^pnpm build$/;
const builds = ["linux-packages.yml", "windows.yml"].flatMap((file) => {
  const workflow = loadYamlFile(`.github/workflows/${file}`) as Workflow;
  const declared = workflow.on.workflow_call.inputs.release_source;
  return Object.entries(workflow.jobs)
    .filter(([, job]) => job.steps?.some((step) => BUILD.test(step.run?.trim() ?? "")))
    .map(([id, job]) => ({ id: `${file} ${id}`, steps: job.steps ?? [], declared }));
});

const FORK_SOURCE = '{"repository":"someone/fork","tap":null}';
const OWN_SOURCE = '{"repository":"infinitary-labs/infinitary-apps"}';

function copyFor(step: Step, release_source: string) {
  const contexts = { inputs: { release_source }, steps: { reuse: { outputs: {} } } };
  const dir = scratchDir("infinitary-release-source-input-");
  mkdirSync(join(dir, "packaging"));
  writeFileSync(join(dir, "packaging/release-source.json"), OWN_SOURCE);
  writeFileSync(join(dir, "fork.json"), FORK_SOURCE);
  if (workflowValue(step.if ?? "true", contexts)) {
    const env = Object.fromEntries(
      Object.entries(step.env ?? {}).map(([name, value]) => [
        name,
        workflowString(value, contexts),
      ]),
    );
    execFileSync("bash", ["-c", step.run ?? ""], { cwd: dir, env: hostEnv(env) });
  }
  return readFileSync(join(dir, "packaging/release-source.json"), "utf8");
}

describe("a caller's release source", () => {
  const copies = builds.map(({ id, steps, declared }) => {
    const writes = steps.findIndex((step) => step.env?.RELEASE_SOURCE);
    const built = steps.findIndex((step) => BUILD.test(step.run?.trim() ?? ""));
    return { id, step: steps[writes] as Step, writes, built, declared };
  });

  it("is copied in by each package build before it builds", () => {
    expect(copies.map(({ id }) => id)).toEqual([
      "linux-packages.yml build",
      "linux-packages.yml build-arm64",
      "windows.yml build",
    ]);
    for (const { id, step, writes, built, declared } of copies) {
      expect(declared, id).toMatchObject({ required: false, type: "string" });
      expect(writes, id).toBeGreaterThanOrEqual(0);
      expect(writes, id).toBeLessThan(built);
      expect(copyFor(step, "fork.json"), id).toBe(FORK_SOURCE);
    }
  });

  it("leaves each package build the source's own when the caller names none", () => {
    for (const { id, step, declared } of copies) {
      expect(copyFor(step, declared?.default ?? ""), id).toBe(OWN_SOURCE);
    }
  });
});
