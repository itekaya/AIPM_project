// Knowledge layers: lecture notes, exercise knowledge, course map, chunks and the consolidate_course job.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JobRunner } from "../lib/jobs.js";
import { createLlm } from "../lib/llm.js";
import { KeyPool } from "../keyPool.js";
import { createCourse } from "../lib/courses.js";
import * as docs from "../lib/documents.js";
import { buildLectureNotes, getLectureNotes, lectureMarkdown } from "../lib/knowledge/lectures.js";
import { buildCourseMap, getCourseMap, matchTopicIds, computeWeights, compactMap } from "../lib/knowledge/courseMap.js";
import { rebuildChunks, splitText } from "../lib/knowledge/chunks.js";
import { createConsolidateHandler } from "../lib/knowledge/consolidate.js";
import courseMapPrompt from "../prompts/course_map.js";
import { makeStorage, mockFetch, chatResponse, quietLogger } from "./helpers.js";

function userText(init) {
  const u = JSON.parse(init.body).messages[1].content;
  return typeof u === "string" ? u : u.map((p) => p.text || "").join("\n");
}
const systemText = (init) => JSON.parse(init.body).messages[0].content;

// A model that answers every consolidation prompt in a plausible way.
function fakeModel() {
  const log = [];
  const fn = mockFetch((url, init) => {
    if (url.includes("/embed")) {
      const n = JSON.parse(init.body).input.length;
      log.push({ kind: "embed", n });
      return new Response(JSON.stringify({ data: Array.from({ length: n }, (_, index) => ({ index, embedding: [1, index + 1, 0] })) }), { status: 200 });
    }
    const sys = systemText(init);
    const text = userText(init);
    if (sys.includes("You write lecture notes")) {
      const m = text.match(/pages (\d+)-(\d+) of/);
      log.push({ kind: "map", from: Number(m[1]), to: Number(m[2]) });
      return chatResponse({ sections: [{ title: `Section ${m[1]}`, pageFrom: Number(m[1]), pageTo: Number(m[2]), bodyMd: `Notes ${m[1]} to ${m[2]} about derivatives.` }] });
    }
    if (sys.includes("overview of a lecture")) {
      log.push({ kind: "reduce" });
      return chatResponse({ overview_md: "This lecture covers derivatives.", key_points: ["$f'(x)$ is the slope"] });
    }
    if (sys.includes("You analyse university exercises")) {
      const ids = [...text.matchAll(/=== id: (\S+)/g)].map((m) => m[1]);
      log.push({ kind: "exercises", n: ids.length });
      return chatResponse({ exercises: ids.map((id) => ({ id, topics: ["Derivatives"], type: "computation", difficulty: 2, steps: ["a", "b"], points: null, minutes: 10, finalAnswer: null })) });
    }
    if (sys.includes("You build the map")) {
      log.push({ kind: "map_course" });
      const docId = text.match(/documentId: (\S+)/)?.[1];
      const exIds = [...text.matchAll(/^(x_\S+) \|/gm)].map((m) => m[1]);
      return chatResponse({
        topics: [{ name: "Derivatives", summary: "Slopes.", lectures: docId ? [{ documentId: docId, pageFrom: 1, pageTo: 2 }] : [], prerequisites: [] }],
        exerciseTopics: Object.fromEntries(exIds.map((id) => [id, "Derivatives"])),
        glossary: [{ term: "slope", definition: "Rate of change.", topic: "Derivatives" }],
        formulas: [{ name: "Derivative", latex: "f'(x)=\\lim\\frac{f(x+h)-f(x)}{h}", topic: "Derivatives" }]
      });
    }
    return new Response("{}", { status: 500 });
  });
  fn.log = log;
  return fn;
}

function setup({ embed = false } = {}) {
  const storage = makeStorage();
  const config = {
    providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", embeddingsEndpoint: "https://example.invalid/embed", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
    models: embed ? { embed: [{ provider: "groq", model: "emb" }] } : {},
    rateLimitErrorPatterns: []
  };
  const model = fakeModel();
  const pool = new KeyPool({ env: { GROQ_API_KEY_1: "k" }, config, fetchImpl: model, logger: quietLogger });
  const llm = createLlm({ pool, storage, logger: quietLogger });
  const { course } = createCourse(storage.db, { title: "Analysis" });
  const runner = new JobRunner({ storage, llm, pool, logger: quietLogger });
  runner.register("consolidate_course", createConsolidateHandler());
  let seq = 0;
  const addDoc = ({ type = "slides", filename = `doc${++seq}.pdf`, pages = 3, kind = "content" } = {}) => {
    const d = docs.createDocument(storage.db, { courseId: course.id, filename, blobSha: `fake-${filename}`, mime: "application/pdf", type, typeSource: "user" });
    docs.updateDocument(storage.db, d.id, { status: "ready", pageCount: pages });
    for (let p = 1; p <= pages; p++) docs.upsertSlideNote(storage.db, { documentId: d.id, page: p, title: `Slide ${p}`, kind, textMd: `Content of page ${p} on derivatives`, source: "text", promptVersion: 1 });
    return d;
  };
  const addExercises = (doc, rows) => docs.replaceExercises(storage.db, course.id, doc.id, rows.map((r, i) => ({
    sourceType: doc.type, label: `Exercice ${i + 1}`, labelKey: `ex ${i + 1}`, position: i, statementMd: `Compute the derivative ${i}`, pages: [1], ...r
  })));
  return { storage, db: storage.db, pool, llm, course, runner, model, addDoc, addExercises, ctx: { storage, llm } };
}

test("lecture notes: a 90-page document makes 2 map calls (40 + 50) and 1 reduce; unchanged notes cost nothing", async () => {
  const s = setup();
  try {
    const d = s.addDoc({ pages: 90 });
    const out = await buildLectureNotes(s.ctx, d.id);
    assert.deepEqual(out, { windows: 2, sections: 2 });
    assert.deepEqual(s.model.log.map((l) => l.kind), ["map", "map", "reduce"]);
    assert.deepEqual(s.model.log.filter((l) => l.kind === "map").map((l) => [l.from, l.to]), [[1, 40], [41, 90]]);
    const notes = getLectureNotes(s.db, d.id);
    assert.equal(notes.sections.length, 2);
    assert.match(lectureMarkdown(notes, "Lecture"), /## Section 41 \[p41–90\]/);

    s.model.log.length = 0;
    assert.deepEqual(await buildLectureNotes(s.ctx, d.id), { skipped: true });
    assert.equal(s.model.log.length, 0);

    // changing one page rebuilds
    docs.upsertSlideNote(s.db, { documentId: d.id, page: 3, title: "New", textMd: "Changed", source: "text", promptVersion: 1 });
    assert.ok(!(await buildLectureNotes(s.ctx, d.id)).skipped);
  } finally {
    s.storage.cleanup();
  }
});

test("course_map validate: merges duplicates, drops unknown prerequisites and 2-cycles, nulls unknown exercise topics", () => {
  const input = { courseTitle: "C", lectures: [{ documentId: "d1", title: "L", overview: "o", sections: [] }], exercises: [{ id: "x_1" }, { id: "x_2" }] };
  const res = courseMapPrompt.validate({
    topics: [
      { name: "Théorème de Bayes", summary: "A", lectures: [{ documentId: "d1", pageFrom: 1, pageTo: 3 }, { documentId: "nope", pageFrom: 1, pageTo: 2 }], prerequisites: ["Probabilités", "Unknown", "Théorème de Bayes"] },
      { name: "theoreme de bayes", summary: "B", lectures: [{ documentId: "d1", pageFrom: 5, pageTo: 6 }], prerequisites: [] },
      { name: "Probabilités", summary: "P", lectures: [], prerequisites: ["Théorème de Bayes"] }
    ],
    exerciseTopics: { x_1: "THEOREME DE BAYES", x_2: "Nothing" },
    glossary: [{ term: "t", definition: "d", topic: "Probabilités" }],
    formulas: []
  }, input);
  assert.ok(res.ok);
  const [bayes, proba] = res.value.topics;
  assert.equal(res.value.topics.length, 2);
  assert.equal(bayes.summary, "A");
  assert.deepEqual(bayes.lectures.map((l) => [l.documentId, l.pageFrom, l.pageTo]), [["d1", 1, 3], ["d1", 5, 6]]);
  assert.deepEqual(bayes.prerequisites, ["Probabilités"]);   // unknown and self dropped
  assert.deepEqual(proba.prerequisites, []);                  // the reverse edge would be a 2-cycle
  assert.deepEqual(res.value.exerciseTopics, { x_1: "Théorème de Bayes", x_2: null });
  assert.equal(res.value.glossary[0].topic, "Probabilités");
});

test("matchTopicIds keeps ids for case/accent differences and assigns new ids to new topics", () => {
  const old = { topics: [{ id: "t1", name: "Théorème de Bayes" }, { id: "t4", name: "Intégrales" }] };
  assert.deepEqual(matchTopicIds(old, ["theoreme de BAYES", "Dérivées", "integrales"]), ["t1", "t5", "t4"]);
  assert.deepEqual(matchTopicIds(null, ["A", "B"]), ["t1", "t2"]);
});

test("computeWeights follows the exam/exercise/slide formula and sums to 1", () => {
  const map = { topics: [
    { id: "t1", slideRefs: [{ documentId: "d", pageFrom: 1, pageTo: 6 }] },
    { id: "t2", slideRefs: [{ documentId: "d", pageFrom: 7, pageTo: 10 }] }
  ] };
  const exam = (topicId) => ({ sourceType: "past_exam", topicId });
  const ex = (topicId) => ({ sourceType: "exercises", topicId });
  const w = computeWeights(map, { totalSlidePages: 10, exercises: [exam("t1"), exam("t2"), exam("t2"), exam("t2"), ex("t1"), ex("t1"), ex("t2"), ex("t1")] });
  // t1: 0.6*0.25 + 0.3*0.75 + 0.1*0.6 = 0.435 ; t2: 0.6*0.75 + 0.3*0.25 + 0.1*0.4 = 0.565
  assert.ok(Math.abs(w.topics[0].weight - 0.435) < 1e-9);
  assert.ok(Math.abs(w.topics[1].weight - 0.565) < 1e-9);

  const noExam = computeWeights(map, { totalSlidePages: 10, exercises: [ex("t1"), ex("t2"), ex("t2"), ex("t2")] });
  // t1: 0.75*0.25 + 0.25*0.6 = 0.3375 ; t2: 0.75*0.75 + 0.25*0.4 = 0.6625
  assert.ok(Math.abs(noExam.topics[0].weight - 0.3375) < 1e-9);
  const slidesOnly = computeWeights(map, { totalSlidePages: 10, exercises: [] });
  assert.ok(Math.abs(slidesOnly.topics[0].weight - 0.6) < 1e-9);
  assert.ok(Math.abs(slidesOnly.topics.reduce((a, t) => a + t.weight, 0) - 1) < 1e-9);
});

test("buildCourseMap writes the map, exercise topics, stable ids on rebuild, and skips when nothing changed", async () => {
  const s = setup();
  try {
    const slides = s.addDoc({ pages: 3 });
    const sheet = s.addDoc({ type: "exercises", pages: 1 });
    s.addExercises(sheet, [{}, {}]);
    await buildLectureNotes(s.ctx, slides.id);
    for (const e of docs.listExercises(s.db, s.course.id)) {
      docs.setExerciseKnowledge(s.db, e.id, { topics: ["Derivatives"], type: "computation", difficulty: 1, steps: [], points: null, minutes: 5, finalAnswer: null }, "h");
    }
    const first = await buildCourseMap(s.ctx, s.course.id);
    assert.deepEqual(first, { topics: 1, version: 1 });
    const m = getCourseMap(s.db, s.course.id);
    assert.equal(m.map.topics[0].id, "t1");
    assert.equal(m.map.topics[0].weight, 1);
    assert.deepEqual(m.map.topics[0].slideRefs, [{ documentId: slides.id, pageFrom: 1, pageTo: 2 }]);
    assert.equal(m.map.glossary[0].topicId, "t1");
    assert.ok(docs.listExercises(s.db, s.course.id).every((e) => e.topicId === "t1"));
    assert.match(compactMap(m.map), /Derivatives/);

    const calls = s.model.log.length;
    assert.deepEqual(await buildCourseMap(s.ctx, s.course.id), { skipped: true });
    assert.equal(s.model.log.length, calls);
  } finally {
    s.storage.cleanup();
  }
});

test("rebuildChunks: deterministic ids, only a changed note changes its chunk, removed notes delete chunks", async () => {
  const s = setup();
  try {
    const d = s.addDoc({ pages: 3 });
    const first = rebuildChunks(s.db, s.course.id, { embedModel: "groq/emb" });
    assert.equal(first.upserted, 3);
    assert.equal(first.needEmbedding.length, 3);
    const before = Object.fromEntries(s.db.prepare("SELECT id, content_hash FROM chunks").all().map((r) => [r.id, r.content_hash]));
    assert.ok(`slide:${d.id}:1:0` in before);
    // pretend chunk 2 was embedded
    s.db.prepare("UPDATE chunks SET embedding = x'00', embed_model = 'groq/emb'").run();

    docs.upsertSlideNote(s.db, { documentId: d.id, page: 2, title: "Slide 2", textMd: "Different text", source: "text", promptVersion: 1 });
    const second = rebuildChunks(s.db, s.course.id, { embedModel: "groq/emb" });
    assert.equal(second.upserted, 1);
    assert.deepEqual(second.needEmbedding, [`slide:${d.id}:2:0`]);
    const after = Object.fromEntries(s.db.prepare("SELECT id, content_hash FROM chunks").all().map((r) => [r.id, r.content_hash]));
    const changed = Object.keys(after).filter((id) => after[id] !== before[id]);
    assert.deepEqual(changed, [`slide:${d.id}:2:0`]);

    s.db.prepare("DELETE FROM slide_notes WHERE document_id = ? AND page = 3").run(d.id);
    const third = rebuildChunks(s.db, s.course.id, { embedModel: null });
    assert.equal(third.deleted, 1);
    assert.equal(third.needEmbedding.length, 0);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS c FROM chunks").get().c, 2);
  } finally {
    s.storage.cleanup();
  }
});

test("splitText cuts on paragraphs and respects the limit", () => {
  const parts = splitText(["a".repeat(500), "b".repeat(500), "c".repeat(500)].join("\n\n"), 1100);
  assert.equal(parts.length, 2);
  assert.ok(parts.every((p) => p.length <= 1100));
  assert.ok(splitText("x".repeat(3000), 1000).every((p) => p.length <= 1000));
});

test("consolidate_course job: builds everything; without an embed role the embed stage is empty; a rerun makes no model calls", async () => {
  const s = setup();
  try {
    const slides = s.addDoc({ pages: 3 });
    const sheet = s.addDoc({ type: "exercises", pages: 1 });
    s.addExercises(sheet, [{}, {}, {}, {}, {}, {}]);
    const id = s.runner.enqueue("consolidate_course", { courseId: s.course.id, payload: { dedupeKey: "consolidate" } });
    await s.runner.drain();
    assert.equal(s.runner.status(id).status, "done");
    // 6 exercises -> batches of 5 and 1
    assert.deepEqual(s.model.log.filter((l) => l.kind === "exercises").map((l) => l.n), [5, 1]);
    assert.ok(getLectureNotes(s.db, slides.id));
    assert.ok(getCourseMap(s.db, s.course.id));
    assert.ok(s.db.prepare("SELECT COUNT(*) AS c FROM chunks").get().c > 0);
    assert.equal(s.model.log.filter((l) => l.kind === "embed").length, 0);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE stage = 'embed'").get().c, 0);

    const calls = s.model.log.length;
    s.runner.enqueue("consolidate_course", { courseId: s.course.id, payload: { dedupeKey: "consolidate" } });
    await s.runner.drain();
    assert.equal(s.model.log.length, calls);
  } finally {
    s.storage.cleanup();
  }
});

test("consolidate_course job: with an embed role chunks are embedded in batches of 64", async () => {
  const s = setup({ embed: true });
  try {
    s.addDoc({ pages: 130 });
    const id = s.runner.enqueue("consolidate_course", { courseId: s.course.id, payload: { dedupeKey: "consolidate" } });
    await s.runner.drain();
    assert.equal(s.runner.status(id).status, "done");
    const total = s.db.prepare("SELECT COUNT(*) AS c FROM chunks").get().c;
    assert.ok(total > 130);
    const embeds = s.model.log.filter((l) => l.kind === "embed");
    assert.equal(embeds.length, Math.ceil(total / 64));
    assert.ok(embeds.every((e) => e.n <= 64));
    assert.equal(s.db.prepare("SELECT COUNT(*) AS c FROM chunks WHERE embedding IS NOT NULL AND embed_model = 'groq/emb'").get().c, total);
  } finally {
    s.storage.cleanup();
  }
});

test("knowledge API: consolidate, map (404 until built), lecture notes and search", async () => {
  const { startApp } = await import("./helpers.js");
  const model = fakeModel();
  const t = await startApp({ fetchImpl: model });
  try {
    const created = await (await fetch(`${t.base}/api/courses`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "C" }) })).json();
    const id = created.course.id;
    assert.equal((await fetch(`${t.base}/api/courses/${id}/map`)).status, 404);
    assert.equal((await fetch(`${t.base}/api/courses/c_nope/consolidate`, { method: "POST" })).status, 404);

    const d = docs.createDocument(t.storage.db, { courseId: id, filename: "lec.pdf", blobSha: "fake", mime: "application/pdf", type: "slides", typeSource: "user" });
    docs.updateDocument(t.storage.db, d.id, { status: "ready", pageCount: 2 });
    for (let p = 1; p <= 2; p++) docs.upsertSlideNote(t.storage.db, { documentId: d.id, page: p, title: `S${p}`, textMd: "Derivatives measure change", source: "text", promptVersion: 1 });

    const start = await fetch(`${t.base}/api/courses/${id}/consolidate`, { method: "POST" });
    assert.equal(start.status, 202);
    await t.runner.drain();

    const map = await (await fetch(`${t.base}/api/courses/${id}/map`)).json();
    assert.equal(map.version, 1);
    assert.equal(map.map.topics[0].name, "Derivatives");
    const lecture = await (await fetch(`${t.base}/api/courses/${id}/lectures/${d.id}`)).json();
    assert.match(lecture.markdown, /This lecture covers derivatives/);

    const post = (body) => fetch(`${t.base}/api/courses/${id}/search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post({ query: "  " })).status, 400);
    const found = await (await post({ query: "derivatives change", k: 3 })).json();
    assert.ok(found.results.length > 0);
    assert.equal(found.results[0].ref.documentTitle, "lec.pdf");
  } finally {
    t.close();
  }
});
