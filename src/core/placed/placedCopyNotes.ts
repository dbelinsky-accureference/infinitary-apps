import { said, saidLine } from "@shared/i18n/said";
import { noteKeptByHooks, noteNotBroughtByHooks } from "../computers/copyClose";
import { WorkingCopyRefused } from "../hooks/workingCopyHooks";
import { defaultTaskBranch } from "../workspace/taskBranches";
import type { PlacedCopiesOptions } from "./placedCopies";

/**
 * What the feed says once about a task's working copy on a computer that
 * runs work while it stays there: kept at its close, or held there by the
 * organization's hooks (docs/hooks.md, "Working-copy calls").
 */
export class PlacedCopyNotes {
  /** Closed tasks whose copy the feed said stays there because its save failed. */
  private readonly kept = new Set<string>();
  /**
   * Tasks whose copy the feed said the hooks keep there. Apart from `kept`,
   * so a save that failed first does not hide a later refusal's words.
   */
  private readonly keptByHooksSaid = new Set<string>();
  /** Tasks whose work the hooks last refused to bring here, until a bring goes through. */
  private readonly notBrought = new Set<string>();
  /** Leftover working copies the feed said the hooks keep there, by computer and task. */
  private readonly leftoversKept = new Set<string>();

  constructor(
    private readonly options: Pick<
      PlacedCopiesOptions,
      "tasks" | "broadcastEvent" | "deviceName" | "log"
    >,
  ) {}

  /** Whether the feed already said a closed task's copy stays there. */
  keptSaid(taskId: string): boolean {
    return this.kept.has(taskId);
  }

  /** The feed said a closed task's copy stays there, so it is not said again. */
  markKeptSaid(taskId: string): void {
    this.kept.add(taskId);
  }

  /** A copy the hooks refused to retire stays as it was, and the feed says so once with their words. */
  keptByHooks(taskId: string, refused: WorkingCopyRefused): void {
    if (!this.keptByHooksSaid.has(taskId)) {
      this.keptByHooksSaid.add(taskId);
      noteKeptByHooks(this.options.tasks, taskId, refused);
    }
    // i18n-exempt: the developer log
    this.options.log(`kept ${taskId}'s working copy there: ${refused.message}`);
  }

  /** Work the hooks refused to bring here stays there, and the feed says so once until a bring goes through. */
  notBroughtByHooks(taskId: string, caught: unknown): void {
    if (!(caught instanceof WorkingCopyRefused) || this.notBrought.has(taskId)) return;
    this.notBrought.add(taskId);
    noteNotBroughtByHooks(this.options.tasks, taskId, caught);
  }

  /** A bring went through, so a later refusal is said again. */
  broughtHome(taskId: string): void {
    this.notBrought.delete(taskId);
  }

  /**
   * A leftover copy the organization's hooks refused to clean up stays with
   * its work, and the feed says so once with the hooks' words; the next
   * contact tries again. It names the copy as `PlacedCopies.sayLeftover` does.
   */
  leftoverRefused(
    deviceId: string,
    taskId: string,
    branch: string | null | undefined,
    refused: WorkingCopyRefused,
  ): void {
    const key = `${deviceId}:${taskId}`;
    if (this.leftoversKept.has(key)) return;
    this.leftoversKept.add(key);
    this.options.broadcastEvent({
      type: "firstmate_note",
      ...saidLine(
        said("feedComputerLeftoverHooksRefused", {
          name: this.options.deviceName(deviceId),
          branch: this.options.tasks.get(taskId)?.branch || branch || defaultTaskBranch(taskId),
          words: refused.words,
        }),
      ),
      taskId,
    });
  }
}
