// Writes usage-export-<date>.json with anonymised counts only, for user tests:
// per day and feature the number of calls and tokens, plus how many pages, turns, attempts, reviews and card reviews exist.
// No content, no titles, no filenames, no ids. Usage: node scripts/export-usage.js [--data <dir>]
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../config.js";
import { openStorage } from "../lib/storage.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const i = process.argv.indexOf("--data");
const dataDir = path.resolve(ROOT, i >= 0 ? process.argv[i + 1] : config.dataDir || "data");

export function buildExport(db) {
  const perDay = db.prepare(`SELECT date(at / 1000, 'unixepoch') AS day, feature, COUNT(*) AS calls, COALESCE(SUM(cached), 0) AS cachedCalls,
      COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens
    FROM llm_calls GROUP BY day, feature ORDER BY day, feature`).all();
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return {
    exportedAt: new Date().toISOString().slice(0, 10),
    perDayAndFeature: perDay,
    counts: {
      courses: count("courses"), pages: count("pages"), turns: count("turns"), explainSessions: count("explain_sessions"),
      examAttempts: count("exam_attempts"), reviews: count("reviews"), cards: count("cards"), cardReviews: count("card_reviews")
    }
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const storage = openStorage({ dataDir });
  const file = `usage-export-${new Date().toISOString().slice(0, 10)}.json`;
  writeFileSync(file, JSON.stringify(buildExport(storage.db), null, 2));
  console.log(`Wrote ${file} (counts only, no content).`);
}
