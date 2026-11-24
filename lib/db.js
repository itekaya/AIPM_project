// SQLite access: opening, migrations, transactions.
import Database from "better-sqlite3";
import { MIGRATIONS } from "./migrations.js";

export function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

// Runs migrations newer than PRAGMA user_version, each in its own transaction. Gaps in ids are fine.
export function migrate(db) {
  const current = db.pragma("user_version", { simple: true });
  const todo = [...MIGRATIONS].sort((a, b) => a.id - b.id).filter((m) => m.id > current);
  for (const m of todo) {
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.id}`);
    })();
  }
}

export function tx(db, fn) {
  return db.transaction(fn)();
}
