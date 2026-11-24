// Phase S spike: the three approaches. Each returns { steps: [{ text, box }], calls, tokens } in page coordinates.
import { rasterize } from "./raster.js";
import { segmentLines } from "./segment.js";
import { stepsBbox, stepsGrid, lineRead } from "./prompts.js";

const OPTS = { feature: "review", role: "tutor" };

function account(acc, meta) {
  if (!meta?.cached) acc.calls++;
  acc.tokens += meta?.usage?.totalTokens || 0;
}

const toPage = (r, x, y, w, h) => ({ x: r.box.x + x / r.scale, y: r.box.y + y / r.scale, w: w / r.scale, h: h / r.scale });

export async function runA(sample, { llm }) {
  const acc = { calls: 0, tokens: 0 };
  const r = rasterize(sample.strokes, { pad: 20, scale: 1, maxSide: 1600 });
  const { value, meta } = await llm.callJson(stepsBbox, { png: r.png, width: r.width, height: r.height }, OPTS);
  account(acc, meta);
  const steps = value.steps.map((s) => ({ text: s.text, box: toPage(r, ...s.box) }));
  return { steps, ...acc };
}

export async function runB(sample, { llm }) {
  const acc = { calls: 0, tokens: 0 };
  const cols = 10;
  const first = rasterize(sample.strokes, { pad: 20, scale: 1, maxSide: 1600 });
  const rows = Math.max(1, Math.ceil(first.height / (first.width / cols)));
  const r = rasterize(sample.strokes, { pad: 20, scale: 1, maxSide: 1600, grid: { cols, rows } });
  const { value, meta } = await llm.callJson(stepsGrid, { png: r.png, cols, rows }, OPTS);
  account(acc, meta);
  const cell = r.width / cols;
  const steps = value.steps.map((s) => {
    const [r1, r2, c1, c2] = s.cells;
    return { text: s.text, box: toPage(r, (c1 - 1) * cell, (r1 - 1) * cell, (c2 - c1 + 1) * cell, (r2 - r1 + 1) * cell) };
  });
  return { steps, ...acc };
}

export async function runC(sample, { llm, batch = 3 }) {
  const acc = { calls: 0, tokens: 0 };
  const byId = new Map(sample.strokes.map((s) => [s.id, s]));
  const lines = segmentLines(sample.strokes);
  const pngs = lines.map((l) => {
    const strokes = l.strokeIds.map((id) => byId.get(id));
    const b = l.box;
    const scale = Math.min(4, 120 / (b.h + 24), 1600 / (b.w + 24));
    return rasterize(strokes, { pad: 12, scale }).png;
  });
  const texts = [];
  for (let i = 0; i < pngs.length; i += batch) {
    const chunk = pngs.slice(i, i + batch);
    try {
      const { value, meta } = await llm.callJson(lineRead, { pngs: chunk }, OPTS);
      account(acc, meta);
      texts.push(...value.lines);
    } catch (err) {
      console.warn(`  line batch failed (${err.message}); counted as unreadable`);
      texts.push(...chunk.map(() => "?"));
    }
  }
  return { steps: lines.map((l, i) => ({ text: texts[i], box: l.box })), ...acc };
}

export const APPROACHES = { A: runA, B: runB, C: runC };
