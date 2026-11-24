// Search: text normalization, BM25, vectors, and hybrid retrieval over stored chunks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, tokenize } from "../lib/search/text.js";
import * as bm25 from "../lib/search/bm25.js";
import { pack, unpack, cosine, normalizeVec } from "../lib/search/vectors.js";
import { retrieve } from "../lib/search/retrieve.js";
import { createLlm } from "../lib/llm.js";
import { KeyPool } from "../keyPool.js";
import { createCourse } from "../lib/courses.js";
import { makeStorage, mockFetch, quietLogger } from "./helpers.js";

test("normalize folds accents and apostrophes; tokenize drops French and English stopwords", () => {
  assert.equal(normalize("L'intégrale de Riemann"), "l integrale de riemann");
  assert.deepEqual(tokenize("The limit of the sum is the integral"), tokenize("limit sum integral"));
  assert.deepEqual(tokenize("La limite de la somme est l'intégrale"), tokenize("limite somme integrale"));
  assert.ok(!tokenize("le la les the and of").length);
  assert.deepEqual(tokenize("dérivées"), tokenize("derivee"));
});

test("bm25 ranks the document with the rare term first; empty query gives nothing", () => {
  const index = bm25.buildIndex([
    { id: "a", text: "the integral of a function" },
    { id: "b", text: "the function has a unique eigenvalue decomposition" },
    { id: "c", text: "another function about functions" }
  ]);
  assert.equal(bm25.query(index, "eigenvalue function", 3)[0].id, "b");
  assert.deepEqual(bm25.query(index, "", 3), []);
  assert.deepEqual(bm25.query(index, "the of", 3), []);
  assert.deepEqual(bm25.query(index, "zebra", 3), []);
});

test("vectors: pack/unpack round trip and cosine", () => {
  const v = normalizeVec([3, 4, 0]);
  const back = unpack(pack(v));
  assert.equal(back.length, 3);
  assert.ok(Math.abs(back[0] - 0.6) < 1e-6 && Math.abs(back[1] - 0.8) < 1e-6);
  assert.ok(Math.abs(cosine(v, back) - 1) < 1e-6);
  assert.equal(cosine([1, 0], [0, 1]), 0);
});

// ---------- retrieve ----------

function setup({ embed = false, fetchHandler } = {}) {
  const storage = makeStorage();
  const config = {
    providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", embeddingsEndpoint: "https://example.invalid/embed", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
    models: embed ? { embed: [{ provider: "groq", model: "emb" }] } : {},
    rateLimitErrorPatterns: []
  };
  const fetchImpl = mockFetch(fetchHandler || (() => new Response("{}", { status: 500 })));
  const pool = new KeyPool({ env: { GROQ_API_KEY_1: "k" }, config, fetchImpl, logger: quietLogger });
  const llm = createLlm({ pool, storage, logger: quietLogger });
  const { course } = createCourse(storage.db, { title: "C" });
  const doc = storage.db.prepare("INSERT INTO documents (id, course_id, filename, title, blob_sha, mime, type, status, created_at, updated_at) VALUES ('d_1', ?, 'lec3.pdf', 'Lecture 3', 'x', 'application/pdf', 'slides', 'ready', 1, 1)").run(course.id);
  void doc;
  let n = 0;
  const add = (c) => {
    const vec = c.vec ? pack(normalizeVec(c.vec)) : null;
    storage.db.prepare(`INSERT INTO chunks (id, course_id, level, document_id, page, page_to, exercise_id, title, text, topic_ids, content_hash, embedding, embed_model, updated_at)
      VALUES (?, ?, ?, 'd_1', ?, ?, ?, ?, ?, ?, 'h', ?, ?, ?)`).run(
      c.id, course.id, c.level || "slide", c.page ?? 1, c.page ?? 1, c.exerciseId ?? null, c.title || "t", c.text, JSON.stringify(c.topicIds || []), vec, vec ? "groq/emb" : null, ++n
    );
  };
  return { storage, pool, llm, course, add, fetchImpl, deps: { storage, pool, llm, logger: quietLogger } };
}

test("retrieve: lexical search finds the French chunk for a French query and the English one for English", async () => {
  const s = setup();
  try {
    s.add({ id: "fr", text: "L'intégrale de Riemann est la limite des sommes de Riemann", page: 1 });
    s.add({ id: "en", text: "Bayes theorem gives the posterior probability from the prior", page: 2 });
    s.add({ id: "x", text: "Les matrices diagonalisables ont une base de vecteurs propres", page: 3 });
    const fr = await retrieve(s.deps, s.course.id, { query: "integrale de Riemann", k: 3 });
    assert.equal(fr[0].chunkId, "fr");
    assert.equal(fr[0].ref.documentTitle, "Lecture 3");
    assert.equal(fr[0].ref.page, 1);
    const en = await retrieve(s.deps, s.course.id, { query: "posterior probability", k: 3 });
    assert.equal(en[0].chunkId, "en");
    assert.deepEqual(await retrieve(s.deps, s.course.id, { query: "   " }), []);
  } finally {
    s.storage.cleanup();
  }
});

test("retrieve: levels, topic and exclusion filters, and one slide chunk per page", async () => {
  const s = setup();
  try {
    s.add({ id: "s1a", text: "gradient descent step size", page: 4, topicIds: ["t1"] });
    s.add({ id: "s1b", text: "gradient descent convergence rate", page: 4, topicIds: ["t1"] });
    s.add({ id: "l1", level: "lecture", text: "gradient descent lecture section", page: 4, topicIds: ["t2"] });
    s.add({ id: "e1", level: "exercise", exerciseId: "x_1", text: "exercise gradient descent on a quadratic", topicIds: ["t1"] });
    const all = await retrieve(s.deps, s.course.id, { query: "gradient descent", k: 10 });
    assert.equal(all.filter((r) => r.level === "slide").length, 1);   // deduped per page
    assert.deepEqual((await retrieve(s.deps, s.course.id, { query: "gradient descent", levels: ["lecture"] })).map((r) => r.chunkId), ["l1"]);
    const t1 = await retrieve(s.deps, s.course.id, { query: "gradient descent", topicIds: ["t1"], k: 10 });
    assert.ok(t1.every((r) => r.chunkId !== "l1"));
    const noEx = await retrieve(s.deps, s.course.id, { query: "gradient descent", excludeExerciseIds: ["x_1"], k: 10 });
    assert.ok(noEx.every((r) => r.chunkId !== "e1"));
  } finally {
    s.storage.cleanup();
  }
});

test("retrieve: with an embed role a vector-only match is found, and the query embedding is cached", async () => {
  const s = setup({
    embed: true,
    fetchHandler: () => new Response(JSON.stringify({ data: [{ index: 0, embedding: [0, 1] }] }), { status: 200 })
  });
  try {
    s.add({ id: "a", text: "alpha beta", vec: [1, 0] });
    s.add({ id: "b", text: "gamma delta", vec: [0, 1] });
    const first = await retrieve(s.deps, s.course.id, { query: "zzz unrelated words", k: 2 });
    assert.equal(first[0].chunkId, "b");
    assert.equal(s.fetchImpl.calls.length, 1);
    const second = await retrieve(s.deps, s.course.id, { query: "zzz unrelated words", k: 2 });
    assert.equal(second[0].chunkId, "b");
    assert.equal(s.fetchImpl.calls.length, 1);   // vector came from the cache
  } finally {
    s.storage.cleanup();
  }
});

test("retrieve: a failing embedding service falls back to lexical results", async () => {
  const s = setup({ embed: true, fetchHandler: () => new Response("boom", { status: 500 }) });
  try {
    s.add({ id: "a", text: "alpha beta", vec: [1, 0] });
    const out = await retrieve(s.deps, s.course.id, { query: "alpha" });
    assert.equal(out[0].chunkId, "a");
  } finally {
    s.storage.cleanup();
  }
});
