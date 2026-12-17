import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedProject } from "../../../src/core/workspace/seedProject";
import type { HomeRead } from "../browserFreshHome";

type Input = { project: { name: string; key: string } };

/** The window sends no read with arguments for this home. */
export const asked: HomeRead[] = [];

/**
 * A project whose changes open pull requests on GitHub, as one added from
 * its address is saved, that never chose a merge method.
 */
export default function seed(userDataDir: string, { project }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    seedProject(db, {
      id: `repo-${project.name}`,
      name: project.name,
      path: join(userDataDir, project.name),
      setupKind: "clone",
      origin: `https://github.com/acme/${project.name}.git`,
      delivery: "direct-pr",
      runsOn: null,
      addedAt: Date.now(),
      key: project.key,
    });
  } finally {
    db.close();
  }
}
