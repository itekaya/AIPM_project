// Storage handle: the SQLite database plus the data folder that holds uploaded files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "./db.js";

export function openStorage({ dataDir }) {
  fs.mkdirSync(path.join(dataDir, "files"), { recursive: true });
  const db = openDb(path.join(dataDir, "app.db"));
  return { db, dataDir };
}

// Temporary storage for tests; cleanup() closes the database and deletes the folder.
export function openTestStorage() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tutor-test-"));
  const storage = openStorage({ dataDir });
  storage.cleanup = () => {
    try {
      storage.db.close();
    } catch {
      // Already closed.
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return storage;
}
