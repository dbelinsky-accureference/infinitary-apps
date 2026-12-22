import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { extname, relative } from "node:path";
import {
  RUNBOOK_ROLE_MAX_BYTES,
  type RunbookManifest,
  type RunbookRoleSide,
  roleSidesOf,
} from "../../shared/runbooks";
import { isBridgedAppTool } from "../axi/appToolRegistry";
import {
  malformedToolPlaceholder,
  renderAppToolMentions,
  replaceToolPlaceholders,
  toolPlaceholderNames,
} from "../axi/appToolWords";
import { FIRSTMATE_TOOLS } from "../session/tools";
import type { BUILTIN_RUNBOOK_ORDER } from "./runbooks";

/**
 * What a built-in runbook is while a runbook's roles replace the built-in
 * rules (docs/runbooks.md, "Roles"). A rules runbook says how to judge work -
 * the approach, delivery, testing, rigor, naming and outside-item rules - so
 * its first-mate guide and crew sections are withheld on the side a role
 * replaces, its saved switch kept. A feature runbook carries a host feature
 * or a read-on-request skill and serves as its switch says. Every built-in
 * names its class here, so one an update adds is classed before it serves.
 */
export const BUILTIN_RUNBOOK_CLASS: Readonly<
  Record<(typeof BUILTIN_RUNBOOK_ORDER)[number], "rules" | "feature">
> = {
  sequences: "rules",
  delivery: "rules",
  testing: "rules",
  care: "rules",
  naming: "rules",
  programs: "feature",
  "casual-projects": "rules",
  lessons: "feature",
  batches: "feature",
  "pull-comments": "feature",
  "outside-work-items": "rules",
  heartbeat: "feature",
  "computer-cleanup": "feature",
  "bring-secrets": "feature",
  "from-firstmate": "feature",
  feedback: "feature",
  architecture: "feature",
  "formal-verification": "feature",
};

/** How a role's side is named in a refusal. */
// i18n-exempt: an admission refusal, shown as the row's error as every runbook's refusal is
const SIDE_WORDS: Record<RunbookRoleSide, string> = {
  firstmate: "first mate",
  crew: "crew",
};

const FIRSTMATE_TOOL_NAMES = new Set(FIRSTMATE_TOOLS.map((tool) => tool.name));
/** Whether a role's placeholder names a tool its side has. */
const SIDE_TOOLS: Record<RunbookRoleSide, (name: string) => boolean> = {
  firstmate: (name) => FIRSTMATE_TOOL_NAMES.has(name),
  crew: isBridgedAppTool,
};
/** C0 controls other than tab, line feed and carriage return, and DEL: never in a role's text. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the class names the control characters a role may not hold.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Checks a runbook's roles as one set, as admission and every scan do
 * (`checkRunbookFiles`): the fields a role may not stand beside, then each
 * declared file through `readRole`. Any failure throws, so the runbook is
 * unreadable with its reason and no side of it serves.
 */
export function checkRoles(
  root: string,
  manifest: RunbookManifest,
  reference: (file: string) => string,
): void {
  if (!manifest.roles) return;
  if (manifest.roles.firstmate !== undefined && manifest.projects)
    throw new Error(
      "A runbook with a first mate role serves every project: remove its projects or its first mate role.",
    );
  if (manifest.replaces)
    throw new Error("A runbook with roles cannot replace another runbook: remove its replaces.");
  for (const side of roleSidesOf(manifest)) readRole(root, manifest, side, reference);
}

/**
 * One role's text, rendered for its seat: a plain-text file inside the
 * runbook's folder, no larger than its side's limit, checked by size before
 * it is read and never truncated, strict UTF-8 with no control characters,
 * not empty, and naming only tools its seat has.
 */
export function readRole(
  root: string,
  manifest: RunbookManifest,
  side: RunbookRoleSide,
  reference: (file: string) => string,
): string {
  const file = manifest.roles?.[side];
  if (file === undefined) throw new Error(`This runbook has no ${SIDE_WORDS[side]} role.`);
  const path = reference(file);
  const named = relative(root, path);
  // i18n-exempt: an admission refusal, shown as the row's error as every runbook's refusal is
  const label = `The ${SIDE_WORDS[side]} role ${named}`;
  if (![".md", ".txt"].includes(extname(path).toLowerCase()))
    throw new Error(`${label} must be a .md or .txt file.`);
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${label} must be a plain file.`);
  const limit = RUNBOOK_ROLE_MAX_BYTES[side];
  const bytes = readBounded(path, limit, label);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not UTF-8 text.`);
  }
  if (CONTROL.test(text)) throw new Error(`${label} holds control characters.`);
  if (!text.trim()) throw new Error(`${label} is empty.`);
  const malformed = malformedToolPlaceholder(text);
  if (malformed !== undefined)
    throw new Error(
      `Malformed tool placeholder ${malformed} in ${named}: write {{tool:name}} with the tool's name.`,
    );
  const unknown = toolPlaceholderNames(text).find((name) => !SIDE_TOOLS[side](name));
  if (unknown !== undefined)
    throw new Error(`Unknown tool placeholder {{tool:${unknown}}} in ${named}.`);
  return side === "crew"
    ? renderAppToolMentions(text.trim())
    : replaceToolPlaceholders(text.trim(), (name) => name);
}

/**
 * The file's bytes, refused when it holds more than `limit`: its size is
 * read from the opened file before any of it, and the read stops one byte
 * past the limit, so a file that grows after the check is refused too.
 */
function readBounded(path: string, limit: number, label: string): Buffer {
  // O_NOFOLLOW keeps a link put in the file's place after the check from being followed; Windows has none.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const size = fstatSync(fd).size;
    if (size > limit) throw new Error(tooLarge(label, limit, size));
    const buffer = Buffer.alloc(limit + 1);
    let read = 0;
    for (;;) {
      const got = readSync(fd, buffer, read, buffer.length - read, null);
      if (got === 0) break;
      read += got;
      if (read > limit) throw new Error(tooLarge(label, limit));
    }
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** `size` is absent when the file grew past the limit while it was read. */
function tooLarge(label: string, limit: number, size?: number): string {
  // i18n-exempt: an admission refusal, shown as the row's error as every runbook's refusal is
  return size === undefined
    ? `${label} is over the ${limit} bytes a role may hold.`
    : `${label} is ${size} bytes, over the ${limit} bytes a role may hold.`;
}
