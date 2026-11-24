// Turns (per-notebook history), course grounding and the grounded /api/tutor flow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, mockFetch, chatResponse, makeStorage, quietLogger } from "./helpers.js";
import { createCourse, deletePage, createPage } from "../lib/courses.js";
import { addTurn, recentTurns } from "../lib/turns.js";
import * as docs from "../lib/documents.js";
import { buildContext } from "../lib/grounding.js";
import { createLlm } from "../lib/llm.js";
import { KeyPool } from "../keyPool.js";
import { validateTutorReply, buildUserContent } from "../tutor.js";

const IMG = "data:image/png;base64,iVBORw0KGgo=";

test("turns: oldest first, limited, filtered by mode, and kept when a page is deleted", () => {
  const storage = makeStorage();
  try {
    const { notebook, page } = createCourse(storage.db, { title: "C" });
    const p2 = createPage(storage.db, notebook.id, {});
    for (let i = 1; i <= 5; i++) addTurn(storage.db, { notebookId: notebook.id, pageId: i % 2 ? page.id : p2.id, student: `q${i}`, tutor: `a${i}`, hadDiagram: i === 2 });
    addTurn(storage.db, { notebookId: notebook.id, pageId: page.id, mode: "explain", student: "e", tutor: "e" });
    const last3 = recentTurns(storage.db, notebook.id, { limit: 3 });
    assert.deepEqual(last3.map((t) => t.student), ["q3", "q4", "q5"]);
    assert.equal(recentTurns(storage.db, notebook.id).length, 5);
    assert.equal(recentTurns(storage.db, notebook.id, { mode: "explain" }).length, 1);
    assert.equal(recentTurns(storage.db, notebook.id)[1].had_diagram, true);
    deletePage(storage.db, page.id);
    assert.equal(recentTurns(storage.db, notebook.id).length, 5);
    assert.equal(storage.db.prepare("SELECT COUNT(*) AS c FROM turns WHERE page_id IS NULL").get().c, 4);
  } finally {
    storage.cleanup();
  }
});

// A course with a slides document, two chunks and notes.
function seed(storage) {
  const { course, notebook, page } = createCourse(storage.db, { title: "Probabilités" });
  const d = docs.createDocument(storage.db, { courseId: course.id, filename: "cours3.pdf", blobSha: "x", mime: "application/pdf", type: "slides", typeSource: "user" });
  docs.updateDocument(storage.db, d.id, { status: "ready", pageCount: 12, title: "Cours 3" });
  docs.upsertSlideNote(storage.db, { documentId: d.id, page: 12, title: "Théorème de Bayes", textMd: "P(A|B) = P(B|A)P(A)/P(B)", source: "text", promptVersion: 1 });
  const chunk = (id, pageNo, text) => storage.db.prepare(`INSERT INTO chunks (id, course_id, level, document_id, page, page_to, title, text, topic_ids, content_hash, updated_at)
    VALUES (?, ?, 'slide', ?, ?, ?, 'T', ?, '[]', 'h', 1)`).run(id, course.id, d.id, pageNo, pageNo, text);
  chunk("c1", 5, "Les probabilités conditionnelles et la formule des probabilités totales");
  chunk("c2", 12, "Théorème de Bayes: inversion des probabilités conditionnelles");
  chunk("c3", 7, "Espérance et variance d'une variable aléatoire discrète zebra");
  return { course, notebook, page, doc: d };
}

function groundingDeps(storage, fetchImpl) {
  const config = {
    providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
    rateLimitErrorPatterns: [], tutor: { contextChars: 9000, maxSources: 8 }
  };
  const pool = new KeyPool({ env: { GROQ_API_KEY_1: "k" }, config, fetchImpl, logger: quietLogger });
  return { storage, pool, llm: createLlm({ pool, storage, logger: quietLogger }), logger: quietLogger, config };
}

test("grounding: no chunks -> no query call and no sources", async () => {
  const storage = makeStorage();
  try {
    const { course } = createCourse(storage.db, { title: "Empty" });
    const f = mockFetch(() => chatResponse({}));
    const ctx = await buildContext(groundingDeps(storage, f), { courseId: course.id, text: "hello", inkImage: IMG });
    assert.deepEqual(ctx.sources, []);
    assert.equal(f.calls.length, 0);
  } finally {
    storage.cleanup();
  }
});

test("grounding: typed text only -> lexical sources labelled S1.., budget respected, no query call", async () => {
  const storage = makeStorage();
  try {
    const { course } = seed(storage);
    const f = mockFetch(() => chatResponse({}));
    const deps = groundingDeps(storage, f);
    const ctx = await buildContext(deps, { courseId: course.id, text: "Bayes probabilités conditionnelles" });
    assert.equal(f.calls.length, 0);
    assert.equal(ctx.sources[0].label, "S1");
    assert.equal(ctx.sources[0].ref.page, 12);
    assert.deepEqual(ctx.sources.map((s) => s.label), ctx.sources.map((_, i) => `S${i + 1}`));
    deps.config.tutor.contextChars = 10;
    const tight = await buildContext(deps, { courseId: course.id, text: "Bayes probabilités conditionnelles" });
    assert.equal(tight.sources.length, 1);
  } finally {
    storage.cleanup();
  }
});

test("grounding: an image triggers one fast-role query call whose keywords drive retrieval; region slides are pinned first", async () => {
  const storage = makeStorage();
  try {
    const { course, doc } = seed(storage);
    const f = mockFetch(() => chatResponse({ ink_reading: "", region_text: "", search_query: "zebra variance" }));
    const ctx = await buildContext(groundingDeps(storage, f), {
      courseId: course.id, text: "", inkImage: IMG, regionSources: [{ documentId: doc.id, page: 12 }, { documentId: "d_other", page: 1 }]
    });
    assert.equal(f.calls.length, 1);
    assert.equal(ctx.sources[0].ref.page, 12);                   // pinned slide first
    assert.match(ctx.sources[0].text, /Bayes/);
    assert.ok(ctx.sources.some((s) => s.ref.page === 7));        // found through the query keywords
    assert.equal(ctx.sources.filter((s) => s.ref.page === 12).length, 1);   // not repeated from retrieval
    assert.deepEqual(ctx.regionPages, ["Cours 3 p.12"]);
  } finally {
    storage.cleanup();
  }
});

test("tutor v2: reply sources keep only known labels, unique, at most 3; the prompt shows course blocks only when present", () => {
  const input = { context: { sources: ["S1", "S2", "S3", "S4"].map((label) => ({ label, text: "t", ref: { documentTitle: "D", page: 1, level: "slide", title: "x" } })), mapText: "- Bayes", courseTitle: "C" } };
  const out = validateTutorReply({ student_ink_reading: "", reply: { text: "hi", sources: ["S2", "S2", "S9", "x", "S1", "S3", "S4"] } }, input);
  assert.deepEqual(out.value.reply.sources, ["S2", "S1", "S3"]);
  assert.deepEqual(validateTutorReply({ reply: { text: "hi" } }, input).value.reply.sources, []);

  const withCtx = buildUserContent({ text: "q", ...input })[0].text;
  assert.match(withCtx, /Course material:\n\[S1\] D, page 1 \(slide\): x/);
  assert.match(withCtx, /Course map \(topics\):\n- Bayes/);
  const without = buildUserContent({ text: "q" })[0].text;
  assert.doesNotMatch(without, /Course material|Course map/);
});

test("POST /api/tutor with pageId: grounded prompt, sources as refs, turn stored and replayed, 404 for unknown page, old body still works", async () => {
  let n = 0;
  const bodies = [];
  const fetchImpl = mockFetch((url, init) => {
    bodies.push(JSON.parse(init.body));
    return chatResponse({ student_ink_reading: "", reply: { text: `answer ${++n}`, diagram: null, sources: ["S1", "S7"] } });
  });
  const t = await startApp({ fetchImpl });
  try {
    const { page, doc } = seed(t.storage);
    const post = (body) => fetch(`${t.base}/api/tutor`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const res = await post({ pageId: page.id, text: "Explique Bayes" });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.result.reply.sources.length, 1);   // S7 is not a known label
    assert.equal(data.result.reply.sources[0].documentId, doc.id);
    assert.equal(data.result.reply.sources[0].label, "S1");
    assert.match(JSON.stringify(bodies[0].messages[1].content), /Course material:/);

    const second = await post({ pageId: page.id, text: "Et ensuite ?" });
    assert.equal(second.status, 200);
    assert.match(JSON.stringify(bodies[1].messages[1].content), /Conversation so far:[\s\S]*Explique Bayes[\s\S]*answer 1/);
    assert.equal(t.storage.db.prepare("SELECT COUNT(*) AS c FROM turns").get().c, 2);

    assert.equal((await post({ pageId: "p_nope", text: "x" })).status, 404);
    const legacy = await post({ text: "hello", history: [{ student: "a", tutor: "b" }] });
    assert.equal(legacy.status, 200);
    assert.deepEqual((await legacy.json()).result.reply.sources, []);

    const slides = await (await fetch(`${t.base}/api/courses/${data.result.reply.sources[0].documentId && (await (await fetch(`${t.base}/api/pages/${page.id}`)).json()).page.courseId}/slides`)).json();
    assert.equal(slides.documents[0].title, "Cours 3");
  } finally {
    t.close();
  }
});
