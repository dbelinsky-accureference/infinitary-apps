import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  processStarter,
  STARTER_PARENT_FILE,
  STARTER_PARENT_MARKER,
} from "./scenarios/processStarter";

/**
 * On Linux the app's own small process starts the programs routed to it, so
 * those starts do not hold the window's main thread for a copy of the app
 * (docs/architecture.md §17, "Starting programs on Linux").
 */
test.skip(process.platform !== "linux", "a Mac and Windows start programs without that copy");

/** Whether a process is still running; one that ended and waits to be reaped is not. */
function running(pid: number): boolean {
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

test("a crewmate's shell is started by the app's starter process, which is replaced when it dies", async () => {
  const app = await launchApp({ scenarios: [processStarter], withMockProvider: true });
  try {
    const starter = () =>
      app.app.evaluate(
        ({ app }) =>
          app.getAppMetrics().find((metric) => metric.name === "Infinitary Starter")?.pid ?? 0,
      );
    await expect.poll(starter).toBeGreaterThan(0);
    const commission = async (words: string) => {
      const input = promptInput(app.page);
      await input.fill(`${SPAWN_PROMPT_MARKER} ${words}`);
      await input.press("Enter");
    };
    /** What each crew shell wrote: the process that started it, and its own number. */
    const shells = () =>
      readSavedData(app.userDataDir, (db) =>
        (
          db.prepare("SELECT worktree_dir AS dir FROM tasks WHERE worktree_dir <> ''").all() as {
            dir: string;
          }[]
        ).flatMap(({ dir }) => {
          try {
            const [parent, shell] = readFileSync(join(dir, STARTER_PARENT_FILE), "utf8")
              .split(" ")
              .map(Number);
            return parent && shell ? [{ parent, shell }] : [];
          } catch {
            return [];
          }
        }),
      );

    await commission(STARTER_PARENT_MARKER);
    await expect.poll(() => shells().length, { timeout: 60_000 }).toBe(1);
    const [first] = shells();
    if (!first) throw new Error("no crew shell");
    const died = await starter();
    expect(first.parent).toBe(died);

    // The shell it ran is stopped, with nothing left to read or end it.
    process.kill(died, "SIGKILL");
    await expect.poll(() => running(first.shell), { timeout: 30_000 }).toBe(false);

    // The next start launches another, and the app's starts go on.
    await commission(`${STARTER_PARENT_MARKER} again`);
    await expect.poll(() => shells().length, { timeout: 60_000 }).toBe(2);
    await expect.poll(starter).toBeGreaterThan(0);
    expect(await starter()).not.toBe(died);
  } finally {
    await app.close();
  }
});
