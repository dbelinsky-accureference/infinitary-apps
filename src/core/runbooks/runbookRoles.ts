import { lstatSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import { runbookManifestSchema } from "../../shared/runbooks";
import { isBridgedAppTool } from "../axi/appToolRegistry";
import { renderAppToolMentions } from "../axi/appToolWords";
import { ROLE_VALIDATION_SKILL } from "../prompts/roleMechanics";
import { FIRSTMATE_TOOLS } from "../session/tools";
import type { BUILTIN_RUNBOOK_ORDER } from "./runbooks";

/**
 * The most bytes a role file may hold, by the side whose built-in text it
 * replaces. A file over its limit is refused, never cut.
 */
export const RUNBOOK_ROLE_MAX_BYTES = { firstmate: 16_384, crew: 30_720 } as const;
type RunbookRoleSide = keyof typeof RUNBOOK_ROLE_MAX_BYTES;

/** The role files a personal runbook declares: one for either side, or both. */
const runbookRolesSchema = z
  .strictObject({ firstmate: z.string().optional(), crew: z.string().optional() })
  .refine(({ firstmate, crew }) => firstmate !== undefined || crew !== undefined);
type RunbookRoles = z.infer<typeof runbookRolesSchema>;

/** The bundle's manifest with `roles`, which only this computer's core reads. */
export const roleManifestSchema = runbookManifestSchema.extend({
  roles: runbookRolesSchema.optional(),
});
export type RoleManifest = z.infer<typeof roleManifestSchema>;

/** Role texts from one read of their files, or why none of them serves. */
export type RolesRead = Partial<Record<RunbookRoleSide, string>> | { fault: string };
type RoleEntry = { manifest: RoleManifest; roles?: RolesRead };

/**
 * The built-in runbooks that carry judgment: a side whose role serves gets
 * none of their guides and crew sections. Their skills, reader offers and
 * switches stay.
 */
const JUDGMENT_RUNBOOKS = new Set<string>([
  "sequences",
  "care",
  "delivery",
  "naming",
  "testing",
  "outside-work-items",
] satisfies (typeof BUILTIN_RUNBOOK_ORDER)[number][]);

export function carriesBuiltinJudgment(entry: { manifest: RoleManifest; source: string }): boolean {
  return entry.source === "builtin" && JUDGMENT_RUNBOOKS.has(entry.manifest.id);
}

// i18n-exempt: an unreadable runbook's reason, in English as every runbook's is
export const ROLES_ONLY_PERSONAL =
  "Roles can come only from a runbook in your own runbooks folder.";

/** Refuses the fields a role cannot stand beside. */
export function checkRoleFields({ roles, replaces, projects }: RoleManifest): void {
  if (roles && replaces) throw new Error("A runbook with roles cannot replace another runbook.");
  if (roles?.firstmate !== undefined && projects)
    throw new Error("A first mate role serves every project, so its runbook cannot name projects.");
}

const FIRSTMATE_TOOL_NAMES = new Set(FIRSTMATE_TOOLS.map(({ name }) => name));
const TOOL_PLACEHOLDER = /\{\{tool:(?:([a-z][a-z0-9_]*)\}\})?/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters a role may not hold.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Reads the role files of a manifest `checkRunbookFiles` admitted; one bad file faults them all. */
export function readRoles(root: string, { firstmate, crew }: RunbookRoles): RolesRead {
  try {
    return {
      ...(firstmate === undefined ? {} : { firstmate: readRole(root, "firstmate", firstmate) }),
      ...(crew === undefined ? {} : { crew: readRole(root, "crew", crew) }),
    };
  } catch (error) {
    return { fault: error instanceof Error ? error.message : String(error) };
  }
}

function readRole(root: string, side: RunbookRoleSide, file: string): string {
  // i18n-exempt: an unreadable runbook's reason, in English as every runbook's is
  const label = `The ${side === "crew" ? "crew" : "first mate"} role ${file}`;
  if (![".md", ".txt"].includes(extname(file).toLowerCase()))
    throw new Error(`${label} must be a .md or .txt file.`);
  const bytes = readBounded(join(root, file), RUNBOOK_ROLE_MAX_BYTES[side], label);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  } catch {
    throw new Error(`${label} is not UTF-8 text.`);
  }
  if (CONTROL.test(text)) throw new Error(`${label} holds control characters.`);
  if (!text) throw new Error(`${label} is empty.`);
  for (const [, name] of text.matchAll(TOOL_PLACEHOLDER)) {
    if (name === undefined) throw new Error(`${label} holds a malformed {{tool:name}}.`);
    if (!(side === "crew" ? isBridgedAppTool(name) : FIRSTMATE_TOOL_NAMES.has(name)))
      throw new Error(`${label} names a tool its side does not have: {{tool:${name}}}.`);
  }
  // The first mate calls its tools by name; how the crew calls one is settled when it is served.
  return side === "crew" ? text : text.replaceAll(TOOL_PLACEHOLDER, "$1");
}

function readBounded(path: string, limit: number, label: string): Buffer {
  let bytes: Buffer = Buffer.alloc(0);
  let size: number;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new Error("not a plain file");
    // An oversized file is refused unread; one that grew since is measured by what was read.
    if (stat.size <= limit) bytes = readFileSync(path);
    size = Math.max(stat.size, bytes.length);
  } catch {
    throw new Error(`${label} is missing or is not a plain file that can be read.`);
  }
  if (size > limit)
    throw new Error(`${label} is ${size} bytes, over the ${limit} bytes it may hold.`);
  return bytes;
}

/** Why each role runbook serves nothing at all, by its id; one with no reason is absent. */
export function roleFaults(
  entries: readonly RoleEntry[],
  states: Record<string, boolean>,
): Map<string, string> {
  const books = entries.filter(({ roles }) => roles);
  const on = books.filter(({ manifest }) => states[manifest.id]);
  const names = on.map(({ manifest }) => manifest.name).join(", ");
  const faults = new Map<string, string>();
  for (const book of books) {
    if (on.length > 1 && on.includes(book))
      faults.set(
        book.manifest.id,
        // i18n-exempt: an unreadable runbook's reason, in English as every runbook's is
        `Only one runbook with roles can serve, and ${on.length} are on: ${names}. Turn off all but one.`,
      );
    else if (book.roles && "fault" in book.roles) faults.set(book.manifest.id, book.roles.fault);
  }
  return faults;
}

export function roleNotice(
  entries: readonly RoleEntry[],
  states: Record<string, boolean>,
): string | undefined {
  const faults = roleFaults(entries, states);
  const broken = entries.filter(({ manifest }) => states[manifest.id] && faults.has(manifest.id));
  if (broken.length === 0) return undefined;
  const names = broken.map(({ manifest }) => manifest.name).join(" and ");
  const reasons = [...new Set(broken.map(({ manifest }) => faults.get(manifest.id)))].join(" ");
  // i18n-exempt: served to the first mate, a model, never shown
  return `Runbook roles that are on but not serving, so the built-in text applies: ${names}. ${reasons}`;
}

/** The role that serves `side` among the runbooks that serve, with its runbook's id. */
export function roleServing(
  entries: readonly RoleEntry[],
  side: RunbookRoleSide,
): { id: string; text: string } | undefined {
  for (const { manifest, roles } of entries) {
    const text = roles && !("fault" in roles) ? roles[side] : undefined;
    if (text) return { id: manifest.id, text };
  }
  return undefined;
}

/**
 * The page the built-in careful-change skill carries beside a crew role, in
 * place of its procedure: the report tool sends every crewmate to that
 * skill's schema. No file for any other skill folder.
 */
export function roleSkillPage(
  entries: readonly (Pick<RoleEntry, "manifest"> & { source: string; dir: string })[],
  skillDir: string,
): Record<string, string> {
  const care = entries.find(
    ({ manifest, source }) => source === "builtin" && manifest.id === "care",
  );
  if (!care || skillDir !== join(care.dir, "skills", "careful-change")) return {};
  const page = renderAppToolMentions(ROLE_VALIDATION_SKILL);
  return { "SKILL.md": Buffer.from(page, "utf8").toString("base64") };
}
