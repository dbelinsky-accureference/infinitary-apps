import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { setup } from "./crewHarness";
import { scratchDir } from "./scratchDirs";

/** What a saved Pi transcript holds before a handoff, so a test can see the file stay as it was. */
export const EARLIER_TRANSCRIPT = '{"type":"session","id":"s1"}\n';

/** A transcript on disk, as Pi keeps one, so a restart can name it. */
export function savedTranscript(name: string): string {
  const path = join(scratchDir("infinitary-handoff-"), `${name}.jsonl`);
  writeFileSync(path, EARLIER_TRANSCRIPT);
  return path;
}

/** The fresh_conversation crew tool as the task's newest conversation holds it. */
export function freshConversation(env: ReturnType<typeof setup>, taskId: string) {
  const tool = env.sessionSpecs
    .findLast((spec) => spec.owner === taskId)
    ?.tools.find((each) => each.name === "fresh_conversation");
  if (!tool) throw new Error("the conversation holds no fresh_conversation");
  return async (note: string) => (await tool.run({ note }, new AbortController().signal)).text;
}
