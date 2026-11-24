// Mastery, exam attempts, grading and the attempts API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCourse, validatePageDoc } from "../lib/courses.js";
import * as repo from "../lib/exams/repo.js";
import { updateMastery, listMastery, weakTopics } from "../lib/mastery.js";
import { buildContext } from "../lib/grounding.js";
import { createLlm } from "../lib/llm.js";
import { KeyPool } from "../keyPool.js";
import { startApp, makeStorage, mockFetch, chatResponse, quietLogger, TINY_PNG } from "./helpers.js";

const config = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [], exams: { solves: 3, maxRegenerations: 2, duplicateJaccard: 0.6, duplicateCosine: 0.92 }, tutor: {}
};

test("mastery: first evidence sets the score, then EWMA with alpha 0.3; weak topics are the low scores, weakest first", () => {
  const storage = makeStorage();
  try {
    const { course } = createCourse(storage.db, { title: "C" });
    const db = storage.db;
    assert.equal(updateMastery(db, course.id, "t1", "Alpha", 0.5), 0.5);
    assert.ok(Math.abs(updateMastery(db, course.id, "t1", "Alpha", 1) - (0.3 * 1 + 0.7 * 0.5)) < 1e-9);
    updateMastery(db, course.id, "t2", "Beta", 0.2);
    updateMastery(db, course.id, "t3", "Gamma", 0.9);
    assert.deepEqual(weakTopics(db, course.id).map((t) => t.topicId), ["t2"]);   // t1 is 0.65, t3 is 0.9
    updateMastery(db, course.id, "t1", "Alpha", 0);
    assert.deepEqual(weakTopics(db, course.id).map((t) => t.topicId), ["t2", "t1"]);
    assert.equal(weakTopics(db, course.id, { minEvidence: 3 }).length, 1);
    assert.equal(listMastery(db, course.id).length, 3);
  } finally {
    storage.cleanup();
  }
});

// A ready exam with two questions (4 points each, topics t1 and t2) plus a scripted model.
function seed(storage) {
  const { course, notebook } = createCourse(storage.db, { title: "Analysis" });
  const map = { topics: [{ id: "t1", name: "Alpha", weight: 0.5, prerequisites: [] }, { id: "t2", name: "Beta", weight: 0.5, prerequisites: [] }], glossary: [], formulas: [] };
  storage.db.prepare("INSERT INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, 'h', 1)").run(course.id, JSON.stringify(map));
  const exam = repo.createExam(storage.db, { courseId: course.id, title: "Mock exam 1", preset: "full", options: {} });
  const ids = [];
  ["Alpha", "Beta"].forEach((topic, i) => {
    ids.push(repo.saveQuestion(storage.db, exam.id, {
      position: i + 1, slot: { label: `Question ${i + 1}` }, topicId: `t${i + 1}`, topicName: topic, points: 4, minutes: 10, type: "computation", difficulty: 3,
      statementMd: `Statement $x^2$ ${topic}`, subparts: [{ label: "a)", statementMd: "Compute", points: 4 }], solutionMd: "Steps",
      finalAnswers: [{ part: "a)", answer: "42" }], markingScheme: [{ part: "a)", criterion: "right answer", points: 4 }], verification: { status: "ok" }
    }));
  });
  repo.updateExam(storage.db, exam.id, { status: "ready", totalPoints: 8, minutes: 20 });
  return { course, notebook, exam, ids };
}

const png = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

function model(b = {}) {
  const calls = { read: 0, grade: 0 };
  const fn = mockFetch((url, init) => {
    const sys = JSON.parse(init.body).messages[0].content;
    if (sys.includes("transcribe a student's handwritten")) {
      calls.read++;
      if (b.failRead) return new Response("{}", { status: 400 });
      return chatResponse({ reading: "x = 42" });
    }
    if (sys.includes("You grade a student's answer")) {
      calls.grade++;
      return chatResponse({ criteria: [{ part: "a)", criterion: "right answer", max: 4, awarded: b.awarded ?? 3, comment: "ok" }], feedback: "Good work.", mistakes: [{ description: "slip", topic: "Alpha" }], readingIssues: "" });
    }
    return new Response("{}", { status: 500 });
  });
  fn.calls = calls;
  fn.b = b;   // mutable: tests flip behaviours
  return fn;
}

async function setup(b) {
  const fetchImpl = model(b);
  const t = await startApp({ config, fetchImpl });
  const s = seed(t.storage);
  const post = (path, body) => fetch(`${t.base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return { t, s, fetchImpl, post };
}

test("createAttempt makes the Exams notebook once and an exam page; the exam key is only valid on exam pages", async () => {
  const { t, s, post } = await setup();
  try {
    const first = await (await post(`/api/exams/${s.exam.id}/attempts`, { timed: true })).json();
    const second = await (await post(`/api/exams/${s.exam.id}/attempts`, {})).json();
    assert.notEqual(first.pageId, second.pageId);
    const books = t.storage.db.prepare("SELECT title FROM notebooks WHERE course_id = ?").all(s.course.id).map((r) => r.title);
    assert.equal(books.filter((x) => x === "Examens" || x === "Exams").length, 1);
    const page = t.storage.db.prepare("SELECT kind, title, doc FROM pages WHERE id = ?").get(first.pageId);
    assert.equal(page.kind, "exam");
    assert.equal(page.title, "Mock exam 1");
    assert.equal(JSON.parse(page.doc).exam.attemptId, first.attemptId);

    const doc = { v: 1, strokes: [], images: [], items: [], exam: { attemptId: "a", examId: "e", laidOut: true, zones: [{ questionId: "q", y0: 1, y1: 2 }] } };
    assert.equal(validatePageDoc(doc, null, { kind: "exam" }).value.exam.zones.length, 1);
    assert.equal(validatePageDoc(doc, null, { kind: "free" }).value.exam, undefined);
    assert.equal(validatePageDoc({ ...doc, exam: { attemptId: 1 } }, null, { kind: "exam" }).ok, false);
    assert.equal((await post("/api/exams/e_nope/attempts")).status, 404);
  } finally {
    t.close();
  }
});

test("submit: blank answers cost nothing; graded answers are clamped, totalled and update mastery; a second submit is 409", async () => {
  const { t, s, post, fetchImpl } = await setup({ awarded: 9 });   // the grader over-awards; it is clamped to 4
  try {
    const { attemptId } = await (await post(`/api/exams/${s.exam.id}/attempts`)).json();
    const res = await post(`/api/attempts/${attemptId}/submit`, { answers: [{ questionId: s.ids[0], inkImages: [png] }, { questionId: s.ids[1], inkImages: [] }] });
    assert.equal(res.status, 202);
    assert.equal((await post(`/api/attempts/${attemptId}/submit`, { answers: [] })).status, 409);
    await t.runner.drain();

    assert.deepEqual([fetchImpl.calls.read, fetchImpl.calls.grade], [1, 1]);   // the blank answer made no model call
    const out = await (await fetch(`${t.base}/api/attempts/${attemptId}`)).json();
    assert.equal(out.attempt.status, "graded");
    assert.equal(out.attempt.score, 4);
    assert.equal(out.attempt.maxScore, 8);
    const [a1, a2] = out.answers;
    assert.deepEqual([a1.status, a1.awarded, a1.reading, a1.feedback], ["graded", 4, "x = 42", "Good work."]);
    assert.deepEqual([a2.status, a2.awarded, a2.feedback], ["blank", 0, "No answer."]);
    assert.deepEqual(out.byTopic.map((x) => [x.topicName, x.awarded, x.points]), [["Alpha", 4, 4], ["Beta", 0, 4]]);

    const mastery = await (await fetch(`${t.base}/api/courses/${s.course.id}/mastery`)).json();
    assert.deepEqual(mastery.topics.map((m) => [m.topicName, m.score]), [["Beta", 0], ["Alpha", 1]]);

    // weak topics are given to the tutor with the course map text
    const pool = new KeyPool({ env: { GROQ_API_KEY_1: "k" }, config, fetchImpl: mockFetch(() => chatResponse({})), logger: quietLogger });
    t.storage.db.prepare("INSERT INTO chunks (id, course_id, level, title, text, content_hash, updated_at) VALUES ('c', ?, 'slide', 't', 'alpha beta', 'h', 1)").run(s.course.id);
    const ctx = await buildContext({ storage: t.storage, llm: createLlm({ pool, storage: t.storage, logger: quietLogger }), pool, config, logger: quietLogger }, { courseId: s.course.id, text: "alpha" });
    assert.match(ctx.mapText, /Weak topics of this student \(from mock exams\): Beta/);
  } finally {
    t.close();
  }
});

test("a grading job where every answer fails marks the attempt failed; retry grades again", async () => {
  const { t, s, post, fetchImpl } = await setup({ failRead: true });
  try {
    const { attemptId } = await (await post(`/api/exams/${s.exam.id}/attempts`)).json();
    await post(`/api/attempts/${attemptId}/submit`, { answers: [{ questionId: s.ids[0], inkImages: [png] }] });
    await t.runner.drain();
    const failed = await (await fetch(`${t.base}/api/attempts/${attemptId}`)).json();
    assert.equal(failed.attempt.status, "failed");
    assert.equal((await post(`/api/attempts/${attemptId}/retry`)).status, 202);
    fetchImpl.b.failRead = false;   // the model works now
    await t.runner.drain();
    const again = await (await fetch(`${t.base}/api/attempts/${attemptId}`)).json();
    assert.equal(again.attempt.status, "graded");
    assert.equal(again.attempt.score, 3);
  } finally {
    t.close();
  }
});

test("submit validates answers: unknown questions and non-image data are refused", async () => {
  const { t, s, post } = await setup();
  try {
    const { attemptId } = await (await post(`/api/exams/${s.exam.id}/attempts`)).json();
    assert.equal((await post(`/api/attempts/${attemptId}/submit`, { answers: [{ questionId: "q_nope", inkImages: [] }] })).status, 400);
    assert.equal((await post(`/api/attempts/${attemptId}/submit`, { answers: [{ questionId: s.ids[0], inkImages: ["data:text/plain;base64,AAAA"] }] })).status, 400);
    assert.equal((await post(`/api/attempts/${attemptId}/submit`, {})).status, 400);
    assert.equal((await post("/api/attempts/a_nope/submit", { answers: [] })).status, 404);
  } finally {
    t.close();
  }
});
