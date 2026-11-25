// Debug tab backend: the log ring buffer and GET /api/debug.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDebugLog } from "../lib/debugLog.js";
import { createCourse } from "../lib/courses.js";
import { startApp } from "./helpers.js";

test("debug log keeps scope, level and text, numbers events and caps its size", () => {
  const out = [];
  const d = createDebugLog({ base: { log: (...a) => out.push(a.join(" ")), error() {} }, max: 3 });
  d.logger.log("[jobs] queued x");
  d.logger.error("[llm] FAILED", new Error("boom"));
  d.logger.log("plain line");
  d.logger.log("[http] GET /api/x -> 200");
  assert.equal(out.length, 3);   // still printed
  const all = d.since(0);
  assert.deepEqual(all.map((e) => [e.id, e.level, e.scope, e.text]), [
    [2, "error", "llm", "FAILED boom"], [3, "info", "app", "plain line"], [4, "info", "http", "GET /api/x -> 200"]
  ]);
  assert.deepEqual(d.since(3).map((e) => e.id), [4]);
  assert.equal(d.lastId, 4);
  d.clear();
  assert.equal(d.since(0).length, 0);
});

test("GET /api/debug returns events from requests, jobs and failed calls; clear empties the log", async () => {
  const t = await startApp();
  try {
    const { course } = createCourse(t.storage.db, { title: "C" });
    await fetch(`${t.base}/api/courses/${course.id}/progress`);
    await fetch(`${t.base}/api/courses/nope/progress`);   // 404 -> logged as an error
    t.runner.enqueue("consolidate_course", { courseId: course.id });
    t.storage.db.prepare("INSERT INTO llm_calls (at, feature, role, model, ok, error) VALUES (?, 'ingest', 'fast', NULL, 0, 'HTTP 404 gone')").run(Date.now());

    const d = await (await fetch(`${t.base}/api/debug?courseId=${course.id}`)).json();
    assert.ok(d.events.some((e) => e.scope === "http" && e.level === "info" && /progress -> 200/.test(e.text)));
    assert.ok(d.events.some((e) => e.scope === "http" && e.level === "error" && /-> 404/.test(e.text)));
    assert.ok(d.events.some((e) => e.scope === "jobs" && /queued consolidate_course/.test(e.text)));
    assert.equal(d.jobs[0].kind, "consolidate_course");
    assert.equal(d.failedCalls[0].error, "HTTP 404 gone");
    assert.ok(!d.events.some((e) => /api\/debug/.test(e.text)), "the debug polling is not logged");

    const again = await (await fetch(`${t.base}/api/debug?after=${d.lastId}`)).json();
    assert.equal(again.events.length, 0);
    await fetch(`${t.base}/api/debug/clear`, { method: "POST" });
    assert.equal((await (await fetch(`${t.base}/api/debug`)).json()).events.length, 0);
  } finally {
    t.close();
  }
});
