// Phase S spike: export the sample pages (pen strokes + PNG) and draft truth files from approach C's segmentation.
// Usage: node spike/handwriting/export.js
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../../config.js";
import { openStorage } from "../../lib/storage.js";
import { getPage } from "../../lib/courses.js";
import { rasterize, strokesBox } from "./raster.js";
import { segmentLines } from "./segment.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const samplesFile = path.join(HERE, "samples.json");
if (!existsSync(samplesFile)) {
  console.error('Create spike/handwriting/samples.json first: [{ "pageId": "p_...", "note": "what the page shows" }]');
  process.exit(1);
}
const list = JSON.parse(readFileSync(samplesFile, "utf8"));
const storage = openStorage({ dataDir: path.resolve(ROOT, config.dataDir || "data") });
for (const dir of ["samples", "truth", "results"]) mkdirSync(path.join(HERE, dir), { recursive: true });

for (const { pageId, note } of list) {
  const found = getPage(storage.db, pageId);
  if (!found) {
    console.warn(`${pageId}: page not found, skipped`);
    continue;
  }
  const strokes = (found.page.doc.strokes || []).filter((s) => (s.tool === "pen" || !s.tool) && s.points?.length);
  if (!strokes.length) {
    console.warn(`${pageId}: no pen strokes, skipped`);
    continue;
  }
  writeFileSync(path.join(HERE, "samples", `${pageId}.json`), JSON.stringify({ pageId, note: note || "", bounds: strokesBox(strokes), strokes }));
  writeFileSync(path.join(HERE, "samples", `${pageId}.png`), rasterize(strokes, { pad: 20, scale: 1, maxSide: 1600 }).png);
  const truthFile = path.join(HERE, "truth", `${pageId}.json`);
  if (!existsSync(truthFile)) {
    const steps = segmentLines(strokes).map((l) => ({ text: "", box: l.box }));
    writeFileSync(truthFile, JSON.stringify({ note: note || "", steps }, null, 2));
    console.log(`${pageId}: ${steps.length} draft steps written to truth/${pageId}.json (fill in "text", fix boxes)`);
  } else {
    console.log(`${pageId}: exported (truth file kept)`);
  }
}
