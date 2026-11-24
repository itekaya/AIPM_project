// Groups pen strokes into lines of writing (Phase 7, from the Phase S spike, approach C). Pure: no DOM, used by the browser and by tests.
const bounds = (s) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s.points || []) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return { id: s.id, minX: x0, maxX: x1, minY: y0, maxY: y1 };
};
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((p, q) => p - q);
  return s[Math.floor(s.length / 2)];
};

function lineOf(items) {
  return {
    items,
    minX: Math.min(...items.map((i) => i.minX)), maxX: Math.max(...items.map((i) => i.maxX)),
    minY: Math.min(...items.map((i) => i.minY)), maxY: Math.max(...items.map((i) => i.maxY))
  };
}

// segmentLines(strokes, opts) -> [{ strokeIds, box: {x,y,w,h} }], top to bottom (and left to right within a row).
// opts: overlap (share of the smaller height that must overlap to join a line), close (center distance in median
// stroke heights), mergeGap (second-pass gap), columnGap (horizontal gap in median heights that splits two columns).
export function segmentLines(strokes, { overlap: OVERLAP = 0.4, close: CLOSE = 0.6, mergeGap: MERGE_GAP = 0.25, columnGap: COLUMN_GAP = 4 } = {}) {
  const items = strokes.filter((s) => s.points?.length).map(bounds);
  if (!items.length) return [];
  const hMed = median(items.map((i) => i.maxY - i.minY).filter((h) => h >= 3)) || 20;
  items.sort((a, b) => a.minY - b.minY);

  // Greedy line building on vertical overlap or close vertical centers.
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (cur) {
      const hs = it.maxY - it.minY, hl = cur.maxY - cur.minY;
      const ov = Math.min(it.maxY, cur.maxY) - Math.max(it.minY, cur.minY);
      const close = Math.abs((it.minY + it.maxY) / 2 - (cur.minY + cur.maxY) / 2) <= CLOSE * hMed;
      if (ov >= OVERLAP * Math.max(1, Math.min(hs, hl)) || close) {
        cur = lineOf([...cur.items, it]);
        lines[lines.length - 1] = cur;
        continue;
      }
    }
    cur = lineOf([it]);
    lines.push(cur);
  }

  // Second pass: merge lines that almost touch vertically and overlap horizontally.
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const a = lines[i], b = lines[j];
        const gap = Math.max(a.minY, b.minY) - Math.min(a.maxY, b.maxY);
        const hOverlap = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
        if (gap < MERGE_GAP * hMed && hOverlap > 0) {
          lines.splice(j, 1);
          lines[i] = lineOf([...a.items, ...b.items]);
          merged = true;
          break outer;
        }
      }
    }
  }

  // Split a line in two segments on a wide horizontal gap (two columns of work).
  const out = [];
  for (const line of lines) {
    const sorted = [...line.items].sort((a, b) => a.minX - b.minX);
    let group = [sorted[0]];
    let right = sorted[0].maxX;
    for (const it of sorted.slice(1)) {
      if (it.minX - right > COLUMN_GAP * hMed) {
        out.push(lineOf(group));
        group = [];
      }
      group.push(it);
      right = Math.max(right, it.maxX);
    }
    out.push(lineOf(group));
  }
  out.sort((a, b) => a.minY - b.minY || a.minX - b.minX);
  return out.map((l) => ({
    strokeIds: l.items.map((i) => i.id),
    box: { x: l.minX, y: l.minY, w: l.maxX - l.minX, h: l.maxY - l.minY }
  }));
}
