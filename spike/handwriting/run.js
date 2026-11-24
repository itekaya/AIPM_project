// Phase S spike: run the approaches on every sample that has a filled-in truth file, score and write results/report.md.
// Usage: node spike/handwriting/run.js [--approach A,B,C] [--limit n] [--batch n]
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../../config.js";
import { KeyPool } from "../../keyPool.js";
import { createLlm } from "../../lib/llm.js";
import { openStorage } from "../../lib/storage.js";
import { loadEnvFile, envFromProcess } from "../../server.js";
import { segmentLines } from "./segment.js";
import { score } from "./metrics.js";
import { APPROACHES } from "./approaches.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};
const approaches = (arg("--approach") || "A,B,C").split(",").map((s) => s.trim().toUpperCase()).filter((a) => APPROACHES[a]);
const limit = Number(arg("--limit")) || Infinity;
const batch = Number(arg("--batch")) || 3;

// Samples with at least one truth step that has text.
const samples = [];
for (const f of readdirSync(path.join(HERE, "truth")).filter((f) => f.endsWith(".json")).sort()) {
  const truth = JSON.parse(readFileSync(path.join(HERE, "truth", f), "utf8"));
  const sampleFile = path.join(HERE, "samples", f);
  if (!truth.steps?.some((s) => s.text?.trim()) || !existsSync(sampleFile)) continue;
  samples.push({ ...JSON.parse(readFileSync(sampleFile, "utf8")), truth: truth.steps, lang: truth.lang });
  if (samples.length >= limit) break;
}
if (!samples.length) {
  console.error("No sample has a filled-in truth file. Run export.js, then fill in the text of the steps in truth/*.json.");
  process.exit(1);
}

// Cost guard: say how many calls are planned (cached ones are free).
const planned = { A: samples.length, B: samples.length, C: samples.reduce((n, s) => n + Math.ceil(segmentLines(s.strokes).length / batch), 0) };
console.log(`${samples.length} samples. Planned calls: ${approaches.map((a) => `${a}=${planned[a]}`).join(", ")} (cached results are free).`);

const { found, values } = loadEnvFile(path.join(ROOT, ".env"));
const fromProcess = envFromProcess();
const env = { ...fromProcess, ...values };
const pool = new KeyPool({ env, config, envFileFound: found || Object.keys(fromProcess).length > 0, logger: console });
const storage = openStorage({ dataDir: path.resolve(ROOT, config.dataDir || "data") });
const llm = createLlm({ pool, storage, logger: console });
if (!pool.hasRole("tutor")) {
  console.error("No usable key for the tutor role. Add keys to .env first.");
  process.exit(1);
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const pct = (v) => `${(v * 100).toFixed(1)}%`;
const report = ["# Phase S report", "", `Samples: ${samples.length}. Run: ${new Date().toISOString()}`, ""];

for (const a of approaches) {
  mkdirSync(path.join(HERE, "results", a), { recursive: true });
  const rows = [];
  for (const s of samples) {
    process.stdout.write(`${a} ${s.pageId} ... `);
    let out;
    try {
      out = await APPROACHES[a](s, { llm, batch });
    } catch (err) {
      console.log(`failed: ${err.message}`);
      out = { steps: [], calls: 0, tokens: 0, error: err.message };
    }
    const sc = score(out.steps, s.truth);
    console.log(`CER ${pct(sc.meanCer)}, IoU>=0.5 ${pct(sc.iou50Rate)}, steps ${out.steps.length}/${s.truth.length}`);
    writeFileSync(path.join(HERE, "results", a, `${s.pageId}.json`), JSON.stringify({ pred: out.steps, truth: s.truth, score: sc, calls: out.calls, tokens: out.tokens, error: out.error }, null, 2));
    rows.push({ s, out, sc });
  }
  const n = rows.reduce((t, r) => t + r.sc.n, 0);
  const agg = {
    cer: rows.reduce((t, r) => t + r.sc.cerSum, 0) / Math.max(1, n),
    iou50: rows.reduce((t, r) => t + r.sc.iou50, 0) / Math.max(1, n),
    meanIou: rows.reduce((t, r) => t + r.sc.iouSum, 0) / Math.max(1, n),
    stepErr: mean(rows.map((r) => r.sc.stepCountError)),
    calls: rows.reduce((t, r) => t + r.out.calls, 0),
    tokens: rows.reduce((t, r) => t + r.out.tokens, 0)
  };
  report.push(`## Approach ${a}`, "", "| mean CER | IoU>=0.5 | mean IoU | step count error | calls | tokens |", "|---|---|---|---|---|---|",
    `| ${pct(agg.cer)} | ${pct(agg.iou50)} | ${agg.meanIou.toFixed(2)} | ${pct(agg.stepErr)} | ${agg.calls} | ${agg.tokens} |`, "",
    "CER and IoU are weighted by truth steps; step count error is the mean over samples. Calls and tokens exclude cached results.", "", "Worst 5 samples by CER:", "");
  for (const r of rows.sort((x, y) => y.sc.meanCer - x.sc.meanCer).slice(0, 5)) {
    report.push(`- ${r.s.pageId} (${r.s.note || "no note"}): CER ${pct(r.sc.meanCer)}, IoU>=0.5 ${pct(r.sc.iou50Rate)}, steps ${r.out.steps.length}/${r.s.truth.length}${r.out.error ? `, ERROR ${r.out.error}` : ""}`);
    r.out.steps.slice(0, 4).forEach((p, i) => report.push(`  - predicted: \`${p.text}\` / true: \`${r.s.truth[i]?.text ?? ""}\``));
  }
  report.push("");
}
mkdirSync(path.join(HERE, "results"), { recursive: true });
writeFileSync(path.join(HERE, "results", "report.md"), report.join("\n"));
console.log("Report written to spike/handwriting/results/report.md");
