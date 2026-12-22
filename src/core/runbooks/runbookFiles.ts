import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  crewSectionsOf,
  type RunbookManifest,
  type RunbookView,
  runbookManifestSchema,
} from "../../shared/runbooks";
import { findUnknownAppToolPlaceholders } from "../axi/appToolWords";
import { readCardSections } from "./cardSections";
import { readReaderOffers } from "./readerOffers";
import { checkRoles } from "./runbookRoles";
import { type FailedRunbook, failedRunbook, type RunbookEntry } from "./runbookSelection";

/** A declared path names a real child, never an absolute path or an escape. */
export function runbookPath(root: string, file: string): string {
  const path = resolve(root, file);
  const rel = relative(resolve(root), path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || resolve(file) === file)
    throw new Error("Runbook files must stay inside their folder.");
  return path;
}

/**
 * A declared guidance file's path (`runbookPath`), refused when it is or
 * holds a panel's source folder, which only the panel service reads.
 * Admission and every later read of a role share it.
 */
export function runbookReference(
  root: string,
  manifest: Pick<RunbookManifest, "panels">,
): (file: string) => string {
  const panels = (manifest.panels ?? []).map((file) => runbookPath(root, file));
  return (file) => {
    const path = runbookPath(root, file);
    if (
      panels.some(
        (panel) =>
          path === panel || path.startsWith(`${panel}${sep}`) || panel.startsWith(`${path}${sep}`),
      )
    )
      throw new Error("Runbook guidance and skills cannot include a panel's source folder.");
    return path;
  };
}

const GUIDANCE_FILES = new Set([
  ".md",
  ".txt",
  ".json",
  ".html",
  ".css",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
]);

/**
 * A runbook folder's manifest as JSON, read only once the folder and its
 * `runbook.json` pass as plain, so a scan that cannot admit the runbook
 * reads its name and roles from no other file.
 */
export function readRunbookJson(root: string): unknown {
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink())
    throw new Error("A runbook must be a plain folder.");
  if (
    !lstatSync(join(root, "runbook.json")).isFile() ||
    lstatSync(join(root, "runbook.json")).isSymbolicLink()
  )
    throw new Error("A runbook manifest must be a plain file.");
  return JSON.parse(readFileSync(join(root, "runbook.json"), "utf8"));
}

/** Admission and every subsequent read share the guidance-only boundary. A panel folder holds
 * panel source, which the panel service checks and compiles as an added panel's while the runbook
 * is on (docs/runbooks.md, "Panels"). `json` is the folder's manifest as `readRunbookJson` read it. */
export function checkRunbookFiles(
  root: string,
  json: unknown = readRunbookJson(root),
): RunbookManifest & { author: string; version: string } {
  const manifest = runbookManifestSchema.parse(json);
  if (!manifest.author || !manifest.version)
    throw new Error("An added runbook must name its author and version.");
  const panels = (manifest.panels ?? []).map((file) => runbookPath(root, file));
  for (const panel of panels) {
    if (!lstatSync(panel).isDirectory()) throw new Error("A runbook's panel must be a folder.");
  }
  const inPanel = (path: string) =>
    panels.some((panel) => path === panel || path.startsWith(`${panel}${sep}`));
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error("A runbook cannot hold symbolic links.");
      if (stat.isDirectory()) walk(path);
      else if (
        !stat.isFile() ||
        (!inPanel(path) && !GUIDANCE_FILES.has(extname(name).toLowerCase()))
      )
        throw new Error(
          `A runbook holds guidance, HTML parts and pictures only; ${relative(root, path)} is not one of those files.`,
        );
    }
  };
  walk(root);
  const reference = runbookReference(root, manifest);
  // Before any other guidance is read whole: a role's size is checked before its file is read.
  checkRoles(root, manifest, reference);
  for (const file of [manifest.skills, manifest.parts]) {
    if (file && !lstatSync(reference(file)).isDirectory())
      throw new Error("Runbook skills and parts must be folders.");
  }
  const checkPlaceholders = (text: string, path: string) => {
    const unknown = findUnknownAppToolPlaceholders(text);
    if (unknown.length > 0)
      throw new Error(
        `Unknown tool placeholder {{tool:${unknown[0]}}} in ${relative(root, path)}.`,
      );
  };
  if (manifest.skills) {
    const walkSkills = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const stat = lstatSync(path);
        if (stat.isDirectory()) walkSkills(path);
        else if (stat.isFile() && extname(name).toLowerCase() === ".md")
          checkPlaceholders(readFileSync(path, "utf8"), path);
      }
    };
    walkSkills(reference(manifest.skills));
  }
  const crewFiles = new Set(crewSectionsOf(manifest).map((section) => section.file));
  for (const file of [
    manifest.firstmate,
    ...crewSectionsOf(manifest).map((section) => section.file),
  ]) {
    if (!file) continue;
    const path = reference(file);
    if (!lstatSync(path).isFile()) throw new Error("A runbook section must be a text file.");
    if (![".md", ".txt", ".json"].includes(extname(path)))
      throw new Error("A runbook section must be plain text.");
    const text = readFileSync(path, "utf8");
    const body = path.endsWith(".json") ? JSON.parse(text) : text;
    if (path.endsWith(".json") && typeof body !== "string")
      throw new Error("A runbook section must be text.");
    if (crewFiles.has(file) && typeof body === "string") checkPlaceholders(body, path);
  }
  readCardSections(root, manifest);
  readReaderOffers(root, manifest);
  return { ...manifest, author: manifest.author, version: manifest.version };
}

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
