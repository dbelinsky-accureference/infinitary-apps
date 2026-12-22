import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContributionProject } from "@shared/contributions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installedCopyGuard } from "../../../tests/helpers/hookGuard";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ForgeContributions } from "../forge/contributions";
import { appPathsFor } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { askCopyHooks } from "./copyHooks";
import { git } from "./git";
import { ProjectContributions } from "./projectContributions";
import { RepoRegistry } from "./repoRegistry";
import { WorkspaceService } from "./workspaceService";

/**
 * Issue #15, phase 1, clause 7: while this computer's policy requires hook
 * answers, the home asks its organization's hooks (`route`) before a live
 * task's recorded push route or its working copy's remotes change, as when
 * a project turns out to contribute through a fork after the task started.
 * A refusal records no route and leaves the copy's remotes as they were.
 * Real git, a real hook script at an absolute path.
 */

// Integration budget (docs/test-cohorts.md): real git for two projects and a
// working copy, and a real hook per change.
vi.setConfig({ testTimeout: 15_000 });

vi.mock("../utilityQos", async (original) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(original),
);

const REFUSAL = "The guard holds this task's push route today.";

const databases: ReturnType<typeof openInMemoryDatabase>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  vi.unstubAllEnvs();
});

/**
 * A project folder whose origin is the original project, which the signed-in
 * account can only contribute to through its fork, and a task started in it
 * before that route was read, saved with `saved` as its addresses.
 */
async function startedBeforeRoute(saved: boolean) {
  const root = scratchDir("infinitary-contribution-hooks-");
  const gitConfig = join(root, "gitconfig");
  writeFileSync(gitConfig, "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  const upstreamDir = join(root, "upstream.git");
  const forkDir = join(root, "fork.git");
  const seed = join(root, "seed");
  await git(root, ["init", "--bare", "--quiet", "--initial-branch=main", upstreamDir]);
  await git(root, ["clone", "--quiet", upstreamDir, seed]);
  writeFileSync(join(seed, "README.md"), "Original example\n");
  await git(seed, ["add", "README.md"]);
  await git(seed, [
    "-c",
    "user.name=Example contributor",
    "-c",
    "user.email=contributor@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "docs: start the example",
  ]);
  await git(seed, ["push", "--quiet", "origin", "main"]);
  await git(root, ["clone", "--bare", "--quiet", upstreamDir, forkDir]);
  const folder = join(root, "checkout");
  await git(root, ["clone", "--quiet", upstreamDir, folder]);
  const upstream: ContributionProject = {
    id: 1,
    fullName: "examples/project",
    origin: "https://github.com/examples/project.git",
  };
  const fork: ContributionProject = {
    id: 2,
    fullName: "contributor/project",
    origin: "https://github.com/contributor/project.git",
  };
  await git(folder, ["config", `url.${upstreamDir}.insteadOf`, upstream.origin]);
  await git(folder, ["config", `url.${forkDir}.insteadOf`, fork.origin]);
  await git(folder, ["remote", "set-url", "origin", upstream.origin]);

  const paths = appPathsFor(join(root, "home"));
  mkdirSync(paths.fleetDir, { recursive: true });
  const db = openInMemoryDatabase();
  databases.push(db);
  const repos = new RepoRegistry(db, paths.fleetDir);
  const { repo } = await repos.setup({ kind: "adopt", path: folder });
  const tasks = new TaskService({ db, strict: true });
  const started = await new WorkspaceService(paths, { pool: false }).createTaskWorktree(
    "started-before-route",
    folder,
    undefined,
    saved ? { origin: upstream.origin, pushOrigin: upstream.origin } : undefined,
  );
  seedTask(tasks, {
    id: started.taskId,
    title: "Contribute an example",
    repoId: repo.id,
    repoDir: folder,
    worktreeDir: started.cwd,
    branch: started.branch,
    status: "idle",
  });
  if (saved)
    tasks.delivery.recordChangeEvidence(started.taskId, {
      publicationOrigin: upstream.origin,
      publicationPushOrigin: upstream.origin,
    });

  const guard = installedCopyGuard(REFUSAL, { refusing: true });
  const operations: ForgeContributions = {
    inspect: async () => ({ project: upstream, canPush: false, owned: false }),
    findFork: async () => fork,
    createFork: async () => fork,
  };
  const contributions = new ProjectContributions({
    repos,
    tasks,
    broadcastEvent: () => {},
    forgeFor: () => ({ contributions: operations, defaultBranch: async () => "main" }),
    raise: () => {},
    withdraw: () => {},
    note: () => {},
    askBeforeChange: (change) => askCopyHooks(guard.copyHooks, change),
  });
  /** The working copy's git settings for its branch and its own remote. */
  const remotes = () =>
    git(started.cwd, ["config", "--get-regexp", `^(branch\\.${started.branch}|remote)\\.`]);
  return { repos, repo, tasks, started, upstream, fork, guard, contributions, remotes };
}

describe("a live task's push route while hook answers are required", () => {
  it("rebinds a task saved with the original's address to the fork only once the hook answers", async () => {
    const t = await startedBeforeRoute(true);
    await t.contributions.discover(t.repo.id);
    expect(t.guard.calls()).toEqual([]);
    const remotesBefore = await t.remotes();

    await expect(t.contributions.prepareTask(t.started.taskId, t.tasks)).rejects.toThrow(REFUSAL);
    expect(t.tasks.get(t.started.taskId)?.delivery?.contribution).toBeUndefined();
    expect(t.tasks.get(t.started.taskId)?.delivery?.publicationPushOrigin).toBe(t.upstream.origin);
    expect(await t.remotes()).toBe(remotesBefore);

    t.guard.refuse(false);
    expect(await t.contributions.prepareTask(t.started.taskId, t.tasks)).toBeUndefined();
    expect(t.tasks.get(t.started.taskId)?.delivery).toMatchObject({
      contribution: { destination: "upstream", fork: t.fork },
      publicationPushOrigin: t.fork.origin,
    });
    expect(await t.remotes()).toContain(t.fork.origin);

    const route = {
      operation: "route",
      task: t.started.taskId,
      repository: t.upstream.origin,
      branch: t.started.branch,
    };
    expect(t.guard.calls().map((call) => call.tool_input)).toEqual([route, route]);
  });

  it("saves the project's fork route and the task's route to it only once the hook answers", async () => {
    const t = await startedBeforeRoute(false);
    const remotesBefore = await t.remotes();

    await expect(t.contributions.prepareTask(t.started.taskId, t.tasks)).rejects.toThrow(REFUSAL);
    expect(t.repos.get(t.repo.id)?.contribution).toBeUndefined();
    expect(t.tasks.get(t.started.taskId)?.delivery).toBeNull();
    expect(await t.remotes()).toBe(remotesBefore);

    t.guard.refuse(false);
    expect(await t.contributions.prepareTask(t.started.taskId, t.tasks)).toBeUndefined();
    expect(t.repos.get(t.repo.id)?.contribution).toMatchObject({
      destination: "upstream",
      fork: t.fork,
    });
    expect(t.tasks.get(t.started.taskId)?.delivery).toMatchObject({
      publicationOrigin: t.upstream.origin,
      publicationPushOrigin: t.fork.origin,
    });

    const route = {
      operation: "route",
      task: t.started.taskId,
      repository: t.upstream.origin,
      branch: t.started.branch,
    };
    expect(t.guard.calls().map((call) => call.tool_input)).toEqual([route, route]);
  });
});
