import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A first mate role as a method's main session might write it, with synthesized words. */
export const MAIN_SESSION =
  "# Main session\n\nPlan each change with the captain, start one crewmate per part, and send every finished part to an independent review round before its merge card.";
/** A crew role as a method's subagent might write it, with synthesized words. */
export const SUBAGENT =
  "# Subagent\n\nBuild the part you are given test first, record each review round in the pull request's Review log, and report when the round passes.";

/**
 * A personal runbook folder under `personal`, as a person or a crewmate
 * writes one (docs/runbooks.md, "Roles"): its manifest, with the author and
 * version an added runbook names, and each file at its path.
 */
export function writeRunbook(
  personal: string,
  id: string,
  manifest: Record<string, unknown>,
  files: Record<string, string | Buffer>,
): string {
  const dir = join(personal, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "runbook.json"),
    JSON.stringify({
      id,
      name: `${id[0]?.toUpperCase()}${id.slice(1)}`,
      description: "Replaces the built-in rules with a method of its own.",
      author: "You",
      version: "1.0.0",
      ...manifest,
    }),
  );
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

/** A runbook declaring both roles, with the given texts. */
export function writeRoleRunbook(
  personal: string,
  id = "forge",
  roles: { firstmate?: string; crew?: string } = { firstmate: MAIN_SESSION, crew: SUBAGENT },
): string {
  return writeRunbook(
    personal,
    id,
    {
      roles: {
        ...(roles.firstmate !== undefined ? { firstmate: "roles/main.md" } : {}),
        ...(roles.crew !== undefined ? { crew: "roles/subagent.md" } : {}),
      },
    },
    {
      ...(roles.firstmate !== undefined ? { "roles/main.md": roles.firstmate } : {}),
      ...(roles.crew !== undefined ? { "roles/subagent.md": roles.crew } : {}),
    },
  );
}
