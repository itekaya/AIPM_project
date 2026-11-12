// Drawing primitives: paper, strokes, images, tutor output (text, diagrams, typed notes)
// and the image crops sent to the server.

export const COLORS = {
  paper: "#ffffff",
  dot: "rgba(24, 24, 27, 0.11)",
  ink: "#1c1c1e",
  tutor: "#3451d1",
  tutorSoft: "rgba(52, 81, 209, 0.55)",
  fillTeal: "rgba(52, 81, 209, 0.14)",
  fillRed: "rgba(229, 72, 77, 0.18)",
  lasso: "rgba(52, 81, 209, 0.9)",
  hint: "rgba(24, 24, 27, 0.38)",
  hintStrong: "rgba(24, 24, 27, 0.72)",
  note: "#f2f2f5",
  noteText: "#3a3a40"
};

export const FONTS = {
  hand: '"Caveat", "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
  ui: '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
};

export const GRID = 26;

// Word-by-word reveal of tutor replies.
export const REVEAL = { msPerWord: 70, maxMs: 9000, fadeMs: 260, drawBaseMs: 900, drawPerShapeMs: 90, drawMaxMs: 4500 };

// Largest size of a drawing (SVG illustration) on the page.
export const DRAWING = { maxW: 380, maxH: 320, belowW: 440 };

export const TEXT = {
  replySize: 27,
  replyLine: 31,
  readingSize: 19,
  readingLine: 23,
  labelSize: 19,
  wrapWidth: 440
};

// ---------- geometry helpers ----------

export function rectsOverlap(a, b, gap = 0) {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

export function strokeBounds(stroke) {
  if (stroke._bounds && stroke._boundsN === stroke.points.length) return stroke._bounds;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of stroke.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = stroke.width * 1.2;
  stroke._bounds = { x: minX - pad, y: minY - pad, w: maxX - minX + 2 * pad, h: maxY - minY + 2 * pad };
  stroke._boundsN = stroke.points.length;
  return stroke._bounds;
}

export function unionRects(rects) {
  if (!rects.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Seeded random numbers so the hand-drawn wobble stays the same on every frame.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- paper ----------

export function drawPaper(ctx, top, w, h) {
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = COLORS.dot;
  const first = Math.ceil(top / GRID) * GRID - top;
  for (let y = first; y < h; y += GRID) {
    for (let x = GRID; x < w; x += GRID) {
      ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
    }
  }
}

export function drawEmptyHint(ctx, w, h) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const cx = w / 2;
  const cy = Math.max(160, h * 0.38);
  ctx.fillStyle = COLORS.hintStrong;
  ctx.font = `600 22px ${FONTS.ui}`;
  ctx.fillText("Start anywhere", cx, cy);
  ctx.fillStyle = COLORS.hint;
  ctx.font = `15px ${FONTS.ui}`;
  ctx.fillText("Write with the pen, paste an image with Ctrl+V, or just type a message below.", cx, cy + 34);
  ctx.fillText("Circle something with the lasso to ask about it.", cx, cy + 58);
  ctx.restore();
}

// ---------- strokes ----------
// Pen strokes are drawn as a filled outline: the input points are smoothed to remove the jitter
// of raw pointer coordinates, the width follows pen pressure (or drawing speed for a mouse),
// and both ends are rounded. Lasso loops are drawn as a plain smoothed line.

const STREAMLINE = 0.5;   // 0 = raw input, closer to 1 = smoother but lags further behind
const CAP_STEPS = 8;      // points per rounded end

function strokePath(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

function pressureWidth(base, p) {
  return base * (0.35 + 1.3 * p);
}

// Each point moves only part of the way toward the next raw point; the last raw point is kept
// so the stroke still ends where the pointer was lifted.
function smoothPoints(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  let prev = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    prev = { x: prev.x + (p.x - prev.x) * (1 - STREAMLINE), y: prev.y + (p.y - prev.y) * (1 - STREAMLINE), p: p.p, t: p.t };
    out.push(prev);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Pressure per point: the pen's own (smoothed, it is noisy), or for a mouse a value that
// thins the line slightly when drawing fast, like ink.
function pressures(pts, hasPressure) {
  if (hasPressure) {
    let v = pts[0].p;
    return pts.map((p) => (v += (p.p - v) * 0.4));
  }
  let v = 0.5;
  return pts.map((p, i) => {
    if (i === 0) return v;
    const q = pts[i - 1];
    const dt = Math.max(1, (p.t ?? 0) - (q.t ?? 0));
    const speed = Math.hypot(p.x - q.x, p.y - q.y) / dt;   // px per ms
    return (v += (0.5 - Math.min(speed, 2.5) * 0.09 - v) * 0.25);
  });
}

// Smoothed points and pressures in document coordinates, cached until the stroke grows.
function inkGeometry(stroke) {
  if (stroke._ink && stroke._inkN === stroke.points.length) return stroke._ink;
  const pts = smoothPoints(stroke.points);
  stroke._ink = { pts, press: pressures(pts, stroke.hasPressure) };
  stroke._inkN = stroke.points.length;
  return stroke._ink;
}

// Closed outline around the centre line: left side, rounded end, right side back, rounded start.
function outlinePolygon(pts, radii) {
  const n = pts.length;
  const left = [];
  const right = [];
  const normals = [];
  let nx = 0, ny = -1;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      nx = -dy / len;
      ny = dx / len;
    }
    normals.push([nx, ny]);
    left.push([pts[i].x + nx * radii[i], pts[i].y + ny * radii[i]]);
    right.push([pts[i].x - nx * radii[i], pts[i].y - ny * radii[i]]);
  }
  const cap = (p, r, from) => {
    const out = [];
    for (let k = 1; k < CAP_STEPS; k++) {
      const a = from - (Math.PI * k) / CAP_STEPS;
      out.push([p.x + Math.cos(a) * r, p.y + Math.sin(a) * r]);
    }
    return out;
  };
  const endAngle = Math.atan2(normals[n - 1][1], normals[n - 1][0]);
  const startAngle = Math.atan2(normals[0][1], normals[0][0]) + Math.PI;
  return [
    ...left,
    ...cap(pts[n - 1], radii[n - 1], endAngle),
    ...right.reverse(),
    ...cap(pts[0], radii[0], startAngle)
  ];
}

// Draws a stroke. `scale` and `offset` map document coordinates for crops.
export function drawStroke(ctx, stroke, color, scale = 1, ox = 0, oy = 0) {
  if (!stroke.points.length) return;
  const geo = inkGeometry(stroke);
  const pts = scale === 1 && ox === 0 && oy === 0
    ? geo.pts
    : geo.pts.map((p) => ({ x: (p.x - ox) * scale, y: (p.y - oy) * scale }));
  const base = stroke.width * scale;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const b = strokeBounds(stroke);
  if (pts.length === 1 || Math.max(b.w, b.h) <= stroke.width * 2.6) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, pressureWidth(base, geo.press[0]) / 2, 0, Math.PI * 2);
    ctx.fill();
  } else if (stroke.tool === "select") {
    ctx.lineWidth = base;
    strokePath(ctx, pts);
    ctx.stroke();
  } else {
    const radii = geo.press.map((p) => pressureWidth(base, p) / 2);
    pathFromPoints(ctx, outlinePolygon(pts, radii), true);
    ctx.fill();
  }
  ctx.restore();
}

// ---------- images ----------

// `lifted`: the image is being dragged, so it gets a deeper shadow and an accent outline.
export function drawImageItem(ctx, it, lifted = false) {
  ctx.save();
  ctx.shadowColor = lifted ? "rgba(15, 15, 30, 0.22)" : "rgba(15, 15, 30, 0.10)";
  ctx.shadowBlur = lifted ? 34 : 18;
  ctx.shadowOffsetY = lifted ? 12 : 4;
  ctx.fillStyle = "#fff";
  roundRect(ctx, it.x, it.y, it.w, it.h, 8);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  ctx.drawImage(it.img, it.x, it.y, it.w, it.h);
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = lifted ? COLORS.lasso : "rgba(24, 24, 27, 0.08)";
  ctx.lineWidth = lifted ? 1.5 : 1;
  roundRect(ctx, it.x + 0.5, it.y + 0.5, it.w - 1, it.h - 1, 8);
  ctx.stroke();
  ctx.restore();
}

// Images are moved by pressing and holding anywhere on them; only resizing has a handle.
export const HANDLE = { corner: 16 };

export function resizeHandle(it) {
  return { x: it.x + it.w - HANDLE.corner / 2, y: it.y + it.h - HANDLE.corner / 2, w: HANDLE.corner, h: HANDLE.corner };
}

export function drawResizeHandle(ctx, it) {
  const h = resizeHandle(it);
  ctx.save();
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = COLORS.tutor;
  ctx.lineWidth = 2;
  ctx.shadowColor = "rgba(15, 15, 30, 0.18)";
  ctx.shadowBlur = 4;
  ctx.beginPath();
  ctx.arc(h.x + h.w / 2, h.y + h.h / 2, h.w / 2 - 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.stroke();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------- tutor output as drawing operations ----------
// A tutor block is { w, h, ops } in local coordinates. Op types:
// path {pts, closed, width}, fill {pts, color}, dot {x, y, r}, card {x, y, w, h, r, color},
// text {x, y, text, size, color, weight, font}. Text ops with `w0` (index of the first word) are
// revealed word by word; ops marked `late` fade in once all words are shown.

export function wrapText(ctx, text, font, maxWidth) {
  ctx.save();
  ctx.font = font;
  const lines = [];
  for (const para of String(text).split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      const test = `${line} ${word}`;
      if (ctx.measureText(test).width <= maxWidth) line = test;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  const width = Math.max(0, ...lines.map((l) => ctx.measureText(l).width));
  ctx.restore();
  return { lines, width };
}

function fontFor(op) {
  return `${op.weight || 400} ${op.size}px ${op.font === "ui" ? FONTS.ui : FONTS.hand}`;
}

// With `wordStart` set, each line op records the index of its first word for the reveal.
function textOps(ctx, text, { x, y, size, lineHeight, color, weight = 400, maxWidth, font = "hand", wordStart = null }) {
  const { lines, width } = wrapText(ctx, text, fontFor({ size, weight, font }), maxWidth);
  let next = wordStart;
  const ops = lines.map((line, i) => {
    const op = { t: "text", x, y: y + i * lineHeight, text: line, size, color, weight, font };
    if (wordStart !== null) {
      op.w0 = next;
      next += line ? line.split(" ").length : 0;
    }
    return op;
  });
  return { ops, w: width, h: lines.length * lineHeight, words: wordStart === null ? 0 : next - wordStart };
}

function wobblePoints(r, pts, amp) {
  return pts.map(([x, y]) => [x + (r() - 0.5) * amp, y + (r() - 0.5) * amp]);
}

function wobbleLine(r, ax, ay, bx, by, amp, overshoot = 0) {
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const ux = (bx - ax) / len, uy = (by - ay) / len;
  const nx = -uy, ny = ux;
  const o1 = overshoot * (0.3 + r()), o2 = overshoot * (0.3 + r());
  ax -= ux * o1; ay -= uy * o1; bx += ux * o2; by += uy * o2;
  const n = Math.max(2, Math.ceil(len / 14));
  const bow = (r() - 0.5) * amp * 2 * Math.min(1, len / 90);
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const off = bow * Math.sin(Math.PI * t) + (i === 0 || i === n ? 0 : (r() - 0.5) * amp * 0.5);
    pts.push([ax + (bx - ax) * t + nx * off, ay + (by - ay) * t + ny * off]);
  }
  return pts;
}

function catmullRom(pts, samples = 8) {
  if (pts.length < 3) return pts.slice();
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    for (let s = 0; s < samples; s++) {
      const t = s / samples, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
    }
  }
  out.push(pts[pts.length - 1].slice());
  return out;
}

function ellipsePoints(r, cx, cy, rx, ry) {
  const n = 40;
  const start = r() * Math.PI * 2;
  const sweep = Math.PI * 2 + 0.25;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = start + (sweep * i) / n;
    const k = 1 + (r() - 0.5) * 0.04 + (i / n) * 0.03;
    pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return pts;
}

function shiftOps(ops, dx, dy) {
  for (const op of ops) {
    if (op.pts) op.pts = op.pts.map(([x, y]) => [x + dx, y + dy]);
    if ("x" in op) {
      op.x += dx;
      op.y += dy;
    }
  }
}

function opsBounds(ctx, ops) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x, y) => {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  };
  for (const op of ops) {
    if (op.pts) for (const [x, y] of op.pts) add(x, y);
    else if (op.t === "dot") { add(op.x - op.r, op.y - op.r); add(op.x + op.r, op.y + op.r); }
    else if (op.t === "card") { add(op.x, op.y); add(op.x + op.w, op.y + op.h); }
    else if (op.t === "text") {
      ctx.save();
      ctx.font = fontFor(op);
      const w = ctx.measureText(op.text).width;
      ctx.restore();
      const left = op.align === "center" ? op.x - w / 2 : op.align === "right" ? op.x - w : op.x;
      const top = op.baseline === "alphabetic" ? op.y - op.size * 0.85 : op.middle ? op.y - op.size * 0.6 : op.y;
      add(left, top);
      add(left + w, top + op.size * 1.2);
    }
  }
  if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

// Converts a validated diagram spec into drawing operations that fit in maxW x maxH.
export function buildDiagram(ctx, spec, maxW, maxH, seed) {
  const r = rng(seed);
  const s = Math.min(maxW / spec.width, maxH / spec.height, 1.6);
  const P = (x, y) => [x * s, y * s];
  const fills = [];
  const ops = [];
  const width = 2;
  const amp = 2.2;

  for (const e of spec.elements) {
    if (e.type === "line") {
      ops.push({ t: "path", pts: wobbleLine(r, ...P(e.x1, e.y1), ...P(e.x2, e.y2), amp), width });
    } else if (e.type === "arrow") {
      const [ax, ay] = P(e.x1, e.y1), [bx, by] = P(e.x2, e.y2);
      ops.push({ t: "path", pts: wobbleLine(r, ax, ay, bx, by, amp), width });
      const ang = Math.atan2(by - ay, bx - ax);
      for (const side of [-1, 1]) {
        const a = ang + Math.PI + side * (0.45 + (r() - 0.5) * 0.1);
        ops.push({ t: "path", pts: wobbleLine(r, bx, by, bx + Math.cos(a) * 12, by + Math.sin(a) * 12, 0.8), width });
      }
    } else if (e.type === "rect") {
      const [x, y] = P(e.x, e.y), [x2, y2] = P(e.x + e.w, e.y + e.h);
      const corners = [[x, y], [x2, y], [x2, y2], [x, y2], [x, y]];
      for (let i = 0; i < 4; i++) {
        ops.push({ t: "path", pts: wobbleLine(r, ...corners[i], ...corners[i + 1], amp, 3), width });
      }
    } else if (e.type === "ellipse") {
      const [cx, cy] = P(e.cx, e.cy);
      ops.push({ t: "path", pts: ellipsePoints(r, cx, cy, e.rx * s, e.ry * s), width });
    } else if (e.type === "dot") {
      const [x, y] = P(e.x, e.y);
      ops.push({ t: "dot", x, y, r: 3.4 });
    } else if (e.type === "curve") {
      const pts = e.points.map(([x, y]) => P(x, y));
      ops.push({ t: "path", pts: wobblePoints(r, catmullRom(pts), 0.9), width });
    } else if (e.type === "fill") {
      const pts = e.points.map(([x, y]) => P(x, y));
      fills.push({ t: "fill", pts: wobblePoints(r, pts, 1.5), color: e.color === "red" ? COLORS.fillRed : COLORS.fillTeal });
    } else if (e.type === "label") {
      const [x, y] = P(e.x, e.y);
      ops.push({ t: "text", x, y, text: e.text, size: TEXT.labelSize, color: COLORS.tutor, middle: true });
    }
  }

  const all = [...fills, ...ops];
  // Include the declared box so the diagram keeps its intended proportions.
  const box = { t: "box", pts: [[0, 0], [spec.width * s, spec.height * s]] };
  const b = opsBounds(ctx, [...all, box]);
  shiftOps(all, -b.x, -b.y);
  return { w: b.w, h: b.h, ops: all };
}

function hexToRgba(hex, alpha) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function cubicPoint(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
}

// Samples a path's commands into polylines (one per subpath) for filling.
function flattenCmds(cmds, s) {
  const subs = [];
  let cur = null, start = null, pts = null;
  const flush = () => {
    if (pts && pts.length > 2) subs.push(pts);
    pts = null;
  };
  for (const c of cmds) {
    if (c[0] === "M") {
      flush();
      cur = start = [c[1] * s, c[2] * s];
      pts = [cur];
    } else if (c[0] === "L" && cur) {
      cur = [c[1] * s, c[2] * s];
      pts.push(cur);
    } else if (c[0] === "C" && cur) {
      const p1 = [c[1] * s, c[2] * s], p2 = [c[3] * s, c[4] * s], p3 = [c[5] * s, c[6] * s];
      const n = Math.max(6, Math.min(24, Math.ceil((Math.hypot(p1[0] - cur[0], p1[1] - cur[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1])) / 8)));
      for (let i = 1; i <= n; i++) pts.push(cubicPoint(cur, p1, p2, p3, i / n));
      cur = p3;
    } else if (c[0] === "Z") {
      cur = start;
    }
  }
  flush();
  return subs;
}

// Converts a drawing description from the server (parsed SVG) into hand-drawn operations that fit
// in maxW x maxH. Each shape's operations share a shape index (pi) so the page can draw them one
// shape after another; pn is the number of shapes plus texts.
export function buildDrawing(ctx, spec, maxW, maxH, seed) {
  const r = rng(seed);
  const s = Math.min(maxW / spec.width, maxH / spec.height, 1.6);
  const amp = Math.min(1.8, 0.7 + s * 0.9);
  const all = [];
  let pi = 0;

  for (const shape of spec.shapes) {
    const tag = (op) => {
      op.pi = pi;
      if (shape.opacity < 1) op.alpha = shape.opacity;
      all.push(op);
    };
    if (shape.fill) {
      const alpha = Math.max(0.12, Math.min(0.6, 0.5 * shape.fillOpacity));
      for (const pts of flattenCmds(shape.cmds, s)) tag({ t: "fill", pts: wobblePoints(r, pts, 1.2), color: hexToRgba(shape.fill, alpha), sharp: true });
    }
    if (shape.stroke) {
      const color = shape.stroke === "ink" ? null : shape.stroke;
      const width = Math.max(1.4, Math.min(3.4, shape.strokeWidth * s * 0.9));
      let cur = null, start = null, run = null;
      const flushRun = () => {
        if (run && run.length > 1) tag({ t: "path", pts: wobblePoints(r, catmullRom(run, 5), 0.8), width, color });
        run = null;
      };
      const line = (a, b) => tag({ t: "path", pts: wobbleLine(r, a[0], a[1], b[0], b[1], amp, 0), width, color });
      for (const c of shape.cmds) {
        if (c[0] === "M") {
          flushRun();
          cur = start = [c[1] * s, c[2] * s];
        } else if (c[0] === "L" && cur) {
          flushRun();
          const p = [c[1] * s, c[2] * s];
          line(cur, p);
          cur = p;
        } else if (c[0] === "C" && cur) {
          const p1 = [c[1] * s, c[2] * s], p2 = [c[3] * s, c[4] * s], p3 = [c[5] * s, c[6] * s];
          const len = Math.hypot(p1[0] - cur[0], p1[1] - cur[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
          const n = Math.max(4, Math.min(20, Math.ceil(len / 12)));
          if (!run) run = [cur];
          for (let i = 1; i <= n; i++) run.push(cubicPoint(cur, p1, p2, p3, i / n));
          cur = p3;
        } else if (c[0] === "Z" && cur && start) {
          flushRun();
          if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 0.8) line(cur, start);
          cur = start;
        }
      }
      flushRun();
      if (shape.arrow) {
        const bx = shape.arrow.x * s, by = shape.arrow.y * s;
        for (const side of [-1, 1]) {
          const a = shape.arrow.angle + Math.PI + side * (0.45 + (r() - 0.5) * 0.1);
          tag({ t: "path", pts: wobbleLine(r, bx, by, bx + Math.cos(a) * 11, by + Math.sin(a) * 11, 0.6), width, color });
        }
      }
    }
    pi++;
  }

  for (const t of spec.texts) {
    const size = Math.max(14, Math.min(26, t.size * s * 1.2));
    const op = { t: "text", x: t.x * s, y: t.y * s, text: t.text, size, color: t.fill === "ink" ? COLORS.tutor : t.fill, align: t.anchor === "middle" ? "center" : t.anchor === "end" ? "right" : "left", baseline: "alphabetic", halo: true };
    op.pi = pi++;
    all.push(op);
  }
  for (const op of all) {
    op.late = true;
    op.pn = pi;
  }

  const box = { t: "box", pts: [[0, 0], [spec.width * s, spec.height * s]] };
  const b = opsBounds(ctx, [...all, box]);
  shiftOps(all, -b.x, -b.y);
  return { w: b.w, h: b.h, ops: all, units: pi };
}

// Lays out a tutor reply: an optional "Read as" line, the wrapped text, and an optional diagram
// placed to the right of the text when there is room, otherwise below it.
// `words` is the number of words revealed one by one.
export function layoutReply(ctx, { reading, text, diagram }, availableWidth, seed, wrapWidth = TEXT.wrapWidth) {
  const wrap = Math.min(wrapWidth, Math.max(160, availableWidth));
  const ops = [];
  let y = 0;
  let w = 0;

  if (reading) {
    const shown = reading.length > 160 ? reading.slice(0, 157) + "..." : reading;
    const block = textOps(ctx, `Read as "${shown}"`, { x: 0, y, size: 13, lineHeight: 18, color: COLORS.tutorSoft, weight: 500, maxWidth: wrap, font: "ui" });
    ops.push(...block.ops);
    y += block.h + 8;
    w = Math.max(w, block.w);
  }

  const main = textOps(ctx, text, { x: 0, y, size: TEXT.replySize, lineHeight: TEXT.replyLine, color: COLORS.tutor, maxWidth: wrap, wordStart: 0 });
  ops.push(...main.ops);
  const textBottom = y + main.h;
  w = Math.max(w, main.w);
  let h = textBottom;

  if (diagram) {
    const gap = 28;
    const isDrawing = Array.isArray(diagram.shapes);
    const besideRoom = availableWidth - wrap - gap;
    const beside = besideRoom >= 180;
    const maxW = isDrawing
      ? (beside ? Math.min(DRAWING.maxW, besideRoom) : Math.min(DRAWING.belowW, availableWidth))
      : (beside ? Math.min(320, besideRoom) : Math.min(320, availableWidth));
    const d = isDrawing ? buildDrawing(ctx, diagram, maxW, DRAWING.maxH, seed) : buildDiagram(ctx, diagram, maxW, 240, seed);
    const dx = beside ? wrap + gap : 0;
    const dy = beside ? y : textBottom + 14;
    shiftOps(d.ops, dx, dy);
    for (const op of d.ops) op.late = true;
    ops.push(...d.ops);
    w = Math.max(w, dx + d.w);
    h = Math.max(h, dy + d.h);
  }
  return { w, h, ops, words: main.words, units: diagram?.shapes ? diagram.shapes.length + diagram.texts.length : 0 };
}

// A message the student typed: plain text on a soft rounded card.
export function layoutUserNote(ctx, text, availableWidth) {
  const padX = 16, padY = 11;
  const maxText = Math.min(460, Math.max(160, availableWidth)) - 2 * padX;
  const body = textOps(ctx, text, { x: padX, y: padY, size: 15, lineHeight: 22, color: COLORS.noteText, maxWidth: maxText, font: "ui" });
  const w = body.w + 2 * padX;
  const h = body.h + 2 * padY - 2;
  return { w, h, ops: [{ t: "card", x: 0, y: 0, w, h, r: 14, color: COLORS.note }, ...body.ops] };
}

function pathFromPoints(ctx, pts, closed) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  if (pts.length < 3) {
    for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
  }
  if (closed) ctx.closePath();
}

// True while the item's words are still appearing (or its diagram is fading in).
export function isRevealing(item, now) {
  const rv = item.reveal;
  return Boolean(rv) && now < rv.start + rv.words * rv.msPerWord + (rv.drawMs || 0) + REVEAL.fadeMs;
}

// Draws one text op; with `shown` words visible (fractional: the next word is fading in).
function drawText(ctx, op, shown) {
  ctx.fillStyle = op.color || COLORS.tutor;
  ctx.font = fontFor(op);
  ctx.textBaseline = op.baseline || (op.middle ? "middle" : "top");
  ctx.textAlign = op.align || "left";
  if (op.halo) {
    // A paper-colored outline keeps a label readable where it crosses the drawing.
    ctx.save();
    ctx.lineWidth = 5;
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.strokeText(op.text, op.x, op.y);
    ctx.restore();
  }
  if (op.w0 === undefined || shown === Infinity) {
    ctx.fillText(op.text, op.x, op.y);
    return;
  }
  const k = shown - op.w0;
  if (k <= 0) return;
  const words = op.text.split(" ");
  const full = Math.floor(k);
  if (full >= words.length) {
    ctx.fillText(op.text, op.x, op.y);
    return;
  }
  const prefix = words.slice(0, full).join(" ");
  if (prefix) ctx.fillText(prefix, op.x, op.y);
  const x = op.x + (prefix ? ctx.measureText(`${prefix} `).width : 0);
  ctx.save();
  ctx.globalAlpha *= k - full;
  ctx.fillText(words[full], x, op.y);
  ctx.restore();
}

export function drawTutorItem(ctx, item, now = performance.now()) {
  const rv = item.reveal;
  const shown = rv ? (now - rv.start) / rv.msPerWord : Infinity;
  const lateAlpha = rv ? Math.max(0, Math.min(1, (shown - rv.words) * rv.msPerWord / REVEAL.fadeMs)) : 1;
  // Drawings appear shape by shape once the words are done.
  const drawStart = rv ? rv.start + rv.words * rv.msPerWord : 0;
  const progress = rv && rv.drawMs ? Math.max(0, Math.min(1, (now - drawStart) / rv.drawMs)) : 1;

  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const op of item.ops) {
    let alpha = 1;
    let frac = 1;
    if (op.late) {
      if (op.pn) {
        const k = progress >= 1 ? 1 : progress * op.pn - op.pi;
        if (k <= 0) continue;
        frac = Math.min(1, k);
        alpha = frac;
      } else {
        if (lateAlpha <= 0) continue;
        alpha = lateAlpha;
      }
    }
    ctx.globalAlpha = alpha * (op.alpha ?? 1);
    if (op.t === "card") {
      ctx.fillStyle = op.color;
      roundRect(ctx, op.x, op.y, op.w, op.h, op.r);
      ctx.fill();
    } else if (op.t === "fill") {
      ctx.fillStyle = op.color;
      if (op.sharp) {
        ctx.beginPath();
        ctx.moveTo(op.pts[0][0], op.pts[0][1]);
        for (const p of op.pts.slice(1)) ctx.lineTo(p[0], p[1]);
        ctx.closePath();
      } else pathFromPoints(ctx, op.pts, true);
      ctx.fill();
    } else if (op.t === "path") {
      ctx.strokeStyle = op.color || COLORS.tutor;
      ctx.lineWidth = op.width || 2;
      ctx.globalAlpha = op.alpha ?? (op.late && !op.pn ? alpha : 1);
      // While a drawing is being revealed, a stroke is drawn from its start to the fraction shown.
      const pts = frac < 1 ? op.pts.slice(0, Math.max(2, Math.ceil(frac * op.pts.length))) : op.pts;
      pathFromPoints(ctx, pts, false);
      ctx.stroke();
    } else if (op.t === "dot") {
      ctx.fillStyle = COLORS.tutor;
      ctx.beginPath();
      ctx.arc(op.x, op.y, op.r, 0, Math.PI * 2);
      ctx.fill();
    } else if (op.t === "text") {
      drawText(ctx, op, op.late ? Infinity : shown);
    }
  }
  ctx.restore();
}

// Three pulsing dots where the reply will appear.
export function drawWaiting(ctx, at, now = performance.now()) {
  ctx.save();
  ctx.fillStyle = COLORS.tutor;
  for (let i = 0; i < 3; i++) {
    const phase = (now / 420 - i * 0.35) * Math.PI;
    const t = (Math.sin(phase) + 1) / 2;
    ctx.globalAlpha = 0.25 + 0.65 * t;
    ctx.beginPath();
    ctx.arc(at.x + 6 + i * 14, at.y + 12 - 3 * t, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function drawEraserCursor(ctx, pos, radius) {
  ctx.save();
  ctx.strokeStyle = "rgba(24, 24, 27, 0.45)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// ---------- crops sent to the model ----------

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

// New ink only: dark ink on white, tight crop, longest side at most maxSide.
export function renderInkCrop(strokes, maxSide = 768) {
  const pad = 14;
  const b = unionRects(strokes.map(strokeBounds));
  const box = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
  const scale = Math.min(maxSide / Math.max(box.w, box.h), 2);
  const c = makeCanvas(box.w * scale, box.h * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  for (const s of strokes) {
    drawStroke(ctx, { ...s, width: Math.max(s.width, 1.6 / scale) }, "#111111", scale, box.x, box.y);
  }
  return { dataUrl: c.toDataURL("image/png"), bounds: b };
}

// Selected region: images and user ink inside the loop, without the loop, on white.
export function renderRegionCrop(polygon, images, strokes, maxSide = 1024) {
  const xs = polygon.map((p) => p.x), ys = polygon.map((p) => p.y);
  const box = { x: Math.min(...xs), y: Math.min(...ys) };
  box.w = Math.max(...xs) - box.x;
  box.h = Math.max(...ys) - box.y;
  const scale = Math.min(maxSide / Math.max(box.w, box.h, 1), 3);
  const c = makeCanvas(box.w * scale, box.h * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);

  ctx.save();
  ctx.beginPath();
  polygon.forEach((p, i) => {
    const x = (p.x - box.x) * scale, y = (p.y - box.y) * scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.clip();
  ctx.imageSmoothingQuality = "high";
  for (const im of images) {
    if (!rectsOverlap(im, box)) continue;
    ctx.drawImage(im.img, (im.x - box.x) * scale, (im.y - box.y) * scale, im.w * scale, im.h * scale);
  }
  for (const s of strokes) {
    if (rectsOverlap(strokeBounds(s), box)) drawStroke(ctx, s, "#111111", scale, box.x, box.y);
  }
  ctx.restore();
  return c.toDataURL("image/jpeg", 0.9);
}
