import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { recordNewerMigration } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { assertSavedDataCompatible, openDatabase, openInMemoryDatabase } from "./db";
import { UnsupportedSavedDataError } from "./savedDataCompatibility";

function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => [name, readFileSync(join(dir, name)).toString("base64")]),
  );
}

describe("saved-data compatibility before writable initialization", () => {
  it("opens fresh, current and supported older databases", () => {
    const current = openInMemoryDatabase();
    const expected = current.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get();
    current.close();
    for (const through of [undefined, 1, 40]) {
      const dir = scratchDir("fm-compat-supported-");
      openDatabase(dir, through).close();
      const db = openDatabase(dir);
      expect(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual(expected);
      db.close();
      expect(JSON.parse(readFileSync(join(dir, "saved-data-format.json"), "utf8"))).toEqual({
        schemaVersion: 1,
        revision: 1,
      });
    }
  });

  it("refuses future migrations without altering database, views or saved files", () => {
    const dir = scratchDir("fm-compat-future-");
    const db = openDatabase(dir);
    recordNewerMigration(db);
    db.close();
    writeFileSync(join(dir, "saved-conversation.jsonl"), "protected notes\n");
    const before = snapshot(dir);
    expect(() => openDatabase(dir)).toThrow(UnsupportedSavedDataError);
    expect(snapshot(dir)).toEqual(before);
  });

  it("sees a future migration committed only in WAL without changing the source sidecars", () => {
    const dir = scratchDir("fm-compat-wal-");
    const db = openDatabase(dir);
    try {
      db.pragma("wal_autocheckpoint = 0");
      recordNewerMigration(db);
      const before = snapshot(dir);
      expect(() => assertSavedDataCompatible(dir)).toThrow(UnsupportedSavedDataError);
      expect(snapshot(dir)).toEqual(before);
    } finally {
      db.close();
    }
  });

  it.each([
    "{",
    '{"schemaVersion":1,"revision":2}',
    '{"schemaVersion":2,"revision":1}',
    '{"schemaVersion":1,"revision":1,"unknown":true}',
  ])("refuses unsupported format %s without writing", (format) => {
    const dir = scratchDir("fm-compat-format-");
    openDatabase(dir).close();
    writeFileSync(join(dir, "saved-data-format.json"), format);
    const before = snapshot(dir);
    expect(() => openDatabase(dir)).toThrow(UnsupportedSavedDataError);
    expect(snapshot(dir)).toEqual(before);
  });

  it("does not guess a database with unknown tables or invalid migration history", () => {
    const dir = scratchDir("fm-compat-unknown-");
    const db = new Database(join(dir, "firstmate.db"));
    db.exec("CREATE TABLE unknown_data (value TEXT)");
    db.close();
    expect(() => assertSavedDataCompatible(dir)).toThrow(UnsupportedSavedDataError);
    const known = scratchDir("fm-compat-gap-");
    const old = openDatabase(known);
    old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(0);
    old.close();
    expect(() => assertSavedDataCompatible(known)).toThrow(UnsupportedSavedDataError);
  });

  // docs/saved-data-compatibility.md, "The column the fork's 0.8.19 alphas added".
  function savedByEarlierFork(prefix: string): { dir: string; db: Database.Database } {
    const dir = scratchDir(prefix);
    const db = openDatabase(dir, 174);
    db.prepare(
      "INSERT INTO repos (id, path, name, added_at) VALUES ('r1', '/repo', 'Repo', 1)",
    ).run();
    db.exec("ALTER TABLE repos ADD COLUMN merge_method TEXT");
    db.prepare("INSERT INTO schema_migrations (version) VALUES (1000001)").run();
    return { dir, db };
  }

  it("removes the earlier fork builds' empty column once, leaving upstream's schema", () => {
    const { dir, db } = savedByEarlierFork("fm-compat-fork-");
    db.close();
    const fresh = openInMemoryDatabase();
    const read = (from: Database.Database) => ({
      schema: from
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY 1, 2",
        )
        .all(),
      history: from.prepare("SELECT version FROM schema_migrations ORDER BY 1").all(),
    });
    for (const _ of ["first open", "second open"]) {
      const opened = openDatabase(dir);
      expect(read(opened)).toEqual(read(fresh));
      expect(opened.prepare("SELECT id, path, name FROM repos").all()).toEqual([
        { id: "r1", path: "/repo", name: "Repo" },
      ]);
      opened.close();
    }
    fresh.close();
  });

  it("refuses the earlier fork builds' column while a project's merge method is set in it", () => {
    const { dir, db } = savedByEarlierFork("fm-compat-fork-set-");
    db.prepare("UPDATE repos SET merge_method = 'merge'").run();
    db.close();
    const before = snapshot(dir);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => openDatabase(dir)).toThrow("opened by a different version of Infinitary");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("repos.merge_method is set"));
    warn.mockRestore();
    expect(snapshot(dir)).toEqual(before);
  });
});
