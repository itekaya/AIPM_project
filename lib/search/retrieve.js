// Hybrid retrieval over a course's chunks: BM25 always, embeddings when an embed role is configured, fused with RRF.
import * as bm25 from "./bm25.js";
import { tokenize } from "./text.js";
import { unpack, cosine, normalizeVec } from "./vectors.js";

const RRF_K = 60;
const cache = new Map();   // courseId -> { key, chunks }

export function invalidateCourse(courseId) {
  cache.delete(courseId);
}

// "<provider>/<model>" of the first configured candidate of the embed role, or null.
export function currentEmbedModel(pool) {
  const c = pool?.roles?.embed?.[0];
  return c && pool.hasRole?.("embed") ? `${c.provider}/${c.model}` : null;
}

function loadChunks(db, courseId) {
  const stamp = db.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), 0) AS m FROM chunks WHERE course_id = ?").get(courseId);
  const key = `${stamp.n}|${stamp.m}`;
  const hit = cache.get(courseId);
  if (hit && hit.key === key) return hit.chunks;
  const titles = new Map(db.prepare("SELECT id, title, filename FROM documents WHERE course_id = ?").all(courseId).map((d) => [d.id, d.title || d.filename]));
  const chunks = db.prepare("SELECT * FROM chunks WHERE course_id = ?").all(courseId).map((r) => ({
    id: r.id, level: r.level, documentId: r.document_id, page: r.page, pageTo: r.page_to, exerciseId: r.exercise_id,
    title: r.title, text: r.text, topicIds: JSON.parse(r.topic_ids || "[]"), documentTitle: titles.get(r.document_id) || (String(r.id).startsWith("moodle:") ? "Moodle" : ""),
    tokens: tokenize(r.text), embedModel: r.embed_model, vec: r.embedding ? unpack(r.embedding) : null,
    group: r.level === "lecture" ? r.id.split(":").slice(0, 3).join(":") : r.level === "slide" ? `${r.document_id}:${r.page}` : r.id
  }));
  cache.set(courseId, { key, chunks });
  return chunks;
}

// deps: { storage, llm, pool, logger }. Returns [{ chunkId, level, text, score, ref }].
export async function retrieve(deps, courseId, { query, k = 8, levels, topicIds, documentIds, excludeExerciseIds } = {}) {
  const { storage, llm, pool, logger = console } = deps;
  let chunks = loadChunks(storage.db, courseId);
  if (levels?.length) chunks = chunks.filter((c) => levels.includes(c.level));
  if (documentIds?.length) chunks = chunks.filter((c) => documentIds.includes(c.documentId));
  if (topicIds?.length) chunks = chunks.filter((c) => c.topicIds.some((t) => topicIds.includes(t)));
  if (excludeExerciseIds?.length) chunks = chunks.filter((c) => !c.exerciseId || !excludeExerciseIds.includes(c.exerciseId));
  if (!chunks.length || !String(query || "").trim()) return [];

  const byId = new Map(chunks.map((c) => [c.id, c]));
  const lists = [bm25.query(bm25.buildIndex(chunks), query, 50).map((r) => r.id)];

  const model = currentEmbedModel(pool);
  const embedded = model ? chunks.filter((c) => c.vec && c.embedModel === model) : [];
  if (embedded.length) {
    try {
      const { vectors } = await llm.embed([query], { feature: "embed", courseId });
      const qv = normalizeVec(vectors[0]);
      lists.push(
        embedded.map((c) => ({ id: c.id, score: cosine(qv, c.vec) })).sort((a, b) => b.score - a.score).slice(0, 50).map((r) => r.id)
      );
    } catch (err) {
      logger.error?.("[search] query embedding failed, using lexical results only:", err?.message);
    }
  }

  const fused = new Map();
  for (const list of lists) list.forEach((id, rank) => fused.set(id, (fused.get(id) || 0) + 1 / (RRF_K + rank + 1)));
  const ranked = [...fused].sort((a, b) => b[1] - a[1]);

  // at most 1 slide chunk per page and 2 lecture chunks per section
  const perGroup = new Map();
  const out = [];
  for (const [id, score] of ranked) {
    const c = byId.get(id);
    const cap = c.level === "lecture" ? 2 : c.level === "slide" ? 1 : Infinity;
    const n = perGroup.get(c.group) || 0;
    if (n >= cap) continue;
    perGroup.set(c.group, n + 1);
    out.push({
      chunkId: c.id, level: c.level, text: c.text, score,
      ref: { documentId: c.documentId, page: c.page, pageTo: c.pageTo, exerciseId: c.exerciseId, title: c.title, documentTitle: c.documentTitle }
    });
    if (out.length >= k) break;
  }
  return out;
}
