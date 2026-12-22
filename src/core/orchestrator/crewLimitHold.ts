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

// Another user on this computer runs on this one.
const entryOf = (core: CrewCore, device: string | null) =>
  device === null || device === LOCAL_MACHINE_ID || core.options.onThisMac?.(device)
    ? null
    : device;

/** The crewmates of `active` that hold a seat in the start's own pool, on any computer. */
const seated = (active: readonly TaskRecord[], record: TaskRecord): TaskRecord[] =>
  active.filter(
    (other) => other.id !== record.id && runs(other) && reviews(other) === reviews(record),
  );

/**
 * Asks the start's computer, and each other one with a crewmate of its pool,
 * which hardware it is where that is not known yet, so `crewLimitWait` counts
 * two users of one computer together whoever chose them. Its own is asked for
 * with no other seat taken too: a start on the same computer under another
 * user can take one before this start is counted. A crewmate can go back to
 * work while an answer is awaited, so the computers are listed again until
 * each has been asked; one that cannot say is asked once.
 */
export async function readCrewHardware(
  core: CrewCore,
  record: TaskRecord,
  computer: string | null,
): Promise<void> {
  const here = entryOf(core, computer);
  const limit = core.options.crewLimit?.() ?? NO_CREW_LIMIT;
  if (here === null || limit[reviews(record) ? "reviews" : "builders"] === null) return;
  const asked = new Set<string>();
  for (;;) {
    const others = seated(core.options.tasks.listActive(), record).flatMap(
      (other) => entryOf(core, other.deviceId ?? null) ?? [],
    );
    const unasked = new Set([here, ...others].filter((device) => !asked.has(device)));
    if (unasked.size === 0) return;
    await core.options.automaticPlacement?.readHardware?.([...unasked]);
    for (const device of unasked) asked.add(device);
  }
}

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
  let onComputer = limit[pool];
  if (onComputer === "automatic") {
    const memory = core.options.memoryOf?.(entryOf(core, computer));
    onComputer = memory === undefined ? null : automaticCrewLimit(memory)[pool];
  }
  const inProject = review ? undefined : limit.projects?.[record.projectId];
  if (onComputer === null && inProject === undefined) return undefined;
  const active = core.options.tasks.listActive();
  // A computer is its hardware, which every user of it shares: the identity it
  // last told placement, else the one saved with an Automatic choice that
  // compared it, and else a device's own entry.
  const identities = new Map<string, string>();
  for (const task of [...active, core.options.tasks.get(record.id)]) {
    const snapshot = task?.placement?.snapshot;
    for (const { computerId, physicalComputerId } of snapshot
      ? [...snapshot.candidates, snapshot]
      : [])
      if (physicalComputerId) identities.set(computerId ?? LOCAL_MACHINE_ID, physicalComputerId);
  }
  const hardware = (device: string | null) => {
    const entry = entryOf(core, device) ?? LOCAL_MACHINE_ID;
    return core.options.automaticPlacement?.hardwareOf?.(entry) ?? identities.get(entry) ?? entry;
  };
  const machine = hardware(computer);
  let here = 0;
  let project = 0;
  for (const other of seated(active, record)) {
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
  // Its project may have changed while it routed.
  const wait = crewLimitWait(core, core.options.tasks.get(taskId) ?? before, computer);
  if (!wait) return false;
  holdStart(core, taskId, before, ignoreAsk, wait);
  return true;
}
