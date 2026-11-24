// Near-duplicate detection of generated questions against the course's existing exercises.
import { tokenize } from "../search/text.js";
import { retrieve } from "../search/retrieve.js";
import { unpack, cosine, normalizeVec } from "../search/vectors.js";
import { currentEmbedModel } from "../search/retrieve.js";

export function jaccard(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

// deps: { storage, llm, pool, config, logger }. Returns { exerciseId, label, score } or null.
export async function findNearDuplicate(deps, courseId, text) {
  const cfg = deps.config?.exams || {};
  const maxJaccard = cfg.duplicateJaccard ?? 0.6;
  const maxCosine = cfg.duplicateCosine ?? 0.92;
  const found = await retrieve(deps, courseId, { query: text, k: 5, levels: ["exercise"] });
  if (!found.length) return null;
  const tokens = tokenize(text);
  let best = null;
  for (const f of found) {
    const score = jaccard(tokens, tokenize(f.text));
    if (score >= maxJaccard && (!best || score > best.score)) best = { exerciseId: f.ref.exerciseId, label: f.ref.title, score };
  }
  if (best) return best;

  // embeddings, when available for both sides
  const model = currentEmbedModel(deps.pool);
  if (model) {
    try {
      const rows = found.map((f) => deps.storage.db.prepare("SELECT embedding, embed_model FROM chunks WHERE id = ?").get(f.chunkId));
      if (rows.some((r) => r?.embedding && r.embed_model === model)) {
        const { vectors } = await deps.llm.embed([text], { feature: "embed", courseId });
        const q = normalizeVec(vectors[0]);
        found.forEach((f, i) => {
          if (!rows[i]?.embedding || rows[i].embed_model !== model) return;
          const score = cosine(q, unpack(rows[i].embedding));
          if (score >= maxCosine && (!best || score > best.score)) best = { exerciseId: f.ref.exerciseId, label: f.ref.title, score };
        });
      }
    } catch (err) {
      deps.logger?.error?.("[exams] duplicate embedding check failed:", err?.message);
    }
  }
  return best;
}
