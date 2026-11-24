import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, migrate } from "../lib/db.js";
import { MIGRATIONS } from "../lib/migrations.js";
import { createCourse } from "../lib/courses.js";

test("migrate sets user_version to the highest migration and is idempotent", () => {
  const db = openDb(":memory:");
  const top = Math.max(...MIGRATIONS.map((m) => m.id));
  assert.equal(db.pragma("user_version", { simple: true }), top);
  migrate(db);
  migrate(db);
  assert.equal(db.pragma("user_version", { simple: true }), top);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'pages'").get().c, 1);
});

test("foreign keys are on: deleting a course deletes notebooks and pages", () => {
  const db = openDb(":memory:");
  const { course } = createCourse(db, { title: "Physics" });
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM pages").get().c, 1);
  db.prepare("DELETE FROM courses WHERE id = ?").run(course.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notebooks").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM pages").get().c, 0);
});
