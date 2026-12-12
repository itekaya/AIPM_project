// Demo-day iteration 1 backend contracts: per-course kill switch on every AI route, /progress?extended=1,
// PATCH /study-plan exam date, additive slide/document metadata, Explain live progress, typed exam answers,
// per-page hint ladder scoping and the Usage view pricing fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import defaultConfig from "../config.js";
import { createCourse, createPage } from "../lib/courses.js";
import { getKillSwitch, setKillSwitch, killSwitchBlock } from "../lib/telemetry.js";
import { sessionProgress } from "../lib/explain.js";
import { usagePricing } from "../routes/usage.js";
import { hintsUsed } from "../tutor.js";
import { startApp, mockFetch, chatResponse, makeStorage } from "./helpers.js";

const post = (base, path, body) => fetch(`${base}${path}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

test("per-course kill switch blocks only that course; the global switch wins and keeps its exact shape", () => {
  const storage = makeStorage();
  try {
    const a = createCourse(storage.db, { title: "A" }).course.id;
    const b = createCourse(storage.db, { title: "B" }).course.id;
    assert.deepEqual(getKillSwitch(storage), { enabled: false, reason: "", updatedAt: null });

    setKillSwitch(storage, { enabled: true, reason: "Midterm", courseId: a });
    assert.equal(getKillSwitch(storage, { courseId: a }).enabled, true);
    assert.equal(getKillSwitch(storage, { courseId: a }).scope, "course");
    assert.equal(getKillSwitch(storage, { courseId: b }).enabled, false);
    assert.equal(getKillSwitch(storage).enabled, false, "a course switch never turns on the global one");
    assert.deepEqual(killSwitchBlock(storage, a), { error: "Tutor temporarily paused by course staff", code: "KILL_SWITCH_ACTIVE", reason: "Midterm" });
    assert.equal(killSwitchBlock(storage, b), null);

    setKillSwitch(storage, { enabled: true, reason: "Final exam" });
    const g = getKillSwitch(storage);
    assert.deepEqual(Object.keys(g).sort(), ["enabled", "reason", "updatedAt"]);
    assert.equal(getKillSwitch(storage, { courseId: b }).enabled, true);
    assert.equal(getKillSwitch(storage, { courseId: b }).reason, "Final exam");
  } finally {
    storage.cleanup();
  }
});

test("a course kill switch returns 503 KILL_SWITCH_ACTIVE on tutor, explain, review and train grading for that course only", async () => {
  let calls = 0;
  const t = await startApp({
    fetchImpl: mockFetch(() => {
      calls++;
      return chatResponse({ student_ink_reading: "", hint_level: 0, turn_stage: "concept", reply: { text: "Think about it.", diagram: null, sources: [] } });
    })
  });
  try {
    const a = createCourse(t.storage.db, { title: "Analysis" });
    const b = createCourse(t.storage.db, { title: "Physics" });
    const on = await (await post(t.base, "/api/admin/killswitch", { enabled: true, reason: "Quiz running", courseId: a.course.id })).json();
    assert.equal(on.enabled, true);
    assert.equal(on.courseId, a.course.id);

    const ks = await (await fetch(`${t.base}/api/admin/killswitch?courseId=${a.course.id}`)).json();
    assert.equal(ks.enabled, true);
    assert.equal(ks.reason, "Quiz running");

    for (const [path, body] of [
      ["/api/tutor", { pageId: a.page.id, text: "help" }],
      ["/api/explain", { pageId: a.page.id, text: "derivatives are slopes" }],
      ["/api/review", { pageId: a.page.id, lines: [] }]
    ]) {
      const res = await post(t.base, path, body);
      assert.equal(res.status, 503, path);
      const json = await res.json();
      assert.equal(json.code, "KILL_SWITCH_ACTIVE");
      assert.equal(json.error, "Tutor temporarily paused by course staff");
      assert.equal(json.reason, "Quiz running");
    }
    assert.equal(calls, 0);

    // The other course still works, and the global switch's GET stays the original shape.
    const ok = await post(t.base, "/api/tutor", { pageId: b.page.id, text: "help" });
    assert.equal(ok.status, 200);
    const global = await (await fetch(`${t.base}/api/admin/killswitch`)).json();
    assert.equal(global.enabled, false);

    // Train grading is checked per card course (an empty answer still never calls a model).
    const now = Date.now();
    t.storage.db.prepare(`INSERT INTO cards (id, course_id, topic_id, front, back, kind, origin, language, created_at, updated_at)
      VALUES ('cardA', ?, NULL, 'Q', 'A', 'basic', 'topic', 'en', ?, ?)`).run(a.course.id, now, now);
    const empty = await (await post(t.base, "/api/train/grade", { cardId: "cardA", answer: "" })).json();
    assert.equal(empty.rating, 1);
    const blocked = await post(t.base, "/api/train/grade", { cardId: "cardA", answer: "my answer" });
    assert.equal(blocked.status, 503);
  } finally {
    t.close();
  }
});

test("/progress keeps exactly 6 keys; ?extended=1 adds counts; PATCH /study-plan saves the exam date", async () => {
  const t = await startApp({});
  try {
    const { course } = createCourse(t.storage.db, { title: "C" });
    const bare = await (await fetch(`${t.base}/api/courses/${course.id}/progress`)).json();
    assert.deepEqual(Object.keys(bare).sort(), ["cardReviews", "documents", "explainSessions", "gradedAttempts", "hasMap", "turns"]);
    const ext = await (await fetch(`${t.base}/api/courses/${course.id}/progress?extended=1`)).json();
    for (const k of ["moodleWeeks", "activeJobs", "cards", "exams"]) assert.equal(typeof ext[k], "number", k);

    const patch = (body) => fetch(`${t.base}/api/courses/${course.id}/study-plan`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const saved = await (await patch({ examDate: "2027-01-20" })).json();
    assert.equal(saved.examDate, "2027-01-20");
    assert.equal(saved.courseTitle, "C");
    assert.equal(typeof saved.assessed, "boolean");
    const again = await (await fetch(`${t.base}/api/courses/${course.id}/study-plan`)).json();
    assert.equal(again.examDate, "2027-01-20");
    assert.equal((await patch({ examDate: "not a date" })).status, 400);
    assert.equal((await patch({})).status, 400);
    const cleared = await (await patch({ examDate: null })).json();
    assert.equal(cleared.examDate, null);
  } finally {
    t.close();
  }
});

test("slides list marks Moodle documents (still listed without pages) and documents carry a source", async () => {
  const t = await startApp({});
  try {
    const { course } = createCourse(t.storage.db, { title: "M" });
    const now = Date.now();
    t.storage.db.prepare(`INSERT INTO documents (id, course_id, filename, title, blob_sha, mime, type, type_source, status, page_count, created_at, updated_at)
      VALUES ('dm', ?, 'week1.md', 'Week 1', 'moodle:abc', 'text/markdown', 'slides', 'user', 'ready', 1, ?, ?)`).run(course.id, now, now);
    const { documents } = await (await fetch(`${t.base}/api/courses/${course.id}/slides`)).json();
    assert.equal(documents.length, 1);
    assert.equal(documents[0].source, "moodle");
    assert.equal(documents[0].hasPages, false);
    const list = await (await fetch(`${t.base}/api/courses/${course.id}/documents`)).json();
    assert.equal(list.documents[0].source, "moodle");
  } finally {
    t.close();
  }
});

test("Explain progress never leaks corrections and flags wrap-up as ready to finish", () => {
  const p = sessionProgress({
    covered: ["slope"], understanding: 0.6, turns: 2,
    gaps: [{ id: "g1", concept: "SECRET GAP", addressed: false }],
    errors: [{ id: "e1", correction: "SECRET FIX", addressed: true }, { id: "e2", correction: "x", addressed: false }],
    lastProbe: { strategy: "wrap_up", correctAnswer: "SECRET" }
  });
  assert.deepEqual(p, { understanding: 0.6, covered: ["slope"], openGapsCount: 1, openErrorsCount: 1, turns: 2, readyToFinish: true });
  assert.ok(!JSON.stringify(p).includes("SECRET"));
  assert.equal(sessionProgress({}).readyToFinish, false);
});

test("hint ladder is scoped to the page: turns of another page do not count, resetHints starts over", async () => {
  const seen = [];
  const t = await startApp({
    fetchImpl: mockFetch((url, init) => {
      seen.push(JSON.stringify(JSON.parse(init.body).messages));
      return chatResponse({ student_ink_reading: "", hint_level: 1, turn_stage: "hint_1", reply: { text: "Try isolating x. What do you get?", diagram: null, sources: [] } });
    })
  });
  try {
    const { course, notebook, page } = createCourse(t.storage.db, { title: "H" });
    const other = createPage(t.storage.db, notebook.id);
    for (let i = 0; i < 2; i++) await post(t.base, "/api/tutor", { pageId: page.id, text: `step ${i}` });
    await post(t.base, "/api/tutor", { pageId: other.id, text: "new problem" });
    assert.match(seen.at(-1), /Hints already given on the current problem: 0 of 3/);
    await post(t.base, "/api/tutor", { pageId: page.id, text: "again" });
    assert.match(seen.at(-1), /Hints already given on the current problem: 1 of 3/);
    await post(t.base, "/api/tutor", { pageId: page.id, text: "fresh", resetHints: true });
    assert.match(seen.at(-1), /Hints already given on the current problem: 0 of 3/);
    assert.ok(course.id);
  } finally {
    t.close();
  }
  assert.equal(hintsUsed([{ hint_level: 2 }, { hint_level: 0, turn_stage: null }]), 2);
});

test("Usage pricing falls back to the CHF table converted to USD when config.pricing is empty", () => {
  const p = usagePricing({ pricing: {}, usdToChf: 0.88, pricingChfPer1M: { "m": { input: 0.88, output: 1.76 } } });
  assert.equal(Math.round(p.m.inputPerMillion * 100) / 100, 1);
  assert.equal(Math.round(p.m.outputPerMillion * 100) / 100, 2);
  assert.deepEqual(usagePricing({ pricing: { x: { inputPerMillion: 1 } } }), { x: { inputPerMillion: 1 } });
  assert.ok(Object.keys(usagePricing(defaultConfig)).length > 0);
});
