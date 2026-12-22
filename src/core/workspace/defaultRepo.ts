import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { APP_GIT_EMAIL, APP_GIT_NAME, git } from "./git";

/**
 * Whether `dir` holds a repository with its first commit: an earlier launch
 * can stop between `git init` and that commit (INF-3307), and a `.git` with
 * no commit has nothing a task's branch can start from.
 */
export async function hasFirstCommit(dir: string): Promise<boolean> {
  if (!existsSync(join(dir, ".git"))) return false;
  return git(dir, ["rev-parse", "--verify", "HEAD^{commit}"]).then(
    () => true,
    () => false,
  );
}

/**
 * Makes the default repository at `dir` with its first commit, `message`.
 * Each step is safe to run again, so it also finishes a half-made one.
 */
export async function initDefaultRepo(dir: string, message: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  await git(dir, ["init", "--initial-branch=main"]);
  await git(dir, ["config", "user.name", APP_GIT_NAME]);
  await git(dir, ["config", "user.email", APP_GIT_EMAIL]);
  await writeFile(
    join(dir, "README.md"),
    "# Infinitary workspace\n\nThe app-managed default workspace. Tasks not tied to a registered repo run here, one git worktree per task.\n",
  );
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-m", message]);
  return dir;
}
