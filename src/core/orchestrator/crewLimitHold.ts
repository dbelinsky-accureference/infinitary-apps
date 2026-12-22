import { automaticCrewLimit, NO_CREW_LIMIT } from "@shared/crewLimit";
import {
  type PlacementWait,
  placementCrewLimitWait,
  placementProjectCrewLimitWait,
} from "@shared/placement";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewCore } from "./crewCore";
import { holdStart } from "./sourceHomeHold";

/** A review, repair assessments and plan critiques included, takes a seat in the reviews' own pool. */
const reviews = (record: TaskRecord): boolean => record.shape?.kind === "review";

/** Only a crewmate at work holds a seat: one idle at its prompt or interrupted holds none. */
const runs = (record: TaskRecord): boolean =>
  record.kind === "work" && (record.activity === "starting" || record.activity === "running");

/**
 * The wait a start takes while its pool is full (docs/task-graph.md, "A
 * limit on running crewmates"): the crewmates of its pool already running on
 * `computer` (null or `LOCAL_MACHINE_ID` for this one) reach the app's limit,
 * or a builder's project already runs its own limit on every computer
 * together. Reviews and builders are counted apart, and a project's limit
 * counts only its builders.
 */
export function crewLimitWait(
  core: CrewCore,
  record: TaskRecord,
  computer: string | null,
): PlacementWait | undefined {
  const review = reviews(record);
  const limit = core.options.crewLimit?.() ?? NO_CREW_LIMIT;
  const pool = review ? "reviews" : "builders";
  // Another user on this computer runs on this one.
  const entryOf = (device: string | null) =>
    device === null || device === LOCAL_MACHINE_ID || core.options.onThisMac?.(device)
      ? null
      : device;
  let onComputer = limit[pool];
  if (onComputer === "automatic") {
    const memory = core.options.memoryOf?.(entryOf(computer));
    onComputer = memory === undefined ? null : automaticCrewLimit(memory)[pool];
  }
  const inProject = review ? undefined : limit.projects?.[record.projectId];
  if (onComputer === null && inProject === undefined) return undefined;
  const active = core.options.tasks.listActive();
  // A computer is its hardware, which every user of it shares: the identity
  // placement read there and saved with each Automatic choice, and else a
  // device's own entry.
  const identities = new Map<string, string>();
  for (const task of [...active, core.options.tasks.get(record.id)]) {
    const snapshot = task?.placement?.snapshot;
    if (snapshot)
      identities.set(snapshot.computerId ?? LOCAL_MACHINE_ID, snapshot.physicalComputerId);
  }
  const hardware = (device: string | null) => {
    const entry = entryOf(device) ?? LOCAL_MACHINE_ID;
    return identities.get(entry) ?? entry;
  };
  const machine = hardware(computer);
  let here = 0;
  let project = 0;
  for (const other of active) {
    if (other.id === record.id || !runs(other) || reviews(other) !== review) continue;
    if (hardware(other.deviceId ?? null) === machine) here += 1;
    if (other.projectId === record.projectId) project += 1;
  }
  if (onComputer !== null && here >= onComputer) {
    // Named, never "this computer": the record is read on every device.
    const name =
      computer === null || computer === LOCAL_MACHINE_ID
        ? (core.options.homeName?.() ?? null)
        : (core.options.machines?.nameOf(computer) ?? computer);
    return placementCrewLimitWait(pool, onComputer, name);
  }
  if (inProject !== undefined && project >= inProject) {
    const name = core.options.repos.liveProject(record.projectId)?.name ?? record.projectId;
    return placementProjectCrewLimitWait(inProject, name);
  }
  return undefined;
}

export class CrewFull extends Error {
  constructor(readonly wait: PlacementWait) {
    super(wait.words);
  }
}

export function stopForCrewLimit(core: CrewCore, record: TaskRecord, computer: string): void {
  const wait = crewLimitWait(core, record, computer);
  if (wait) throw new CrewFull(wait);
}

/**
 * A start whose pool is full goes back in line with a saved wait, never a
 * failure, and the ready sweep starts it once a crewmate of that pool stops
 * running. Start now does not pass it: the limit is the captain's own, not
 * a model's ask.
 */
export function heldForCrewLimit(
  core: CrewCore,
  taskId: string,
  before: TaskRecord,
  ignoreAsk: boolean,
  computer: string | null,
): boolean {
  const wait = crewLimitWait(core, before, computer);
  if (!wait) return false;
  holdStart(core, taskId, before, ignoreAsk, wait);
  return true;
}
