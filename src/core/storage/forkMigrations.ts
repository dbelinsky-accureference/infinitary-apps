/**
 * The fork's own database migrations (docs/saved-data-compatibility.md,
 * "The fork's migrations"). Each records its version from
 * `FORK_MIGRATION_BASE` up: upstream's numbered list keeps its numbers, so a
 * new upstream migration is never skipped, and a build without a fork
 * migration, upstream's or an older fork's, refuses the profile on its history.
 * Append only; a version is a position in this list.
 */
export const FORK_MIGRATION_BASE = 1_000_000;

export const FORK_MIGRATIONS: readonly string[] = [
  // i18n-exempt: SQL, never shown to a person
  "ALTER TABLE repos ADD COLUMN merge_method TEXT",
];

export const PROJECT_MERGE_METHOD_VERSION = FORK_MIGRATION_BASE + 1;
