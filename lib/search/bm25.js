// BM25 over small in-memory collections.
import { tokenize } from "./text.js";

const K1 = 1.2;
const B = 0.75;

// docs: [{ id, text }] or [{ id, tokens }] (pre-tokenized).
export function buildIndex(docs) {
  const index = { docs: new Map(), df: new Map(), avgLen: 0, N: docs.length };
  let total = 0;
  for (const d of docs) {
    const tokens = d.tokens || tokenize(d.text);
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    index.docs.set(d.id, { len: tokens.length, tf });
    total += tokens.length;
    for (const t of tf.keys()) index.df.set(t, (index.df.get(t) || 0) + 1);
  }
  index.avgLen = docs.length ? total / docs.length : 0;
  return index;
}

// Returns [{ id, score }] best first (only documents sharing at least one term).
export function query(index, text, k = 10) {
  const terms = [...new Set(tokenize(text))];
  if (!terms.length || !index.N) return [];
  const scores = new Map();
  for (const t of terms) {
    const df = index.df.get(t);
    if (!df) continue;
    const idf = Math.log(1 + (index.N - df + 0.5) / (df + 0.5));
    for (const [id, d] of index.docs) {
      const f = d.tf.get(t);
      if (!f) continue;
      const norm = 1 - B + B * (d.len / (index.avgLen || 1));
      scores.set(id, (scores.get(id) || 0) + (idf * f * (K1 + 1)) / (f + K1 * norm));
    }
  }
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score).slice(0, k);
}
