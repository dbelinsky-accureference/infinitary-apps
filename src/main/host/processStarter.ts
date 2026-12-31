import { join } from "node:path";
import { hostPlatform } from "@core/platform";
import { startProcessesThrough } from "@core/processStarter/processStarter";
import { app } from "electron";
import { createProgramProcessSpawner } from "./programProcess";

/**
 * On Linux, where a start copies the starting process's memory map, the app's
 * programs are started by a small utility process (docs/architecture.md §17).
 * A Mac and Windows start a program without that copy, so they need none.
 */
export function startProcessStarter(mainDir: string): void {
  if (hostPlatform() !== "linux") return;
  void app.whenReady().then(() => {
    startProcessesThrough(
      // i18n-exempt: the utility process's name in the system's process list.
      createProgramProcessSpawner(join(mainDir, "starterProcess.js"), "Infinitary Starter"),
    );
  });
}
