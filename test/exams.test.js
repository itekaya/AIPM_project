// Mock exams: profile, verification decisions, question production, the generation job and the API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JobRunner } from "../lib/jobs.js";
import { createLlm } from "../lib/llm.js";
import { KeyPool } from "../keyPool.js";
import { createCourse } from "../lib/courses.js";
import * as docs from "../lib/documents.js";
import * as repo from "../lib/exams/repo.js";
import { buildProfile } from "../lib/exams/profile.js";
import { decide } from "../lib/exams/verify.js";
import { produceQuestion } from "../lib/exams/generate.js";
import { createExamHandler } from "../lib/exams/job.js";
import { jaccard } from "../lib/exams/similarity.js";
import profilePrompt from "../prompts/exam_profile.js";
import { startApp, makeStorage, mockFetch, chatResponse, quietLogger } from "./helpers.js";

const config = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [], exams: { solves: 3, maxRegenerations: 2, duplicateJaccard: 0.6, duplicateCosine: 0.92 }
};
const sys = (init) => JSON.parse(init.body).messages[0].content;
const usr = (init) => {
  const u = JSON.parse(init.body).messages[1].content;
  return typeof u === "string" ? u : u.map((p) => p.text || "").join("\n");
};

const question = (topic, extra = {}) => ({
  statementMd: `Context about ${topic}`, subparts: [{ label: "a)", statementMd: `Compute something on ${topic}`, points: 4 }],
  solutionMd: "Steps", finalAnswers: [{ part: "a)", answer: `ANS-${topic}` }], markingScheme: [{ part: "a)", criterion: "right", points: 4 }], estimatedMinutes: 10, ...extra
});
const part = (o = {}) => ({ part: "a)", checkable: true, agreeWithReference: 3, majorityAlternative: null, majorityAlternativeCount: 0, illPosedCount: 0, issues: [], ...o });

// A scriptable model: behaviours are functions of the request, calls are counted per prompt.
function fakeModel(b = {}) {
  const calls = { profile: 0, generate: [], solve: 0, judge: 0, repair: 0 };
  const fn = mockFetch((url, init) => {
    const s = sys(init);
    const u = usr(init);
    if (s.includes("analyse a university course's past exams")) {
      calls.profile++;
      return chatResponse(b.profile || { durationMinutes: 9999, totalPoints: 1, questionCount: { min: 9, max: 2 }, structure: [], typeMix: { computation: 3, proof: 1 }, difficultyMean: 9, subpartsTypical: 3, language: "en" });
    }
    if (s.includes("You write exam questions")) {
      calls.generate.push(u);
      const topic = u.match(/Topic: ([^\n —]+)/)?.[1] || "T";
      return chatResponse(b.generate ? b.generate(topic, calls.generate.length, u) : question(topic));
    }
    if (s.includes("strong student")) {
      calls.solve++;
      const part = "a)";
      return chatResponse({ work: "w", answers: [{ part, answer: "x", illPosed: false, issue: "" }] });
    }
    if (s.includes("You compare final answers")) {
      calls.judge++;
      const j = b.judge ? b.judge(u, calls.judge) : { parts: [part()], referenceWrong: false, summary: "" };
      return chatResponse(j);
    }
    if (s.includes("You fix a flawed exam")) {
      calls.repair++;
      return chatResponse(b.repair ? b.repair(u) : question("Fixed"));
    }
    return new Response("{}", { status: 500 });
  });
  fn.calls = calls;
  return fn;
}

function world(behaviour) {
  const storage = makeStorage();
  const model = fakeModel(behaviour);
  const pool = new KeyPool({ env: { GROQ_API_KEY_1: "k" }, config, fetchImpl: model, logger: quietLogger });
  const llm = createLlm({ pool, storage, logger: quietLogger });
  const { course } = createCourse(storage.db, { title: "Analysis" });
  const names = ["Alpha", "Beta", "Gamma"];
  const map = { topics: names.map((n, i) => ({ id: `t${i + 1}`, name: n, summary: `${n} summary`, docs: [], slideRefs: [], weight: 1 / 3, prerequisites: [] })), glossary: [], formulas: [] };
  storage.db.prepare("INSERT INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, 'h', 1)").run(course.id, JSON.stringify(map));
  const deps = { storage, llm, pool, config, logger: quietLogger };
  const runner = new JobRunner({ storage, llm, pool, logger: quietLogger });
  runner.register("exam_generate", createExamHandler({ config }));
  return { storage, db: storage.db, model, llm, pool, course, deps, runner, map };
}
const slot = (o = {}) => ({ index: 0, label: "Exercice 1", topicId: "t1", topicName: "Alpha", type: "computation", difficulty: 3, points: 8, minutes: 20, subparts: 1, ...o });
const profileOf = (o = {}) => ({ ...profilePrompt.validate({}).value, language: "en", tone: "formal", formatting: "numbered", pointScheme: "brackets", ...o });

test("profile: no past exams gives the default profile without a model call; with exams values are validated and clamped; unchanged inputs are not rebuilt", async () => {
  const w = world();
  try {
    const def = await buildProfile(w.deps, w.course.id);
    assert.equal(def.basis, "default");
    assert.equal(w.model.calls.profile, 0);

    const exam = docs.createDocument(w.db, { courseId: w.course.id, filename: "exam.pdf", blobSha: "e", mime: "application/pdf", type: "past_exam", typeSource: "user" });
    docs.updateDocument(w.db, exam.id, { status: "ready" });
    docs.replaceExercises(w.db, w.course.id, exam.id, [{ sourceType: "past_exam", label: "Exercice 1", labelKey: "ex 1", position: 0, statementMd: "Compute", pages: [1], solutionMd: "Done" }]);
    const p = await buildProfile(w.deps, w.course.id);
    assert.equal(w.model.calls.profile, 1);
    assert.equal(p.basis, "past_exams");
    assert.equal(p.durationMinutes, 300);                       // clamped
    assert.equal(p.difficultyMean, 5);
    assert.ok(p.questionCount.min <= p.questionCount.max);
    assert.ok(Math.abs(Object.values(p.typeMix).reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.equal(p.language, "en");

    await buildProfile(w.deps, w.course.id);
    assert.equal(w.model.calls.profile, 1);
  } finally {
    w.storage.cleanup();
  }
});

test("verification decisions: ok, repair, reject, non-checkable parts", () => {
  const sub = [{ label: "a)" }];
  assert.equal(decide({ parts: [part()], referenceWrong: false }, sub).status, "ok");
  assert.equal(decide({ parts: [part({ agreeWithReference: 2 })], referenceWrong: false }, sub).status, "ok");
  assert.equal(decide({ parts: [part({ agreeWithReference: 0, majorityAlternative: "7", majorityAlternativeCount: 2 })], referenceWrong: false }, sub).status, "repair");
  assert.equal(decide({ parts: [part({ agreeWithReference: 2, illPosedCount: 0 })], referenceWrong: true, summary: "wrong" }, sub).status, "repair");
  assert.equal(decide({ parts: [part({ agreeWithReference: 1, illPosedCount: 1, issues: ["data missing"] })], referenceWrong: false }, sub).status, "repair");
  assert.equal(decide({ parts: [part({ agreeWithReference: 1 })], referenceWrong: false }, sub).status, "reject");
  assert.equal(decide({ parts: [part({ agreeWithReference: 3, illPosedCount: 2 })], referenceWrong: false }, sub).status, "reject");
  assert.equal(decide({ parts: [part({ checkable: false, agreeWithReference: 0 })], referenceWrong: false }, sub).status, "ok");
  assert.equal(decide({ parts: [part({ checkable: false, illPosedCount: 2 })], referenceWrong: false }, sub).status, "reject");
  assert.equal(decide({ parts: [], referenceWrong: false }, sub).status, "reject");
});

test("produceQuestion: ok path makes 1 generate, 3 solve and 1 judge call", async () => {
  const w = world();
  try {
    const exam = repo.createExam(w.db, { courseId: w.course.id, title: "t", preset: "full", options: {} });
    const q = await produceQuestion(w.deps, { exam, slot: slot(), profile: profileOf(), courseId: w.course.id });
    assert.equal(q.dropped, undefined);
    assert.equal(q.verification.status, "ok");
    assert.equal(q.subparts[0].points, 8);   // rescaled to the slot's points
    assert.equal(q.markingScheme[0].points, 8);
    assert.deepEqual([w.model.calls.generate.length, w.model.calls.solve, w.model.calls.judge, w.model.calls.repair], [1, 3, 1, 0]);
  } finally {
    w.storage.cleanup();
  }
});

test("produceQuestion: a repairable question is repaired and re-verified", async () => {
  const w = world({ judge: (u, n) => ({ parts: [n === 1 ? part({ agreeWithReference: 0, majorityAlternative: "7", majorityAlternativeCount: 2 }) : part()], referenceWrong: false, summary: "" }) });
  try {
    const exam = repo.createExam(w.db, { courseId: w.course.id, title: "t", preset: "full", options: {} });
    const q = await produceQuestion(w.deps, { exam, slot: slot(), profile: profileOf(), courseId: w.course.id });
    assert.equal(q.verification.repaired, true);
    assert.match(q.statementMd, /Fixed/);
    assert.equal(w.model.calls.repair, 1);
    assert.equal(w.model.calls.judge, 2);
  } finally {
    w.storage.cleanup();
  }
});

test("produceQuestion: a near-duplicate is regenerated with the duplicate listed; exhausting attempts drops the question", async () => {
  const w = world({ generate: (topic, n) => (n === 1 ? question("Alpha", { statementMd: "integral of sin x over zero to pi equals two" , subparts: [{ label: "a)", statementMd: "compute the integral of sin x over zero to pi", points: 4 }] }) : question(`Alpha${n}`)) });
  try {
    const sheet = docs.createDocument(w.db, { courseId: w.course.id, filename: "s.pdf", blobSha: "s", mime: "application/pdf", type: "exercises", typeSource: "user" });
    docs.updateDocument(w.db, sheet.id, { status: "ready" });
    const existing = "integral of sin x over zero to pi equals two\ncompute the integral of sin x over zero to pi";
    docs.replaceExercises(w.db, w.course.id, sheet.id, [{ sourceType: "exercises", label: "Exercice 5", labelKey: "ex 5", position: 0, statementMd: existing, pages: [1] }]);
    w.db.prepare(`INSERT INTO chunks (id, course_id, level, document_id, exercise_id, title, text, content_hash, updated_at)
      VALUES ('exercise:x:0', ?, 'exercise', ?, 'x_1', 'Exercice 5', ?, 'h', 1)`).run(w.course.id, sheet.id, existing);
    const exam = repo.createExam(w.db, { courseId: w.course.id, title: "t", preset: "full", options: {} });
    const q = await produceQuestion(w.deps, { exam, slot: slot(), profile: profileOf(), courseId: w.course.id });
    assert.equal(q.dropped, undefined);
    assert.equal(w.model.calls.generate.length, 2);
    assert.match(w.model.calls.generate[1], /rejected as too similar[\s\S]*integral of sin x/);
  } finally {
    w.storage.cleanup();
  }

  const bad = world({ judge: () => ({ parts: [part({ agreeWithReference: 0 })], referenceWrong: false, summary: "" }) });
  try {
    const exam = repo.createExam(bad.db, { courseId: bad.course.id, title: "t", preset: "full", options: {} });
    const q = await produceQuestion(bad.deps, { exam, slot: slot(), profile: profileOf(), courseId: bad.course.id });
    assert.equal(q.dropped, true);
    assert.match(q.reason, /do not agree/);
    assert.equal(bad.model.calls.generate.length, 3);   // 1 + maxRegenerations
  } finally {
    bad.storage.cleanup();
  }
});

test("jaccard of token lists", () => {
  assert.equal(jaccard(["a", "b"], ["a", "b"]), 1);
  assert.equal(jaccard(["a"], ["b"]), 0);
  assert.equal(jaccard([], ["b"]), 0);
});

test("exam_generate job: a dropped question is left out, the rest renumbered, totals and notes set", async () => {
  const w = world({ judge: (u) => ({ parts: [part(u.includes("ANS-Beta") ? { agreeWithReference: 0 } : {})], referenceWrong: false, summary: "" }) });
  try {
    const exam = repo.createExam(w.db, { courseId: w.course.id, title: "…", preset: "full", options: {} });
    // all three topics sampled, 3 questions
    w.db.prepare("INSERT INTO exam_profiles (course_id, profile, source_hash, prompt_version, updated_at) VALUES (?, ?, ?, ?, 1)")
      .run(w.course.id, JSON.stringify(profileOf({ questionCount: { min: 3, max: 3 }, durationMinutes: 90, totalPoints: 30, basis: "past_exams" })), "stale", 1);
    // an outdated hash would rebuild the profile with the model, so store the current hash
    const { profileSourceHash } = await import("../lib/exams/profile.js");
    w.db.prepare("UPDATE exam_profiles SET source_hash = ?, prompt_version = ?").run(profileSourceHash(w.db, w.course.id), profilePrompt.version);

    const jobId = w.runner.enqueue("exam_generate", { courseId: w.course.id, payload: { examId: exam.id } });
    await w.runner.drain();
    assert.equal(w.runner.status(jobId).status, "done");
    const done = repo.getExam(w.db, exam.id, { withSolutions: true });
    assert.equal(done.status, "ready");
    assert.equal(done.questions.length, 2);
    assert.deepEqual(done.questions.map((q) => q.position), [1, 2]);
    assert.deepEqual(done.questions.map((q) => q.slot.label), ["Question 1", "Question 2"]);
    assert.ok(!done.questions.some((q) => q.topicName === "Beta"));
    assert.equal(done.totalPoints, done.questions.reduce((a, q) => a + q.points, 0));
    assert.equal(done.notes.length, 1);
    assert.match(done.notes[0].reason, /do not agree/);
    assert.match(done.title, /Mock exam 1/);
    assert.equal(done.questions[0].verification.status, "ok");
  } finally {
    w.storage.cleanup();
  }
});

test("exams API: needs a course map; solutions are hidden unless asked for; list and delete", async () => {
  const model = fakeModel();
  const t = await startApp({ config, fetchImpl: model });
  try {
    const created = await (await fetch(`${t.base}/api/courses`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "C" }) })).json();
    const id = created.course.id;
    const post = (body) => fetch(`${t.base}/api/courses/${id}/exams`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const noMap = await post({ preset: "full" });
    assert.equal(noMap.status, 400);
    assert.match((await noMap.json()).error, /Build the course knowledge first/);

    const map = { topics: [{ id: "t1", name: "Alpha", summary: "", docs: [], slideRefs: [], weight: 1, prerequisites: [] }], glossary: [], formulas: [] };
    t.storage.db.prepare("INSERT INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, 'h', 1)").run(id, JSON.stringify(map));
    assert.equal((await post({ preset: "topic" })).status, 400);   // topic exams need a topic
    const res = await post({ preset: "quiz" });
    assert.equal(res.status, 201);
    const { exam } = await res.json();
    await t.runner.drain();

    const hidden = (await (await fetch(`${t.base}/api/exams/${exam.id}`)).json()).exam;
    assert.equal(hidden.status, "ready");
    assert.ok(hidden.questions.length > 0);
    assert.equal(hidden.questions[0].solutionMd, undefined);
    assert.equal(hidden.questions[0].markingScheme, undefined);
    const shown = (await (await fetch(`${t.base}/api/exams/${exam.id}?solutions=1`)).json()).exam;
    assert.ok(shown.questions[0].solutionMd);
    assert.equal(shown.questions[0].verification.status, "ok");

    const list = await (await fetch(`${t.base}/api/courses/${id}/exams`)).json();
    assert.equal(list.exams.length, 1);
    assert.equal(list.exams[0].questionCount, hidden.questions.length);
    assert.equal((await fetch(`${t.base}/api/exams/${exam.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${t.base}/api/exams/${exam.id}`)).status, 404);
  } finally {
    t.close();
  }
});
