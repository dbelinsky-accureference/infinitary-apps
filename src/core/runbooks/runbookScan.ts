import { basename } from "node:path";
import type { RunbookView } from "../../shared/runbooks";
import { checkRunbookFiles, readRunbookJson } from "./runbookFiles";
import { type FailedRunbook, failedRunbook, type RunbookEntry } from "./runbookSelection";

/** What one read of the runbook folders admitted: the runbooks, a row for each folder that cannot be read, and each id's failure. */
export type RunbookScan = {
  entries: RunbookEntry[];
  unreadable: RunbookView[];
  failed: Map<string, FailedRunbook>;
};

/**
 * Admits the added and personal `folders`, in that order, after the
 * `bundled` runbooks. The first folder found with an id holds it, read or
 * not: a later folder with that id is skipped, a readable one behind an
 * unreadable runbook with roles included, whose row could otherwise be
 * turned on while serving nothing and, once the first is repaired, hand
 * that choice to a runbook whose own row was never turned on. A readable
 * copy behind an unreadable runbook without roles still serves.
 */
export function admitRunbookFolders(
  bundled: readonly RunbookEntry[],
  folders: readonly { dir: string; source: FailedRunbook["source"] }[],
): RunbookScan {
  const entries = [...bundled];
  const unreadable: RunbookView[] = [];
  const failed = new Map<string, FailedRunbook>();
  const admitted = (id: string) => entries.some(({ manifest }) => manifest.id === id);
  for (const { dir, source } of folders) {
    let json: unknown;
    try {
      json = readRunbookJson(dir);
      const manifest = checkRunbookFiles(dir, json);
      // An added runbook is its record's, whose folder bears its id: files
      // changed to name another never borrow that one's grants or data.
      if (source === "installed" && manifest.id !== basename(dir))
        throw new Error("This runbook's files now name another runbook. Add it again.");
      if (!admitted(manifest.id) && !failed.get(manifest.id)?.roles)
        entries.push({ manifest, dir, source });
    } catch (error) {
      const reason =
        error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")
          ? "Check runbook.json: its fields could not be read."
          : error instanceof Error && !("code" in error)
            ? error.message
            : "Check that this folder and its runbook.json can be read.";
      const named = failedRunbook(json, dir, source, reason);
      if (!failed.has(named.id) && !admitted(named.id)) failed.set(named.id, named.book);
      unreadable.push({
        id: `unreadable:${dir}`,
        ...named.row,
        description: "This runbook is not available.",
        enabled: false,
        path: dir,
        source,
        error: reason,
      });
    }
  }
  return { entries, unreadable, failed };
}
