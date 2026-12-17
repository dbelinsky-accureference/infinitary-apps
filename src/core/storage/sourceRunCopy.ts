import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATABASE_VERSION, FORK_VERSIONS, readDatabaseSnapshot } from "./db";
import { KNOWLEDGE_DB_FILE, KNOWLEDGE_SCHEMA_VERSION } from "./knowledgeStore";
import { privateCopy } from "./privateCopy";

/**
 * The copy of the saved record a run from source keeps before it first opens
 * the person's own data folder (docs/saved-data-compatibility.md, "A run from
 * source"). `pnpm dev` opens the folder the installed app keeps, and newer
 * source may migrate the record past what the installed app opens; the copy
 * is what to go back to. It is kept before the first run from source, and
 * again, replacing it, before any run whose build would change how the
 * record is saved (`formatChangeDue`), so the copy is always the record as it
 * stood just before the newest such change.
 */
export const SOURCE_RUN_COPY_DIR = "before-source-run";

/**
 * The files whose formats a newer build may move forward: the database with
 * its write-ahead log, the knowledge collection's, and the format marker.
 * Each is copied as it stands while this run holds the folder's lock, so a
 * database and its log are copied as one state.
 */
export const SOURCE_RUN_COPY_FILES = [
  "firstmate.db",
  "firstmate.db-wal",
  "saved-data-format.json",
  join("knowledge", KNOWLEDGE_DB_FILE),
  join("knowledge", `${KNOWLEDGE_DB_FILE}-wal`),
] as const;

/**
 * The record's files a kept copy goes back over: each a copy may hold, and
 * the databases' shared-memory indexes. Going back moves all of them out of
 * the folder before the copy's files go in, so a log the copy lacks never
 * replays a newer build's writes over it.
 */
export const RECORD_FILES = [
  ...SOURCE_RUN_COPY_FILES,
  "firstmate.db-shm",
  join("knowledge", `${KNOWLEDGE_DB_FILE}-shm`),
] as const;

/**
 * The copy a run kept before this build first added a fork migration
 * (`forkMigrations.ts`) to the record: the newest record upstream's build
 * still opens. Upstream's own run from source replaces `SOURCE_RUN_COPY_DIR`
 * whenever it would migrate the record, even one this fork already migrated
 * and upstream then refuses, so this copy lives where upstream never writes.
 */
export const FORK_SOURCE_RUN_COPY_DIR = "before-fork-source-run";

function appliedVersions(path: string): Set<number> | null {
  if (!existsSync(path)) return null;
  try {
    return readDatabaseSnapshot(path, (db) => {
      const hasHistory = db
        .prepare(
          // i18n-exempt: SQL, never shown to a person
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
        )
        .get();
      if (!hasHistory) return new Set<number>();
      return new Set(
        // i18n-exempt: SQL, never shown to a person
        (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
          (row) => row.version,
        ),
      );
    });
  } catch {
    return null;
  }
}

/** A version this build does not know: the guard refuses the record and nothing migrates it. */
const unknownTo = (applied: Set<number>, known: number, forkKnown: readonly number[]) =>
  [...applied].some(
    (version) => !(version >= 1 && version <= known) && !forkKnown.includes(version),
  );

/**
 * Whether this build would change how the record in `dataDir` is saved
 * when it opens it: a database migration the record has not had - in the
 * saved record or the knowledge collection - or no format marker yet. A
 * database this build cannot read, or whose history records a migration it
 * does not know, is not due: the compatibility guard and
 * the knowledge collection refuse it and never migrate it, so the kept copy
 * stays the last good one.
 */
export function formatChangeDue(dataDir: string): boolean {
  if (!existsSync(join(dataDir, "saved-data-format.json"))) return true;
  const missing = (path: string, known: number, forkKnown: readonly number[] = []) => {
    const applied = appliedVersions(path);
    if (!applied || unknownTo(applied, known, forkKnown)) return false;
    for (let version = 1; version <= known; version += 1) if (!applied.has(version)) return true;
    return forkKnown.some((version) => !applied.has(version));
  };
  return (
    missing(join(dataDir, "firstmate.db"), DATABASE_VERSION, FORK_VERSIONS) ||
    missing(join(dataDir, "knowledge", KNOWLEDGE_DB_FILE), KNOWLEDGE_SCHEMA_VERSION)
  );
}

/**
 * Keeps the copy, before anything opens the record, and answers where it
 * is; null, keeping nothing, when the folder holds no record yet, or a copy
 * is kept and this build changes nothing in how the record is saved. A new
 * copy replaces the older one. `copy` is `privateCopy`, which clones where
 * the disk can.
 */
export function keepRecordBeforeSourceRun(
  dataDir: string,
  copy: (from: string, to: string) => void = privateCopy,
): string | null {
  // No record yet, as on a fresh computer or a view of another home: there
  // is nothing to go back to, and the first record this folder gets is kept
  // by the run that first finds it.
  if (!existsSync(join(dataDir, SOURCE_RUN_COPY_FILES[0]))) return null;
  if (existsSync(join(dataDir, SOURCE_RUN_COPY_DIR)) && !formatChangeDue(dataDir)) return null;
  return keepCopy(dataDir, SOURCE_RUN_COPY_DIR, copy);
}

/**
 * Keeps `FORK_SOURCE_RUN_COPY_DIR`, before anything opens the record, when
 * this build would add the record's first fork migration, and answers where
 * it is; null otherwise. A record upstream migrated further since is kept
 * again the next time a fork build migrates it.
 */
export function keepRecordBeforeFork(
  dataDir: string,
  copy: (from: string, to: string) => void = privateCopy,
): string | null {
  const applied = appliedVersions(join(dataDir, SOURCE_RUN_COPY_FILES[0]));
  if (!applied || unknownTo(applied, DATABASE_VERSION, FORK_VERSIONS)) return null;
  if (FORK_VERSIONS.length === 0 || FORK_VERSIONS.some((version) => applied.has(version)))
    return null;
  return keepCopy(dataDir, FORK_SOURCE_RUN_COPY_DIR, copy);
}

/**
 * Copies the record's files into `name`, replacing an older copy. The copy
 * is made beside its final place and moved there whole, so a start that ends
 * partway keeps the older copy and the next start copies again.
 */
function keepCopy(dataDir: string, name: string, copy: (from: string, to: string) => void): string {
  const kept = join(dataDir, name);
  const partial = `${kept}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true, mode: 0o700 });
  for (const file of SOURCE_RUN_COPY_FILES) {
    const from = join(dataDir, file);
    if (!existsSync(from)) continue;
    const to = join(partial, file);
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    copy(from, to);
  }
  const older = `${kept}.older`;
  rmSync(older, { recursive: true, force: true });
  if (existsSync(kept)) renameSync(kept, older);
  renameSync(partial, kept);
  rmSync(older, { recursive: true, force: true });
  return kept;
}
