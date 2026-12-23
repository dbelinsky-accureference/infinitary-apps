import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A synthetic first mate role, told from the built-in text by its first line. */
export const FIRSTMATE_ROLE = "# Main session\n\nPlan each change with the person first.";
/** A synthetic crew role. */
export const CREW_ROLE = "# Worker\n\nBuild the part you are given and report when it passes.";

/** Writes a runbook folder under `parent`: its manifest, then each file at its path. */
export function writeRunbook(
  parent: string,
  id: string,
  manifest: Record<string, unknown>,
  files: Record<string, string | Buffer> = {},
): string {
  const dir = join(parent, id);
  const facts = { id, name: `Method ${id}`, description: "A method of its own.", author: "You" };
  const json = JSON.stringify({ ...facts, version: "1.0.0", ...manifest });
  for (const [file, text] of Object.entries({ "runbook.json": json, ...files })) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

/** A runbook with both roles, or only the ones given, in `main.md` and `worker.md`. */
export function writeRoleRunbook(
  parent: string,
  id = "method",
  roles: { firstmate?: string; crew?: string } = { firstmate: FIRSTMATE_ROLE, crew: CREW_ROLE },
  manifest: Record<string, unknown> = {},
): string {
  const { firstmate, crew } = roles;
  return writeRunbook(
    parent,
    id,
    {
      roles: {
        ...(firstmate === undefined ? {} : { firstmate: "main.md" }),
        ...(crew === undefined ? {} : { crew: "worker.md" }),
      },
      ...manifest,
    },
    {
      ...(firstmate === undefined ? {} : { "main.md": firstmate }),
      ...(crew === undefined ? {} : { "worker.md": crew }),
    },
  );
}
