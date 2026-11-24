// Manual accuracy evaluation of "Check my work" on the Phase S samples (real network, not part of npm test).
// Usage: node eval/review.js [--limit n]
// Add "errorSteps": [0-based indices of the truth steps that contain a mistake] to each spike/handwriting/truth/*.json.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../config.js";
import { KeyPool } from "../keyPool.js";
import { createLlm } from "../lib/llm.js";
import { openStorage } from "../lib/storage.js";
import { loadEnvFile, envFromProcess } from "../server.js";
import { reviewWork } from "../lib/review/review.js";
import { segmentLines } from "../public/strokeLines.js";
import { rasterize } from "../spike/handwriting/raster.js";
import { iou } from "../spike/handwriting/metrics.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SPIKE = path.join(ROOT, "spike/handwriting");
const limitArg = process.argv.indexOf("--limit");
const limit = limitArg >= 0 ? Number(process.argv[limitArg + 1]) || Infinity : Infinity;

const { found, values } = loadEnvFile(path.join(ROOT, ".env"));
const fromProcess = envFromProcess();
const pool = new KeyPool({ env: { ...fromProcess, ...values }, config, envFileFound: found || Object.keys(fromProcess).length > 0, logger: console });
const storage = openStorage({ dataDir: path.resolve(ROOT, config.dataDir || "data") });
const llm = createLlm({ pool, storage, logger: console });
if (!pool.hasRole("tutor") || !pool.hasRole("reasoning")) {
  console.error("No usable keys for the tutor and reasoning roles. Add keys to .env first.");
  process.exit(1);
}

let flagged = 0, truthErrors = 0, located = 0, falseAlarms = 0, truthCorrect = 0, samples = 0;
for (const f of readdirSync(path.join(SPIKE, "truth")).filter((f) => f.endsWith(".json")).sort()) {
  if (samples >= limit) break;
  const truth = JSON.parse(readFileSync(path.join(SPIKE, "truth", f), "utf8"));
  const sampleFile = path.join(SPIKE, "samples", f);
  if (!Array.isArray(truth.errorSteps) || !truth.steps?.length || !existsSync(sampleFile)) continue;
  const sample = JSON.parse(readFileSync(sampleFile, "utf8"));
  const byId = new Map(sample.strokes.map((s) => [s.id, s]));
  const lines = segmentLines(sample.strokes).map((l, i) => {
    const strokes = l.strokeIds.map((id) => byId.get(id));
    const scale = Math.min(4, 120 / (l.box.h + 24), 900 / (l.box.w + 24));
    return { id: i, box: l.box, image: `data:image/png;base64,${rasterize(strokes, { pad: 12, scale }).png.toString("base64")}` };
  });
  samples++;
  let result;
  try {
    result = await reviewWork({ storage, llm, pool, logger: console, config }, { lines });
  } catch (e) {
    console.warn(`${f}: failed (${e.message})`);
    continue;
  }
  truth.steps.forEach((t, j) => {
    const isError = truth.errorSteps.includes(j);
    // the predicted step that overlaps this truth step the most
    let best = null;
    for (const s of result.steps) {
      const v = iou(s.box, t.box);
      if (!best || v > best.v) best = { v, s };
    }
    const alarm = best && best.v > 0 && (best.s.status === "error" || best.s.status === "unsure");
    if (isError) {
      truthErrors++;
      if (alarm) flagged++;
      if (alarm && best.v >= 0.5) located++;
    } else {
      truthCorrect++;
      if (best && best.v > 0 && best.s.status === "error") falseAlarms++;
    }
  });
  console.log(`${f}: ${result.steps.map((s) => s.status[0]).join("")}`);
}

const pct = (a, b) => (b ? (a / b).toFixed(2) : "n/a");
console.log(`\n${samples} samples`);
console.log(`recall (flagged / truth errors):         ${pct(flagged, truthErrors)}   target >= 0.70`);
console.log(`false-alarm rate (errors on correct):     ${pct(falseAlarms, truthCorrect)}   target <= 0.10`);
console.log(`location accuracy (IoU >= 0.5 of flagged): ${pct(located, flagged)}   target >= 0.80`);
