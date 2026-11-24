// Ingestion: PDF rendering (real mupdf), the ingest_document job, resumability, fallbacks, classification, exercise pairing.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { JobRunner } from "../lib/jobs.js";
import { createLlm } from "../lib/llm.js";
import { KeyPool } from "../keyPool.js";
import { putBlob } from "../lib/blobs.js";
import { createCourse } from "../lib/courses.js";
import * as docs from "../lib/documents.js";
import * as realPdf from "../lib/ingest/pdf.js";
import { createIngestHandler } from "../lib/ingest/extract.js";
import { createPairHandler, segmentNotes } from "../lib/ingest/exercises.js";
import docPairing from "../prompts/doc_pairing.js";
import { makeStorage, mockFetch, chatResponse, quietLogger } from "./helpers.js";

const PDF = fs.readFileSync(fileURLToPath(new URL("./fixtures/two-pages.pdf", import.meta.url)));

after(() => realPdf.stopPdfWorker());

const baseConfig = (ingest = {}) => ({
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/groq", model: "test-model", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [],
  ingest: { batchPages: 4, textOnlyFastPath: true, textOnlyMinChars: 200, figurePathOps: 40, renderChunk: 20, maxUploadMb: 300, libreOfficePath: "", ...ingest }
});

// Parses a request the mocked provider received: system text, user text, number of images.
function readRequest(init) {
  const body = JSON.parse(init.body);
  const [system, user] = body.messages;
  const parts = Array.isArray(user.content) ? user.content : [{ type: "text", text: user.content }];
  return {
    system: system.content,
    text: parts.filter((p) => p.type === "text").map((p) => p.text).join("\n"),
    images: parts.filter((p) => p.type === "image_url").length
  };
}

const requestedPages = (text) => (text.match(/Attached pages: ([\d, ]+)/)?.[1] || "").split(",").map((s) => Number(s.trim())).filter(Boolean);

// A model that answers extraction, classification and pairing calls.
function fakeModel({ onExtract, classify, pairing, skipPages = [] } = {}) {
  const log = [];
  const fn = mockFetch((url, init) => {
    const req = readRequest(init);
    log.push(req);
    if (req.system.includes("You classify university course files")) return chatResponse(classify || { type: "slides", title: "T" });
    if (req.system.includes("You match exercise files")) return chatResponse(typeof pairing === "function" ? pairing(req) : pairing || { pairs: [] });
    const pages = requestedPages(req.text).filter((p) => !skipPages.includes(p));
    return chatResponse({
      pages: pages.map((page) => ({
        page, title: `Page ${page}`, kind: "content", text_md: `Notes of page ${page}`, figures: [], topics: ["derivatives"],
        exercise_parts: onExtract ? onExtract(page) : []
      }))
    });
  });
  fn.log = log;
  fn.skip = skipPages;   // mutable: empty it to let the model answer every page
  return fn;
}

function setup({ ingest, model = fakeModel(), pdf = realPdf } = {}) {
  const storage = makeStorage();
  const config = baseConfig(ingest);
  const pool = new KeyPool({ env: { GROQ_API_KEY_1: "k" }, config, fetchImpl: model, logger: quietLogger });
  const llm = createLlm({ pool, storage, logger: quietLogger });
  const make = () => {
    const runner = new JobRunner({ storage, llm, pool, logger: quietLogger, concurrency: 2, maxAttempts: 3 });
    runner.register("ingest_document", createIngestHandler({ config, getRunner: () => runner, pdf }));
    runner.register("pair_exercises", createPairHandler({ getRunner: () => runner }));
    return runner;
  };
  const { course } = createCourse(storage.db, { title: "Analysis" });
  const addDoc = ({ filename = "Serie_01.pdf", type = "exercises", typeSource = "filename", buffer = PDF } = {}) => {
    const { sha } = putBlob(storage, buffer, "application/pdf");
    return docs.createDocument(storage.db, { courseId: course.id, filename, blobSha: sha, mime: "application/pdf", type, typeSource });
  };
  return { storage, config, pool, llm, make, runner: make(), course, addDoc, model, db: storage.db };
}

const ingestJob = (s, doc, runner = s.runner) =>
  runner.enqueue("ingest_document", { courseId: s.course.id, payload: { documentId: doc.id, dedupeKey: doc.id } });

test("pdf worker: inspect and render the fixture", async () => {
  assert.deepEqual(await realPdf.inspectPdf(PDF), { pageCount: 2 });
  const pages = await realPdf.renderRange(PDF, 1, 2);
  assert.equal(pages.length, 2);
  for (const p of pages) {
    assert.ok(p.width <= 1600 && p.height <= 1600);
    assert.equal(p.jpeg[0], 0xff);
    assert.equal(p.jpeg[1], 0xd8);
    assert.equal(p.hasImages, false);
  }
  assert.match(pages[0].text, /Exercice 1/);
  assert.match(pages[1].text, /Exercice 2/);
  await assert.rejects(realPdf.inspectPdf(Buffer.from("not a pdf at all")));
});

test("ingest_document: text fast path renders pages, writes notes, document becomes ready", async () => {
  const s = setup();
  try {
    const doc = s.addDoc();
    const jobId = ingestJob(s, doc);
    await s.runner.drain();

    const job = s.runner.status(jobId);
    assert.equal(job.status, "done");
    assert.deepEqual(job.result, { pages: 2, visionPages: 0, textPages: 2, fallbackPages: 0 });
    const after = docs.getDocument(s.db, doc.id);
    assert.equal(after.status, "ready");
    assert.equal(after.pageCount, 2);
    assert.equal(docs.listDocPages(s.db, doc.id).length, 2);
    const notes = docs.getSlideNotes(s.db, doc.id);
    assert.equal(notes.length, 2);
    assert.ok(notes.every((n) => n.source === "text"));
    // both text pages went to the model in one request, without images
    const extracts = s.model.log.filter((r) => r.system.includes("text layer from each PDF page") || r.system.includes("no image"));
    assert.equal(extracts.length, 1);
    assert.equal(extracts[0].images, 0);
    assert.deepEqual(requestedPages(extracts[0].text), [1, 2]);
  } finally {
    s.storage.cleanup();
  }
});

test("ingest_document: pages with figures go to the vision model, others to the text model", async () => {
  // Page 2 is reported as having an image, page 1 stays on the text path.
  const pdf = {
    ...realPdf,
    renderRange: async (...args) => (await realPdf.renderRange(...args)).map((p) => (p.page === 2 ? { ...p, hasImages: true } : p))
  };
  const s = setup({ pdf });
  try {
    const doc = s.addDoc();
    ingestJob(s, doc);
    await s.runner.drain();
    const notes = docs.getSlideNotes(s.db, doc.id);
    assert.deepEqual(notes.map((n) => n.source), ["text", "vision"]);
    const vision = s.model.log.filter((r) => r.images > 0);
    assert.equal(vision.length, 1);
    assert.equal(vision[0].images, 1);
    assert.deepEqual(requestedPages(vision[0].text), [2]);
  } finally {
    s.storage.cleanup();
  }
});

test("ingest_document: with the fast path off every page uses vision, batched", async () => {
  const s = setup({ ingest: { textOnlyFastPath: false, batchPages: 4 } });
  try {
    const doc = s.addDoc();
    ingestJob(s, doc);
    await s.runner.drain();
    const vision = s.model.log.filter((r) => r.images > 0);
    assert.equal(vision.length, 1);
    assert.equal(vision[0].images, 2);
    assert.ok(docs.getSlideNotes(s.db, doc.id).every((n) => n.source === "vision"));
  } finally {
    s.storage.cleanup();
  }
});

test("ingest_document: resumes after a restart without rendering finished pages again", async () => {
  let renderCalls = 0;
  const pdf = { ...realPdf, renderRange: (...args) => (renderCalls++, realPdf.renderRange(...args)) };
  const s = setup({ pdf });
  try {
    const doc = s.addDoc();
    const jobId = ingestJob(s, doc);
    // run until the extract stage has been planned, then "crash"
    while (s.runner.status(jobId).stage !== "extract") await s.runner.runOnce();
    assert.equal(renderCalls, 1);
    assert.equal(docs.getSlideNotes(s.db, doc.id).length, 0);

    const restarted = s.make();
    restarted.recover();
    await restarted.drain();
    assert.equal(restarted.status(jobId).status, "done");
    assert.equal(renderCalls, 1);
    assert.equal(docs.listDocPages(s.db, doc.id).length, 2);
    assert.equal(docs.getSlideNotes(s.db, doc.id).length, 2);
    assert.equal(docs.getDocument(s.db, doc.id).status, "ready");

    // A second ingestion finds current notes and asks the model for nothing.
    const callsBefore = s.model.log.length;
    ingestJob(s, doc, restarted);
    await restarted.drain();
    assert.equal(s.model.log.length, callsBefore);
    assert.equal(renderCalls, 1);
  } finally {
    s.storage.cleanup();
  }
});

test("ingest_document: pages the model keeps omitting get a text-layer fallback and the document fails", async () => {
  const s = setup({ model: fakeModel({ skipPages: [2] }) });
  try {
    const doc = s.addDoc();
    const jobId = ingestJob(s, doc);
    await s.runner.drain();
    // the single text batch [1, 2] fails three times (each with one retry inside the llm layer)
    const notes = docs.getSlideNotes(s.db, doc.id);
    assert.equal(notes.length, 2);
    assert.ok(notes.every((n) => n.source === "text_layer_fallback"));
    assert.match(notes[1].textMd, /Exercice 2/);
    const after = docs.getDocument(s.db, doc.id);
    assert.equal(after.status, "failed");
    assert.match(after.error, /could not read this document/);
    assert.equal(s.runner.status(jobId).status, "done");

    // Retrying with a working model fills the pages in properly.
    s.model.log.length = 0;
    const retry = s.make();
    s.model.skip.length = 0;
    docs.updateDocument(s.db, doc.id, { status: "queued" });
    ingestJob(s, doc, retry);
    await retry.drain();
    assert.ok(docs.getSlideNotes(s.db, doc.id).every((n) => n.source === "text"));
    assert.equal(docs.getDocument(s.db, doc.id).status, "ready");
  } finally {
    s.storage.cleanup();
  }
});

test("ingest_document: unreadable files fail with a readable error", async () => {
  const s = setup();
  try {
    const doc = s.addDoc({ filename: "broken.pdf", buffer: Buffer.from("this is not a pdf") });
    const jobId = ingestJob(s, doc);
    await s.runner.drain();
    const after = docs.getDocument(s.db, doc.id);
    assert.equal(after.status, "failed");
    assert.match(after.error, /could not be opened/);
    assert.equal(s.runner.status(jobId).status, "done");
    assert.equal(s.model.log.length, 0);
  } finally {
    s.storage.cleanup();
  }
});

test("classify: an unconfident file name asks the model; a user-set type is kept", async () => {
  const s = setup({ model: fakeModel({ classify: { type: "exercises", title: "Série 1" } }) });
  try {
    const scan = s.addDoc({ filename: "scan.pdf", type: "other", typeSource: "auto" });
    ingestJob(s, scan);
    await s.runner.drain();
    const after = docs.getDocument(s.db, scan.id);
    assert.equal(after.type, "exercises");
    assert.equal(after.typeSource, "model");
    assert.equal(after.title, "Série 1");
    assert.equal(s.model.log.filter((r) => r.system.includes("You classify")).length, 1);

    s.model.log.length = 0;
    const mine = s.addDoc({ filename: "scan2.pdf", type: "slides", typeSource: "user", buffer: Buffer.concat([PDF, Buffer.from("\n%different")]) });
    ingestJob(s, mine);
    await s.runner.drain();
    assert.equal(s.model.log.filter((r) => r.system.includes("You classify")).length, 0);
    assert.equal(docs.getDocument(s.db, mine.id).type, "slides");
    assert.equal(docs.getDocument(s.db, mine.id).typeSource, "user");
  } finally {
    s.storage.cleanup();
  }
});

// ---------- exercises ----------

function addReadyDoc(s, { filename, type, parts }) {
  const doc = docs.createDocument(s.db, { courseId: s.course.id, filename, blobSha: `fake-${filename}`, mime: "application/pdf", type, typeSource: "user" });
  docs.updateDocument(s.db, doc.id, { status: "ready", pageCount: parts.length });
  parts.forEach((exerciseParts, i) => docs.upsertSlideNote(s.db, { documentId: doc.id, page: i + 1, exerciseParts, source: "text", promptVersion: 1 }));
  return doc;
}
const part = (label, role, textMd) => ({ label, role, textMd });

test("segmentNotes: continuation parts join the previous exercise", () => {
  const groups = segmentNotes([
    { page: 1, exerciseParts: [part("Exercice 1", "statement", "a")] },
    { page: 2, exerciseParts: [part("", "statement", "b"), part("Exercice 2", "statement", "c")] },
    { page: 3, exerciseParts: [part("Exercice 1 b)", "statement", "d")] }
  ]);
  assert.deepEqual(groups.map((g) => [g.key, g.textMd, g.pages]), [["ex 1", "a\n\nb\n\nd", [1, 2, 3]], ["ex 2", "c", [2]]]);
});

test("pair_exercises: pairs by label across files, and splits continuation pages", async () => {
  let asked = null;
  const s = setup({ model: fakeModel({ pairing: (req) => (asked = JSON.parse(req.text), { pairs: [{ statementDocId: asked[0].id, solutionDocId: asked[1].id, confidence: 0.9 }] }) }) });
  try {
    addReadyDoc(s, { filename: "serie1.pdf", type: "exercises", parts: [[part("Exercice 1", "statement", "stmt 1")], [part("", "statement", "stmt 1 more"), part("Exercice 2", "statement", "stmt 2")]] });
    addReadyDoc(s, { filename: "corrige1.pdf", type: "solutions", parts: [[part("Exercice 2", "solution", "sol 2"), part("Exercice 1", "solution", "sol 1")]] });
    s.runner.enqueue("pair_exercises", { courseId: s.course.id, payload: { dedupeKey: "pair" } });
    await s.runner.drain();

    const list = docs.listExercises(s.db, s.course.id);
    assert.equal(list.length, 2);
    assert.equal(list[0].statementMd, "stmt 1\n\nstmt 1 more");
    assert.deepEqual(list[0].pages, [1, 2]);
    assert.equal(list[0].solutionMd, "sol 1");
    assert.equal(list[0].pairMethod, "label");
    assert.equal(list[1].solutionMd, "sol 2");
    assert.deepEqual(asked.map((d) => d.labels), [["Exercice 1", "Exercice 2"], ["Exercice 2", "Exercice 1"]]);
  } finally {
    s.storage.cleanup();
  }
});

test("pair_exercises: falls back to order when no label matches and counts are equal", async () => {
  const s = setup({ model: fakeModel({ pairing: (req) => { const d = JSON.parse(req.text); return { pairs: [{ statementDocId: d[0].id, solutionDocId: d[1].id, confidence: 0.8 }] }; } }) });
  try {
    addReadyDoc(s, { filename: "exam.pdf", type: "past_exam", parts: [[part("Exercice 1", "statement", "q1"), part("Exercice 2", "statement", "q2")]] });
    addReadyDoc(s, { filename: "exam-sol.pdf", type: "past_exam_solutions", parts: [[part("Corrigé A", "solution", "a1"), part("Corrigé B", "solution", "a2")]] });
    s.runner.enqueue("pair_exercises", { courseId: s.course.id, payload: { dedupeKey: "pair" } });
    await s.runner.drain();
    const list = docs.listExercises(s.db, s.course.id);
    assert.deepEqual(list.map((e) => [e.solutionMd, e.pairMethod]), [["a1", "order"], ["a2", "order"]]);
  } finally {
    s.storage.cleanup();
  }
});

test("pair_exercises: a file with exercises and solutions pairs itself without a model call", async () => {
  const s = setup();
  try {
    addReadyDoc(s, {
      filename: "td.pdf", type: "exercises_with_solutions",
      parts: [[part("Exercice 1", "statement", "q1"), part("Exercice 1", "solution", "a1"), part("Exercice 2", "statement", "q2")]]
    });
    s.runner.enqueue("pair_exercises", { courseId: s.course.id, payload: { dedupeKey: "pair" } });
    await s.runner.drain();
    const list = docs.listExercises(s.db, s.course.id);
    assert.deepEqual(list.map((e) => [e.label, e.solutionMd, e.pairMethod]), [["Exercice 1", "a1", "same_doc"], ["Exercice 2", null, null]]);
    assert.equal(list[0].solutionDocumentId, list[0].documentId);
    assert.equal(s.model.log.length, 0);
  } finally {
    s.storage.cleanup();
  }
});

test("ingesting an exercise sheet queues pairing; pairing result survives for exercises without solutions", async () => {
  const s = setup({ model: fakeModel({ onExtract: (page) => [{ label: `Exercice ${page}`, role: "statement", text_md: `statement ${page}` }] }) });   // the model replies in snake_case
  try {
    const doc = s.addDoc();
    ingestJob(s, doc);
    await s.runner.drain();   // runs ingest, then the pair job it queued
    const list = docs.listExercises(s.db, s.course.id);
    assert.deepEqual(list.map((e) => [e.label, e.solutionMd]), [["Exercice 1", null], ["Exercice 2", null]]);
  } finally {
    s.storage.cleanup();
  }
});

test("doc_pairing validate: drops incompatible types, low confidence and reused documents", () => {
  const input = { docs: [
    { id: "a", type: "exercises" }, { id: "b", type: "solutions" }, { id: "c", type: "solutions" }, { id: "d", type: "past_exam" }
  ] };
  const res = docPairing.validate({ pairs: [
    { statementDocId: "a", solutionDocId: "b", confidence: 0.6 },
    { statementDocId: "a", solutionDocId: "c", confidence: 0.9 },
    { statementDocId: "d", solutionDocId: "b", confidence: 0.9 },
    { statementDocId: "zz", solutionDocId: "b", confidence: 0.9 }
  ] }, input);
  assert.deepEqual(res.value.pairs.map((p) => [p.statementDocId, p.solutionDocId]), [["a", "c"]]);
});
