// Retrieval quality on your own questions: hit@1, hit@5, MRR, with and without embeddings.
// Usage: node eval/retrieval.js --course <courseId> --file eval/retrieval.json [--data <dir>]
// The file is a list of { "question": "...", "expected": [{ "documentId" | "filename": "...", "page": 12 }] }.
import { readFileSync } from "node:fs";
import { openDeps, arg, printTable, saveResults } from "./lib.js";
import { retrieve } from "../lib/search/retrieve.js";
import * as docs from "../lib/documents.js";

const courseId = arg("--course");
const file = arg("--file");
if (!courseId || !file) {
  console.error("Usage: node eval/retrieval.js --course <courseId> --file <questions.json> [--data <dir>]");
  process.exit(1);
}
const questions = JSON.parse(readFileSync(file, "utf8"));

// A result matches an expected page when the document is the same and the page lies in the chunk's page range.
function matches(result, expected, db) {
  let id = expected.documentId;
  if (!id && expected.filename) id = docs.listDocuments(db, courseId).find((d) => d.filename === expected.filename || d.title === expected.filename)?.id;
  if (!id || result.ref.documentId !== id) return false;
  if (expected.page == null) return true;
  const from = result.ref.page ?? expected.page;
  return expected.page >= from && expected.page <= (result.ref.pageTo ?? from);
}

async function run(label, deps) {
  const rows = [];
  let hit1 = 0, hit5 = 0, mrr = 0;
  for (const q of questions) {
    const results = await retrieve(deps, courseId, { query: q.question, k: 8 });
    const rank = results.findIndex((r) => q.expected.some((e) => matches(r, e, deps.storage.db)));
    if (rank === 0) hit1++;
    if (rank >= 0 && rank < 5) hit5++;
    if (rank >= 0) mrr += 1 / (rank + 1);
    rows.push({ question: q.question, rank: rank < 0 ? null : rank + 1, top3: results.slice(0, 3).map((r) => `${r.ref.documentTitle || r.ref.title} p.${r.ref.page ?? "?"}`) });
  }
  const n = questions.length || 1;
  return { label, hit1: hit1 / n, hit5: hit5 / n, mrr: mrr / n, rows };
}

const full = openDeps();
const lexical = openDeps({ configOverride: { models: { ...full.config.models, embed: [] } } });
const results = [await run(full.pool.hasRole("embed") ? "with embeddings" : "lexical (no embed role set)", full)];
if (full.pool.hasRole("embed")) results.push(await run("lexical only", lexical));

printTable(["setup", "hit@1", "hit@5", "MRR"], results.map((r) => [r.label, r.hit1.toFixed(2), r.hit5.toFixed(2), r.mrr.toFixed(2)]));
const misses = results[0].rows.filter((r) => r.rank === null || r.rank > 5);
if (misses.length) {
  console.log(`\nMisses (${misses.length}):`);
  for (const m of misses) console.log(`- ${m.question}\n    top 3: ${m.top3.join(" | ") || "(nothing)"}`);
}
console.log(`\nSaved ${saveResults("retrieval", results)}`);
