import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { UPSTREAM_VERSIONS } from "../../../tests/helpers/migrations";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { DATABASE_VERSION, openDatabase, readDatabaseSnapshot, schemaHistoryKnown } from "./db";
import { KnowledgeStore } from "./knowledgeStore";
import { recordPersistedFormat } from "./savedDataCompatibility";
import {
  FORK_SOURCE_RUN_COPY_DIR,
  formatChangeDue,
  keepRecordBeforeFork,
  keepRecordBeforeSourceRun,
  RECORD_FILES,
  SOURCE_RUN_COPY_DIR,
} from "./sourceRunCopy";

/** A data folder the installed app left: its record with one task in it. */
function installedFolder(): string {
  const dir = scratchDir("infinitary-source-copy-");
  const db = openDatabase(dir);
  seedTask(new TaskService({ db, strict: true }), {
    id: "kept-task",
    title: "Write the release notes",
    status: "completed",
  });
  db.close();
  return dir;
}

const versionsIn = (folder: string) =>
  readDatabaseSnapshot(join(folder, "firstmate.db"), (db) =>
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (row) => row.version,
    ),
  );

/** Reads the copy without opening it as a record, which would write to it. */
const taskTitleIn = (folder: string, id: string) =>
  readDatabaseSnapshot(
    join(folder, "firstmate.db"),
    (db) =>
      (db.prepare("SELECT title FROM tasks WHERE id = ?").get(id) as { title: string } | undefined)
        ?.title,
  );

describe("the copy a run from source keeps before it opens the person's record", () => {
  // INF-5635's plan, piece 1: before pnpm dev first opens the installed app's
  // folder, it keeps a copy of the saved record to go back to.
  it("keeps the record as it stood, and no new copy while this build changes nothing in how it is saved", () => {
    const dir = installedFolder();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(kept).toBe(join(dir, SOURCE_RUN_COPY_DIR));
    const copy = openDatabase(kept as string);
    try {
      expect(new TaskService({ db: copy, strict: true }).get("kept-task")?.title).toBe(
        "Write the release notes",
      );
    } finally {
      copy.close();
    }
    // A later start keeps no new copy over the first.
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
  });

  it("copies again after a start that ended partway, keeping nothing it did not finish", () => {
    const dir = installedFolder();
    let copies = 0;
    expect(() =>
      keepRecordBeforeSourceRun(dir, (from, to) => {
        copies += 1;
        if (copies === 2) throw new Error("the disk filled up");
        copyFileSync(from, to);
      }),
    ).toThrow("the disk filled up");
    expect(existsSync(join(dir, SOURCE_RUN_COPY_DIR))).toBe(false);
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(kept && readdirSync(kept)).toContain("firstmate.db");
    expect(readdirSync(dir)).not.toContain(`${SOURCE_RUN_COPY_DIR}.partial`);
  });

  it("keeps the knowledge collection's database and the format marker with the record", () => {
    const dir = installedFolder();
    recordPersistedFormat(dir);
    KnowledgeStore.open(join(dir, "knowledge")).close();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync) as string;
    expect(readdirSync(kept).sort()).toEqual([
      "firstmate.db",
      "knowledge",
      "saved-data-format.json",
    ]);
    expect(readdirSync(join(kept, "knowledge"))).toContain("knowledge.db");
  });

  // The review of piece 1 (F1): an empty first copy must not stand in for the
  // first real record a folder gets later.
  it("keeps nothing for a folder with no record yet, and keeps the first record it gets", () => {
    const dir = scratchDir("infinitary-source-copy-empty-");
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    const db = openDatabase(dir);
    seedTask(new TaskService({ db, strict: true }), {
      id: "later-task",
      title: "Moved in later",
      status: "completed",
    });
    db.close();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(kept && readdirSync(kept)).toContain("firstmate.db");
  });

  // The captain's answer on the review of piece 1 (F2, before-format-change):
  // copy again before a newer version changes how the data is saved.
  it("keeps a fresh copy, replacing the older one, before a build that would migrate the record", () => {
    const dir = scratchDir("infinitary-source-copy-older-");
    // A record an installed build one migration behind this one left.
    openDatabase(dir, DATABASE_VERSION - 1).close();
    expect(formatChangeDue(dir)).toBe(true);
    const appliedIn = (folder: string) =>
      readDatabaseSnapshot(
        join(folder, "firstmate.db"),
        (db) =>
          (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v,
      );
    const first = keepRecordBeforeSourceRun(dir, copyFileSync);
    expect(first && appliedIn(first)).toBe(DATABASE_VERSION - 1);
    // A start that quit before opening the record copies again over the first.
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBe(first);
    expect(readdirSync(dir).filter((name) => name.startsWith(SOURCE_RUN_COPY_DIR))).toEqual([
      SOURCE_RUN_COPY_DIR,
    ]);
    // Once this build opened and migrated it, the next start keeps no new copy,
    // and the kept one is still the record from just before the migration.
    openDatabase(dir).close();
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(appliedIn(join(dir, SOURCE_RUN_COPY_DIR))).toBe(DATABASE_VERSION - 1);
  });

  it("refreshes the kept copy before this build adds a fork migration, and keeps it when a newer upstream record is refused", () => {
    const dir = scratchDir("infinitary-source-copy-fork-");
    openDatabase(dir, DATABASE_VERSION).close();
    recordPersistedFormat(dir);
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync) as string;
    const upstream = openDatabase(dir, DATABASE_VERSION);
    seedTask(new TaskService({ db: upstream, strict: true }), {
      id: "upstream-task",
      title: "Saved by upstream",
      status: "completed",
    });
    upstream.close();
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBe(kept);
    expect(versionsIn(kept)).toEqual(UPSTREAM_VERSIONS);
    expect(taskTitleIn(kept, "upstream-task")).toBe("Saved by upstream");

    // Upstream migrates the record past what this build knows; this build refuses it.
    const live = new Database(join(dir, "firstmate.db"));
    live.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(DATABASE_VERSION + 1);
    live.close();
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(versionsIn(kept)).toEqual(UPSTREAM_VERSIONS);
  });

  // Upstream's own run from source replaces SOURCE_RUN_COPY_DIR with a record
  // this fork migrated, which upstream then refuses; the copy from before the
  // fork's migrations is kept where upstream never writes.
  it("keeps the record from before the fork's migrations apart, until a record without them comes back", () => {
    const dir = scratchDir("infinitary-source-copy-before-fork-");
    openDatabase(dir, DATABASE_VERSION).close();
    const kept = keepRecordBeforeFork(dir, copyFileSync) as string;
    expect(kept).toBe(join(dir, FORK_SOURCE_RUN_COPY_DIR));
    expect(versionsIn(kept)).toEqual(UPSTREAM_VERSIONS);

    // This build migrates the record, and upstream's next run refuses it.
    openDatabase(dir).close();
    expect(keepRecordBeforeFork(dir, copyFileSync)).toBeNull();
    const live = new Database(join(dir, "firstmate.db"));
    live.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(DATABASE_VERSION + 1);
    live.close();
    expect(keepRecordBeforeFork(dir, copyFileSync)).toBeNull();
    const upstreamCopy = join(dir, SOURCE_RUN_COPY_DIR);
    rmSync(upstreamCopy, { recursive: true, force: true });
    mkdirSync(upstreamCopy);
    copyFileSync(join(dir, "firstmate.db"), join(upstreamCopy, "firstmate.db"));
    expect(versionsIn(kept)).toEqual(UPSTREAM_VERSIONS);

    // The person restores that copy and upstream saves a task in it; the next fork run keeps it again.
    for (const file of readdirSync(kept)) copyFileSync(join(kept, file), join(dir, file));
    rmSync(join(dir, "firstmate.db-wal"), { force: true });
    const upstream = openDatabase(dir, DATABASE_VERSION);
    seedTask(new TaskService({ db: upstream, strict: true }), {
      id: "restored-task",
      title: "Saved after going back",
      status: "completed",
    });
    upstream.close();
    expect(keepRecordBeforeFork(dir, copyFileSync)).toBe(kept);
    expect(taskTitleIn(kept, "restored-task")).toBe("Saved after going back");
  });

  it("goes back to the record from before the fork's migrations after a fork run that ended before its log was saved into the database", () => {
    const home = scratchDir("infinitary-source-copy-interrupted-");
    openDatabase(home, DATABASE_VERSION).close();
    recordPersistedFormat(home);
    const kept = keepRecordBeforeFork(home, copyFileSync) as string;

    // The folder as a fork run leaves it when it ends while its migration is only in the log.
    const fork = openDatabase(home);
    const dir = scratchDir("infinitary-source-copy-interrupted-folder-");
    for (const file of RECORD_FILES) {
      if (!existsSync(join(home, file))) continue;
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      copyFileSync(join(home, file), join(dir, file));
    }
    fork.close();
    const upstreamOpens = () =>
      readDatabaseSnapshot(join(dir, "firstmate.db"), (db) =>
        schemaHistoryKnown(db, DATABASE_VERSION),
      );
    expect(existsSync(join(dir, "firstmate.db-wal"))).toBe(true);
    expect(upstreamOpens()).toBe(false);

    // Going back as the run's start line says: every record file out, then the copy's in.
    const aside = scratchDir("infinitary-source-copy-aside-");
    for (const file of RECORD_FILES) {
      if (!existsSync(join(dir, file))) continue;
      mkdirSync(dirname(join(aside, file)), { recursive: true });
      renameSync(join(dir, file), join(aside, file));
    }
    for (const file of RECORD_FILES)
      if (existsSync(join(kept, file))) copyFileSync(join(kept, file), join(dir, file));
    expect(upstreamOpens()).toBe(true);
  });

  // The review of the copy-again rule (NEW-A): a record nothing will migrate,
  // because it cannot be read, must not replace the last good copy.
  it("leaves the kept copy alone when the record cannot be read", () => {
    const dir = installedFolder();
    const kept = keepRecordBeforeSourceRun(dir, copyFileSync) as string;
    const good = readFileSync(join(kept, "firstmate.db"));
    writeFileSync(join(dir, "firstmate.db"), "not a database");
    rmSync(join(dir, "firstmate.db-wal"), { force: true });
    expect(formatChangeDue(dir)).toBe(false);
    expect(keepRecordBeforeSourceRun(dir, copyFileSync)).toBeNull();
    expect(readFileSync(join(kept, "firstmate.db")).equals(good)).toBe(true);
  });
});
