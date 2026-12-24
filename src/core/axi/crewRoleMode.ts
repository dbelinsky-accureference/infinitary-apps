import { AsyncLocalStorage } from "node:async_hooks";

const mode = new AsyncLocalStorage<boolean>();

/** Runs `work` for a conversation a crew role serves, or for one it does not (`crewWords`). */
export function withCrewRole<T>(role: boolean, work: () => T): T {
  return mode.run(role, work);
}

export function crewRoleServes(): boolean {
  return mode.getStore() === true;
}
