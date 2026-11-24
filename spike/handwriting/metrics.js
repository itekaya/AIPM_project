// Phase S spike: scoring. `node spike/handwriting/metrics.js --selftest` checks metrics and segmentation.
import { pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

export function normalize(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[×·]/g, "*")
    .replace(/−/g, "-")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3");
}

function levenshtein(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

export function cer(a, b) {
  const x = normalize(a), y = normalize(b);
  return levenshtein(x, y) / Math.max(1, y.length);
}

export function iou(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

// Greedy by IoU first, then by text similarity (>= 0.5) for the rest. Returns [{ p, t }] index pairs.
export function matchSteps(pred, truth) {
  const pairs = [];
  const usedP = new Set(), usedT = new Set();
  const cand = [];
  pred.forEach((p, i) => truth.forEach((t, j) => cand.push({ i, j, v: iou(p.box, t.box) })));
  cand.sort((a, b) => b.v - a.v);
  for (const c of cand) {
    if (c.v <= 0 || usedP.has(c.i) || usedT.has(c.j)) continue;
    usedP.add(c.i); usedT.add(c.j); pairs.push({ p: c.i, t: c.j });
  }
  const sim = [];
  pred.forEach((p, i) => {
    if (usedP.has(i)) return;
    truth.forEach((t, j) => {
      if (!usedT.has(j)) sim.push({ i, j, v: 1 - cer(p.text, t.text) });
    });
  });
  sim.sort((a, b) => b.v - a.v);
  for (const c of sim) {
    if (c.v < 0.5 || usedP.has(c.i) || usedT.has(c.j)) continue;
    usedP.add(c.i); usedT.add(c.j); pairs.push({ p: c.i, t: c.j });
  }
  return pairs;
}

// Per sample; the sums are kept so run.js can weight by steps. Unmatched truth steps count as CER 1, IoU 0.
export function score(pred, truth) {
  const pairs = matchSteps(pred, truth);
  let cerSum = 0, iouSum = 0, iou50 = 0;
  const byT = new Map(pairs.map((p) => [p.t, p.p]));
  truth.forEach((t, j) => {
    if (!byT.has(j)) { cerSum += 1; return; }
    const p = pred[byT.get(j)];
    cerSum += Math.min(1, cer(p.text, t.text));
    const v = iou(p.box, t.box);
    iouSum += v;
    if (v >= 0.5) iou50++;
  });
  const n = truth.length;
  return {
    n,
    stepCountError: Math.abs(pred.length - n) / Math.max(1, n),
    meanCer: cerSum / Math.max(1, n),
    iou50Rate: iou50 / Math.max(1, n),
    meanIou: iouSum / Math.max(1, n),
    cerSum, iou50, iouSum
  };
}

async function selftest() {
  const { segmentLines } = await import("./segment.js");
  assert.equal(cer("f'(x)=2x", "f'(x) = 2x"), 0);
  assert.equal(cer("x²", "x^2"), 0);
  assert.ok(cer("abc", "abd") > 0);
  const b = { x: 1, y: 2, w: 10, h: 5 };
  assert.equal(iou(b, b), 1);
  assert.equal(iou(b, { x: 100, y: 100, w: 5, h: 5 }), 0);
  const stroke = (id, x, y, w, h) => ({ id, points: [{ x, y }, { x: x + w, y: y + h }] });
  const strokes = [];
  for (let i = 0; i < 5; i++) strokes.push(stroke(`a${i}`, 10 + i * 20, 10, 15, 20));
  for (let i = 0; i < 5; i++) strokes.push(stroke(`b${i}`, 10 + i * 20, 90, 15, 20));
  const lines = segmentLines(strokes);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].strokeIds.length, 5);
  const s = score([{ text: "x=1", box: b }], [{ text: "x = 1", box: b }]);
  assert.equal(s.meanCer, 0);
  assert.equal(s.iou50Rate, 1);
  console.log("selftest ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href && process.argv.includes("--selftest")) {
  await selftest();
}
