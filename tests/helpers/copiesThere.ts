import { CONTRACT_CHANGES } from "../../src/core/connection/contractChanges";
import { PlacedTasks } from "../../src/core/helper/placedTasks";
import type { WorkingCopies } from "../../src/core/helper/workingCopies";
import {
  type CopyingConversation,
  workingCopyOrder,
} from "../../src/core/helper/workingCopyOrders";
import { isWorkingCopyChannel, WorkingCopyHooks } from "../../src/core/hooks/workingCopyHooks";
import { appPathsFor } from "../../src/core/paths";
import { PlacedCopies, type PlacedCopiesOptions } from "../../src/core/placed/placedCopies";
import type { TaskRecord } from "../../src/core/storage/taskRecords";
import { NO_POLICY } from "../../src/shared/managedPolicy";
import type { WorkOrderChannel, WorkOrderRequest } from "../../src/shared/work";
import { scratchDir } from "./scratchDirs";

/** The computer that runs work, by the id the home's records name it with. */
export const THERE = "device-there";

/**
 * The home's real copies side for a computer that runs work
 * (`PlacedCopies.copiesOn`) over that computer's real working copies: each
 * order goes straight to the computer's own order handler
 * (`workingCopyOrder`), and each piece of a source file to its own
 * (`PlacedTasks.sourceFile`), where the product sends it over the connection, so
 * both ends' code runs and only the connection is left out, though a failure
 * arrives as the connection delivers one, as its words alone. `records`
 * stands in for the home's task records, read as `TaskService.get` reads
 * them; `changes` is what the computer's hello lists.
 */
export function copiesThere(options: {
  dataDir: string;
  copies: WorkingCopies;
  records?: (taskId: string) => Partial<TaskRecord> | undefined;
  changes?: readonly string[];
  inReach?: () => boolean;
  /** The organization's hooks on the computer that runs work; absent, it asks none. */
  hooks?: WorkingCopyHooks;
  /** The home's projects, whose clone a leftover's work comes into; absent, none. */
  projects?: readonly string[];
  /** Each line the home's feed takes that names no task's record; absent, none is kept. */
  broadcast?: (event: { type: string; text?: string; said?: unknown; taskId?: string }) => void;
  /**
   * The home's own side: the repository a task's work comes into, the
   * hooks it asks first, how it fetches its project's default branch and
   * each note the task's record takes. Absent, the home has no repository
   * and asks nothing.
   */
  home?: Pick<PlacedCopiesOptions, "askBeforeChange" | "refreshDefaultBranch"> & {
    repoDir: string;
    note?: (taskId: string, text: string, options: { data?: unknown }) => void;
  };
}): PlacedCopies {
  const tasks = new PlacedTasks(options.dataDir, options.copies.worktreesDir);
  const held = new Map<string, CopyingConversation>();
  const conversation = (task: string): CopyingConversation => {
    let found = held.get(task);
    if (!found) {
      found = {
        task,
        state: { turn: 0, seq: 0, kept: 0, closed: true },
        session: null,
        opening: null,
        orders: new Map(),
        copying: new Map(),
      };
      held.set(task, found);
    }
    return found;
  };
  const inReach = options.inReach ?? (() => true);
  return new PlacedCopies({
    tasks: {
      get: (taskId: string) => options.records?.(taskId),
      timeline: () => [],
      note: (taskId: string, text: string, noted: { data?: unknown }) =>
        options.home?.note?.(taskId, text, noted),
      placement: {
        recordHomeCopy: () => {},
        markWorkspaceRemoved: () => {},
        releasePlacement: () => {},
      },
    },
    devices: {
      inReach,
      version: () => ({ changes: options.changes ?? [...CONTRACT_CHANGES.names] }),
      ask: async (_deviceId: string, channel: WorkOrderChannel, args: unknown) => {
        if (!inReach()) throw new Error("That computer is out of reach, so nothing was sent.");
        if (channel === "inf:session:source-file")
          return tasks.sourceFile((args as WorkOrderRequest<"inf:session:source-file">)[0]);
        if (!isWorkingCopyChannel(channel))
          throw new Error(`${channel} is not a request this computer answers.`);
        return workingCopyOrder(
          {
            copies: options.copies,
            tasks,
            hold: conversation,
            remember: (conversation, orderId, answer) => conversation.orders.set(orderId, answer),
            busy: () => false,
            releaseConversation: async () => {},
            hooks:
              options.hooks ??
              new WorkingCopyHooks({ policy: () => NO_POLICY, platform: process.platform }),
          },
          channel,
          args,
        ).catch((caught: unknown) => {
          // A failure crosses the connection as its words alone (`Connection`'s result frame).
          throw new Error(caught instanceof Error ? caught.message : String(caught));
        });
      },
      takesCurrentWork: () => true,
    },
    paths: appPathsFor(scratchDir("infinitary-copies-there-home-")),
    homeRepo: async () => options.home?.repoDir,
    ...(options.home?.askBeforeChange ? { askBeforeChange: options.home.askBeforeChange } : {}),
    ...(options.home?.refreshDefaultBranch
      ? { refreshDefaultBranch: options.home.refreshDefaultBranch }
      : {}),
    projects: () => options.projects ?? [],
    deviceName: () => "Mac mini",
    projectName: () => undefined,
    broadcastEvent: (event: { type: string }) => options.broadcast?.(event),
    now: () => Date.now(),
    log: () => {},
    closeThere: async () => {},
    copyRecordThere: async () => {},
    heldThere: async () => options.copies.list(),
  } as never);
}
