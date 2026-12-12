// Drawing primitives: paper, strokes, images, tutor output (text, diagrams, typed notes)
// and the image crops sent to the server.
import { compileFormula } from "./mathexpr.js";
import { latexToPlain } from "./latex.js";

export const COLORS = {
  paper: "#FCFBF7",
  paperWarm: "#F6F2EA",
  dot: "rgba(42, 36, 28, 0.12)",
  dotMajor: "rgba(42, 36, 28, 0.21)",
  ink: "#262626",
  tutor: "#2B4CB8",
  tutorSoft: "rgba(43, 76, 184, 0.64)",
  fillTeal: "rgba(43, 76, 184, 0.13)",
  fillRed: "rgba(217, 21, 21, 0.13)",
  lasso: "rgba(43, 76, 184, 0.90)",
  hint: "rgba(42, 36, 28, 0.44)",
  hintStrong: "rgba(30, 29, 26, 0.80)",
  note: "#F3EEE5",
  noteText: "#1E1D1A",
  classmate: "#5b4bb7",  // Explain-mode replies: a different ink so they do not look like the tutor
  green: "#158053",      // "Check my work" marks: verified step
  red: "#D91515",        // wrong step (EPFL crimson)
  orange: "#C4750E"      // unsure
};

export const PEN_COLORS = ["#262626", "#E60000", "#2B4CB8", "#168A57"];
export const HIGHLIGHTER_COLORS = ["#FFE066", "#FFB8B4", "#A7F3D0", "#BFDBFE"];
export const NOTE_TINTS = {
  transparent: "transparent",
  cream: "#FFFDF4",
  blush: "#FFF1F0",
  mint: "#F0FDF7"
};

export const FONTS = {
  hand: '"Caveat", "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
  ui: '"Instrument Sans", "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
};

export const GRID = 26;

// Handwriting playback of tutor replies: the text is written letter by letter, then the diagram
// is drawn stroke by stroke. Tune these to change the pace.
export const WRITE = {
  charMs: 30,           // time to write an average letter
  spaceMs: 45,          // pause between words
  lineMs: 120,          // pause before starting the next line
  diagramPauseMs: 200,  // pause between the text and the diagram
  drawPxPerMs: 0.8,     // pen speed along diagram lines (0.8 = 800 px per second)
  minStrokeMs: 80,      // even a tiny stroke takes this long
  liftMs: 70,           // pen lift between two strokes
  dotMs: 80,
  fillFadeMs: 300,      // shaded regions fade in after the outlines are drawn
  maxMs: 20000          // a longer reply is written faster so it never takes more than this
};

export const TEXT = {
  replySize: 27,
  replyLine: 31,
  readingSize: 19,
  readingLine: 23,
  labelSize: 19,
  formulaSize: 32,
  wrapWidth: 440
};

// Diagram sizes on the page (px). The model's own box is scaled up to fit these.
export const DIAGRAM = { maxW: 600, maxH: 440, maxScale: 3, minBeside: 220 };

// Pen colors the tutor may use in diagrams; blue is its default ink.
const PENS = { blue: "#2546a6", red: "#c82323", green: "#2a7b5b", orange: "#b36b12", black: "#141413" };
const FILLS = {
  teal: "rgba(52, 81, 209, 0.14)", blue: "rgba(52, 81, 209, 0.14)", red: "rgba(229, 72, 77, 0.18)",
  green: "rgba(31, 138, 76, 0.16)", yellow: "rgba(240, 190, 30, 0.28)", orange: "rgba(224, 123, 0, 0.18)"
};
const LABEL_SIZES = { small: 16, normal: 19, large: 25 };
// A reply line [[diagram]] marks where the drawing is made during the explanation.
const DIAGRAM_MARK = /^\s*(diagram|drawing|figure|picture|sketch)\s*$/i;

// ---------- geometry helpers ----------

export function rectsOverlap(a, b, gap = 0) {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

export function strokeBounds(stroke) {
  const pts = stroke?.points || [];
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
  if (stroke._bounds && stroke._boundsN === pts.length) return stroke._bounds;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = (stroke.width || (stroke.tool === "highlighter" ? 18 : 2.6)) * 1.2;
  stroke._bounds = { x: minX - pad, y: minY - pad, w: maxX - minX + 2 * pad, h: maxY - minY + 2 * pad };
  stroke._boundsN = pts.length;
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

// Infinite world-space drafting dot grid whose pitch scales smoothly across zoom octaves.
// Accepts either a camera `{ x, y, zoom }` or a legacy vertical scroll number `top`.
export function drawPaper(ctx, cameraOrTop, w, h) {
  if (typeof ctx.createLinearGradient === "function" && h > 0) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, COLORS.paper);
    grad.addColorStop(1, COLORS.paperWarm || "#F6F2EA");
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = COLORS.paper;
  }
  ctx.fillRect(0, 0, w, h);

  const cam = (cameraOrTop && typeof cameraOrTop === "object")
    ? { x: Number(cameraOrTop.x) || 0, y: Number(cameraOrTop.y) || 0, zoom: Number(cameraOrTop.zoom) || 1 }
    : { x: 0, y: Number(cameraOrTop) || 0, zoom: 1 };
  const z = Math.max(0.1, cam.zoom);

  // Pick a world-space grid pitch so on-screen spacing stays comfortably in [22px, 52px].
  let step = GRID;
  while (step * z < 22) step *= 2;
  while (step * z > 52) step /= 2;

  const screenStep = step * z;
  const wx0 = cam.x;
  const wy0 = cam.y;
  const wx1 = cam.x + w / z;
  const wy1 = cam.y + h / z;

  const startX = Math.floor(wx0 / step) * step;
  const startY = Math.floor(wy0 / step) * step;
  const majorStep = step * 4;
  const dotSize = 1.6 / z;
  const half = dotSize / 2;
  const majorSize = 2.2 / z;
  const majorHalf = majorSize / 2;

  ctx.save();
  ctx.scale(z, z);
  ctx.translate(-cam.x, -cam.y);

  // Subtle sub-octave dots fade in smoothly as the student zooms in past 34px screen pitch.
  if (screenStep > 34) {
    const subFade = Math.min(1, (screenStep - 34) / 18) * 0.55;
    const subStep = step / 2;
    const subX = Math.floor(wx0 / subStep) * subStep;
    const subY = Math.floor(wy0 / subStep) * subStep;
    const subDot = 1.2 / z;
    const subHalf = subDot / 2;
    ctx.fillStyle = `rgba(42, 36, 28, ${(0.08 * subFade).toFixed(3)})`;
    for (let y = subY; y <= wy1 + subStep; y += subStep) {
      const yIsCoarse = Math.abs(Math.round(y / step) * step - y) < 1e-4;
      for (let x = subX; x <= wx1 + subStep; x += subStep) {
        if (yIsCoarse && Math.abs(Math.round(x / step) * step - x) < 1e-4) continue;
        ctx.fillRect(x - subHalf, y - subHalf, subDot, subDot);
      }
    }
  }

  // Primary drafting dot grid with gentle emphasis on 4x major intersections.
  ctx.fillStyle = COLORS.dot;
  for (let y = startY; y <= wy1 + step; y += step) {
    const yMajor = Math.abs(Math.round(y / majorStep) * majorStep - y) < 1e-4;
    for (let x = startX; x <= wx1 + step; x += step) {
      if (yMajor && Math.abs(Math.round(x / majorStep) * majorStep - x) < 1e-4) continue;
      ctx.fillRect(x - half, y - half, dotSize, dotSize);
    }
  }

  const mStartX = Math.floor(wx0 / majorStep) * majorStep;
  const mStartY = Math.floor(wy0 / majorStep) * majorStep;
  ctx.fillStyle = COLORS.dotMajor;
  for (let y = mStartY; y <= wy1 + majorStep; y += majorStep) {
    for (let x = mStartX; x <= wx1 + majorStep; x += majorStep) {
      ctx.fillRect(x - majorHalf, y - majorHalf, majorSize, majorSize);
    }
  }

  ctx.restore();
}

// Framed, subtly ruled archival answer sheet drawn directly onto the infinite canvas for mock exams.
export function drawExamZone(ctx, zone, index, x = 48, width = 800) {
  const y0 = zone.y0;
  const h = Math.max(80, zone.y1 - zone.y0);
  const w = Math.max(260, width);
  const headerH = 38;

  ctx.save();
  // Clean warm cotton paper well
  ctx.fillStyle = "rgba(251, 249, 244, 0.88)";
  roundRect(ctx, x, y0, w, h, 12);
  ctx.fill();

  // Clip interior accents (header band, ruled writing guides, subtle EPFL left margin rule)
  ctx.save();
  roundRect(ctx, x, y0, w, h, 12);
  ctx.clip();

  // Faint header strip
  ctx.fillStyle = "rgba(43, 76, 184, 0.05)";
  ctx.fillRect(x, y0, w, headerH);

  // Header bottom hairline
  ctx.strokeStyle = "rgba(43, 76, 184, 0.15)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y0 + headerH + 0.5);
  ctx.lineTo(x + w, y0 + headerH + 0.5);
  ctx.stroke();

  // Subtle left margin rule (Swiss exam booklet feel)
  ctx.strokeStyle = "rgba(217, 21, 21, 0.11)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 28.5, y0 + headerH + 1);
  ctx.lineTo(x + 28.5, y0 + h);
  ctx.stroke();

  // Crisp subtle horizontal ruled guide lines across the writing space
  ctx.strokeStyle = "rgba(43, 76, 184, 0.09)";
  ctx.lineWidth = 1;
  const ruleStep = 32;
  ctx.beginPath();
  for (let ry = y0 + headerH + ruleStep; ry < y0 + h - 10; ry += ruleStep) {
    const py = Math.round(ry) + 0.5;
    ctx.moveTo(x + 14, py);
    ctx.lineTo(x + w - 14, py);
  }
  ctx.stroke();

  // Faint zone header prompt
  const label = zone.headerText || `Your answer — Question ${index + 1} (write, highlight, add text, or attach photo)`;
  ctx.fillStyle = "rgba(30, 29, 26, 0.58)";
  ctx.font = `500 12px ${FONTS.ui}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(label, x + 16, y0 + headerH / 2 + 0.5);

  ctx.restore();

  // Framed dashed perimeter border
  ctx.setLineDash([7, 5]);
  ctx.strokeStyle = "rgba(43, 76, 184, 0.30)";
  ctx.lineWidth = 1.25;
  roundRect(ctx, x + 0.5, y0 + 0.5, w - 1, h - 1, 12);
  ctx.stroke();
  ctx.restore();
}

export function drawEmptyHint(ctx, w, h, inputMode = "laptop") {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const cx = w / 2;
  const cy = Math.max(160, h * 0.38);
  const laptop = inputMode !== "stylus";
  ctx.fillStyle = COLORS.hintStrong;
  ctx.font = `600 22px ${FONTS.ui}`;
  ctx.fillText(laptop ? "Laptop + Photo Mode" : "Stylus Canvas Mode", cx, cy);
  ctx.fillStyle = COLORS.hint;
  ctx.font = `15px ${FONTS.ui}`;
  if (laptop) {
    ctx.fillText("Type a question below, paste an image (Ctrl+V), or snap a photo of your work.", cx, cy + 34);
    ctx.fillText("Step-by-step Socratic hints (1–3) grounded in your course slides.", cx, cy + 58);
  } else {
    ctx.fillText("Write with your stylus, paste an image with Ctrl+V, or type a message below.", cx, cy + 34);
    ctx.fillText("Circle something with the lasso to ask about it.", cx, cy + 58);
  }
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

// Draws a stroke (pen, translucent chisel highlighter, or dashed lasso).
// `scale` and `offset` map document coordinates for crops.
export function drawStroke(ctx, stroke, color, scale = 1, ox = 0, oy = 0) {
  if (!stroke?.points?.length) return;
  const geo = inkGeometry(stroke);
  const pts = scale === 1 && ox === 0 && oy === 0
    ? geo.pts
    : geo.pts.map((p) => ({ x: (p.x - ox) * scale, y: (p.y - oy) * scale }));
  const isHighlighter = stroke.tool === "highlighter";
  const strokeWidth = stroke.width || (isHighlighter ? 18 : 2.6);
  const base = strokeWidth * scale;
  const strokeColor = stroke.tool === "select"
    ? (color || COLORS.lasso)
    : (stroke.color || color || (isHighlighter ? HIGHLIGHTER_COLORS[0] : COLORS.ink));
  const alpha = stroke.opacity != null ? stroke.opacity : (isHighlighter ? 0.36 : 1);

  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = strokeColor;
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (isHighlighter) {
    // Multiply blends marker pigment cleanly over paper/slides without muddying black ink.
    ctx.globalCompositeOperation = "multiply";
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, base / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineWidth = base;
      strokePath(ctx, pts);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const b = strokeBounds(stroke);
  if (pts.length === 1 || Math.max(b.w, b.h) <= strokeWidth * 2.6) {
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
  const rad = Math.max(0, Math.min(r || 0, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// ---------- tutor output as drawing operations ----------
// A tutor block is { w, h, ops } in local coordinates. Op types:
// path {pts, closed, width}, fill {pts, color}, dot {x, y, r}, card {x, y, w, h, r, color},
// text {x, y, text, size, color, weight, font}. Text ops marked `write` and all diagram ops are
// played back as handwriting (see scheduleWriting); other ops appear at once.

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

function fontFor(op, size = op.size) {
  return `${op.weight || 400} ${size}px ${op.font === "ui" ? FONTS.ui : FONTS.hand}`;
}

// Handwritten math: x^2, x^{n+1} and e^(x+1) are raised; x_1 and a_{n} are lowered; * becomes a
// centered dot. Returns segments [{ s, k }] with k = 1 (raised), -1 (lowered) or 0.
export function parseMath(text) {
  const segs = [];
  const re = /([\^_])(?:\{([^}]*)\}|\(([^)]*)\)|(-?\d+(?:\.\d+)?|[A-Za-z]))/g;
  let last = 0;
  let m;
  const plain = (s) => s && segs.push({ s: s.replace(/\*/g, "·"), k: 0 });
  while ((m = re.exec(text))) {
    plain(text.slice(last, m.index));
    segs.push({ s: m[2] ?? m[3] ?? m[4], k: m[1] === "^" ? 1 : -1 });
    last = re.lastIndex;
  }
  plain(text.slice(last));
  return segs.filter((g) => g.s);
}

// Segments of a text op with their x offsets, plus every letter boundary (for the writing sweep).
function segLayout(ctx, op) {
  if (op._segs) return op._segs;
  const segs = op.font === "ui" && !op.math ? [{ s: op.text, k: 0 }] : parseMath(op.text);
  const out = { segs: [], stops: [{ x: 0, space: false }], width: 0 };
  let x = 0;
  ctx.save();
  for (const g of segs) {
    const size = g.k ? Math.round(op.size * 0.62) : op.size;
    ctx.font = fontFor(op, size);
    out.segs.push({ ...g, x, size });
    for (let i = 0; i < g.s.length; i++) {
      out.stops.push({ x: x + ctx.measureText(g.s.slice(0, i + 1)).width, space: g.s[i] === " " });
    }
    x += ctx.measureText(g.s).width;
  }
  ctx.restore();
  out.width = x;
  op._segs = out;
  return out;
}

function drawSegs(ctx, op) {
  const { segs } = segLayout(ctx, op);
  ctx.fillStyle = op.color || COLORS.tutor;
  ctx.textBaseline = op.middle ? "middle" : "top";
  for (const g of segs) {
    ctx.font = fontFor(op, g.size);
    let dy = 0;
    if (g.k === 1) dy = op.middle ? -op.size * 0.32 : -op.size * 0.1;
    else if (g.k === -1) dy = op.middle ? op.size * 0.28 : op.size * 0.5;
    ctx.fillText(g.s, op.x + g.x, op.y + dy);
  }
}

// With `write` set, the line ops are played back as handwriting.
function textOps(ctx, text, { x, y, size, lineHeight, color, weight = 400, maxWidth, font = "hand", write = false, math = false }) {
  const { lines } = wrapText(ctx, text, fontFor({ size, weight, font }), maxWidth);
  const ops = lines.map((line, i) => {
    const op = { t: "text", x, y: y + i * lineHeight, text: line, size, color, weight, font };
    if (write) op.write = true;
    if (math) op.math = true;
    return op;
  });
  const width = Math.max(0, ...ops.map((op) => segLayout(ctx, op).width));
  return { ops, w: width, h: lines.length * lineHeight };
}

// Crisp formula pill used in Mode A (Laptop + Photo) card replies.
function formulaCardOps(ctx, text, { x, y, maxWidth }) {
  const clean = latexToPlain(text);
  const padX = 14, padY = 9;
  let size = 16;
  let op = { t: "text", x: 0, y: 0, text: clean, size, color: "#2338a8", weight: 600, font: "ui", math: true };
  while (size > 12 && segLayout(ctx, op).width + 2 * padX > maxWidth) {
    size -= 1;
    op = { ...op, size, _segs: undefined };
  }
  const w = Math.min(maxWidth, Math.max(80, segLayout(ctx, op).width + 2 * padX));
  const h = Math.round(size * 1.45) + 2 * padY;
  op.x = x + padX;
  op.y = y + padY;
  const bg = { t: "card", x, y, w, h, r: 10, color: "#f4f6ff", stroke: "rgba(52, 81, 209, 0.18)" };
  return { ops: [bg, op], w, h };
}

// A key formula on its own line, written larger and framed by a hand-drawn box.
function formulaOps(ctx, text, { x, y, maxWidth, seed }) {
  const r = rng(seed);
  let size = TEXT.formulaSize;
  let op = { t: "text", x: 0, y: 0, text, size, color: COLORS.tutor, write: true };
  const padX = 16, padY = 10;
  // Shrink a long formula to fit the column.
  while (size > 20 && segLayout(ctx, op).width + 2 * padX > maxWidth) {
    size -= 2;
    op = { ...op, size, _segs: undefined };
  }
  const w = segLayout(ctx, op).width + 2 * padX;
  const h = size * 1.25 + 2 * padY;
  op.x = x + padX;
  op.y = y + padY;
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  const frame = [];
  for (let i = 0; i < 4; i++) {
    frame.push({ t: "path", pts: wobbleLine(r, ...corners[i], ...corners[i + 1], 1.6, 3), width: 1.8, frame: true });
  }
  return { ops: [op, ...frame], w, h };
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
    else if (op.t === "card" || op.t === "highlight") { add(op.x, op.y); add(op.x + op.w, op.y + op.h); }
    else if (op.t === "text") {
      const w = segLayout(ctx, op).width;
      const top = op.middle ? op.y - op.size * 0.6 : op.y;
      add(op.x, top);
      add(op.x + w, top + op.size * 1.2);
    }
  }
  if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

// ---------- exact diagram parts: graphs, angles, polygons ----------

const AXIS_COLOR = "#26262b";
const TICK_COLOR = "rgba(38, 38, 43, 0.75)";
const GRID_COLOR = "rgba(38, 38, 43, 0.12)";
const SERIES = ["blue", "red", "green", "orange"];

// A round tick step (1, 2 or 5 times a power of ten) giving about `target` ticks over `range`.
function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

function formatTick(v, step) {
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return String(Number(v.toFixed(Math.min(4, decimals)))).replace("-", "−");
}

// Concatenates hand-drawn edges into one path, so a polygon is drawn in one pen stroke.
function polyPath(r, pts, closed, amp) {
  const list = closed ? [...pts, pts[0]] : pts;
  const out = [];
  for (let i = 0; i < list.length - 1; i++) {
    const seg = wobbleLine(r, ...list[i], ...list[i + 1], amp);
    out.push(...(i === 0 ? seg : seg.slice(1)));
  }
  return out;
}

// A label positioned by its center; placeLabels may move it off lines and other labels.
function labelOp(ctx, text, cx, cy, size, color, { fixed = false } = {}) {
  const op = { t: "text", x: 0, y: cy, text, size, color, middle: true, write: true, cx, cy, nudge: !fixed, quick: fixed };
  op.x = cx - segLayout(ctx, op).width / 2;
  return op;
}

// Ops for a graph element: grid, axes with arrowheads, ticks with numbers, shaded areas, curves
// sampled from the formulas, and points, all at exact positions. P maps diagram units to pixels.
function graphOps(ctx, r, g, P, s) {
  const fns = g.functions.map((f) => ({ ...f, f: compileFormula(f.fn) })).filter((f) => f.f);
  let { ymin, ymax } = g;
  if (ymin === undefined) {
    // No y range given: fit the curves and points.
    const ys = g.points.map((p) => p.y);
    for (const f of fns) {
      for (let i = 0; i <= 200; i++) {
        const v = f.f(g.xmin + ((g.xmax - g.xmin) * i) / 200);
        if (Number.isFinite(v)) ys.push(v);
      }
    }
    ys.sort((a, b) => a - b);
    // Ignore the extreme tails (asymptotes) when there are enough samples.
    const lo = ys[Math.floor(ys.length * 0.03)] ?? -1, hi = ys[Math.ceil(ys.length * 0.97) - 1] ?? 1;
    const pad = (hi - lo || 2) * 0.12;
    ymin = lo - pad;
    ymax = hi + pad;
    // Show the x-axis when it is reasonably close to the curves.
    if (ymin > 0 && ymin < (ymax - ymin) * 0.5) ymin = 0;
    if (ymax < 0 && -ymax < (ymax - ymin) * 0.5) ymax = 0;
  }
  const X = (v) => g.x + ((v - g.xmin) / (g.xmax - g.xmin)) * g.w;
  const Y = (v) => g.y + g.h - ((v - ymin) / (ymax - ymin)) * g.h;
  const S = (vx, vy) => P(X(vx), Y(vy));
  const ops = [], fills = [], labels = [];

  const x0 = g.xmin <= 0 && g.xmax >= 0 ? 0 : g.xmin;   // where the y-axis stands
  const y0 = ymin <= 0 && ymax >= 0 ? 0 : ymin;          // where the x-axis lies
  const pxW = g.w * s, pxH = g.h * s;
  const xStep = niceStep(g.xmax - g.xmin, Math.max(2, Math.min(8, Math.floor(pxW / 46))));
  const yStep = niceStep(ymax - ymin, Math.max(2, Math.min(7, Math.floor(pxH / 34))));
  const xTicks = [], yTicks = [];
  for (let v = Math.ceil(g.xmin / xStep) * xStep; v <= g.xmax + 1e-9; v += xStep) xTicks.push(v);
  for (let v = Math.ceil(ymin / yStep) * yStep; v <= ymax + 1e-9; v += yStep) yTicks.push(v);

  if (g.grid) {
    for (const v of xTicks) ops.push({ t: "path", pts: [S(v, ymin), S(v, ymax)], width: 1, color: GRID_COLOR, quick: true });
    for (const v of yTicks) ops.push({ t: "path", pts: [S(g.xmin, v), S(g.xmax, v)], width: 1, color: GRID_COLOR, quick: true });
  }

  // Axes, each with an arrowhead at its positive end.
  const axis = (a, b) => {
    ops.push({ t: "path", pts: wobbleLine(r, ...a, ...b, 0.6), width: 1.8, color: AXIS_COLOR });
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (const side of [-1, 1]) {
      const t = ang + Math.PI + side * 0.45;
      ops.push({ t: "path", pts: [b, [b[0] + Math.cos(t) * 10, b[1] + Math.sin(t) * 10]], width: 1.8, color: AXIS_COLOR });
    }
  };
  axis(S(g.xmin, y0), [S(g.xmax, y0)[0] + 10, S(g.xmax, y0)[1]]);
  axis(S(x0, ymin), [S(x0, ymax)[0], S(x0, ymax)[1] - 10]);

  // Ticks and their numbers (fixed positions; other labels move around them).
  for (const v of xTicks) {
    if (Math.abs(v - x0) < xStep * 1e-6 && x0 === 0 && y0 === 0) continue;
    const [px, py] = S(v, y0);
    ops.push({ t: "path", pts: [[px, py - 4], [px, py + 4]], width: 1.4, color: AXIS_COLOR, quick: true });
    ops.push(labelOp(ctx, formatTick(v, xStep), px, py + 15, 14, TICK_COLOR, { fixed: true }));
  }
  for (const v of yTicks) {
    if (Math.abs(v - y0) < yStep * 1e-6 && x0 === 0 && y0 === 0) continue;
    const [px, py] = S(x0, v);
    ops.push({ t: "path", pts: [[px - 4, py], [px + 4, py]], width: 1.4, color: AXIS_COLOR, quick: true });
    const text = formatTick(v, yStep);
    const op = labelOp(ctx, text, 0, py, 14, TICK_COLOR, { fixed: true });
    op.x = px - 8 - segLayout(ctx, op).width;
    ops.push(op);
  }
  if (x0 === 0 && y0 === 0) {
    const [px, py] = S(0, 0);
    ops.push(labelOp(ctx, "0", px - 9, py + 14, 14, TICK_COLOR, { fixed: true }));
  }
  if (g.xlabel) {
    const [px, py] = S(g.xmax, y0);
    const op = labelOp(ctx, g.xlabel, 0, py - 14, 17, AXIS_COLOR);
    op.x = px + 4;
    op.cx = op.x + segLayout(ctx, op).width / 2;
    labels.push(op);
  }
  if (g.ylabel) {
    const [px, py] = S(x0, ymax);
    labels.push(labelOp(ctx, g.ylabel, px + 8 + segLayout(ctx, { t: "text", text: g.ylabel, size: 17 }).width / 2, py - 6, 17, AXIS_COLOR));
  }

  // Shaded areas between a curve and the x-axis (or a second curve).
  for (const a of g.areas) {
    const f1 = compileFormula(a.fn), f2 = a.fn2 ? compileFormula(a.fn2) : () => 0;
    if (!f1 || !f2) continue;
    const clampY = (v) => Math.max(ymin, Math.min(ymax, Number.isFinite(v) ? v : 0));
    const top = [], bottom = [];
    const lo = Math.max(a.from, g.xmin), hi = Math.min(a.to, g.xmax);
    for (let i = 0; i <= 80; i++) {
      const vx = lo + ((hi - lo) * i) / 80;
      top.push(S(vx, clampY(f1(vx))));
      bottom.push(S(vx, clampY(f2(vx))));
    }
    fills.push({ t: "fill", pts: [...top, ...bottom.reverse()], color: FILLS[a.color] || FILLS.blue });
  }

  // Curves: sampled densely, split where they leave the box or jump (asymptotes).
  fns.forEach((f, n) => {
    const color = PENS[f.color || SERIES[n % SERIES.length]];
    const lo = Math.max(g.xmin, f.from ?? g.xmin), hi = Math.min(g.xmax, f.to ?? g.xmax);
    const segs = [];
    let cur = [];
    let prev = null;
    const span = ymax - ymin;
    for (let i = 0; i <= 400; i++) {
      const vx = lo + ((hi - lo) * i) / 400;
      const vy = f.f(vx);
      const ok = Number.isFinite(vy) && vy >= ymin - span * 0.02 && vy <= ymax + span * 0.02;
      const jump = prev !== null && Number.isFinite(vy) && Math.abs(vy - prev) > span * 0.6;
      if (!ok || jump) {
        if (cur.length > 1) segs.push(cur);
        cur = [];
      }
      if (ok) cur.push(S(vx, vy));
      prev = Number.isFinite(vy) ? vy : null;
    }
    if (cur.length > 1) segs.push(cur);
    for (const pts of segs) ops.push({ t: "path", pts, width: 2.4, color, dashed: Boolean(f.dashed) });
    if (f.label && segs.length) {
      // Name the curve near the end of its longest piece.
      const longest = segs.reduce((a, b) => (b.length > a.length ? b : a));
      const [px, py] = longest[Math.floor(longest.length * 0.85)];
      labels.push(labelOp(ctx, f.label, px + 10, py - 16, 17, color));
    }
  });

  // Points at exact coordinates, with optional dashed guides to the axes.
  for (const p of g.points) {
    const color = PENS[p.color] || PENS.red;
    const [px, py] = S(p.x, p.y);
    if (p.guides) {
      ops.push({ t: "path", pts: [[px, py], S(p.x, y0)], width: 1.4, color, dashed: true });
      ops.push({ t: "path", pts: [[px, py], S(x0, p.y)], width: 1.4, color, dashed: true });
    }
    ops.push({ t: "dot", x: px, y: py, r: 4.2, color });
    if (p.label) {
      const op = labelOp(ctx, p.label, px, py - 16, 16, color);
      op.cx = px + segLayout(ctx, op).width / 2 + 8;
      labels.push(op);
    }
  }
  return { ops: [...ops, ...labels], fills };
}

// The small arc (or right-angle square) marking the angle at vertex v between arms toward a and b.
function angleOps(ctx, r, v, a, b, right, label, color) {
  const ua = Math.atan2(a[1] - v[1], a[0] - v[0]);
  const ub = Math.atan2(b[1] - v[1], b[0] - v[0]);
  let sweep = ub - ua;
  while (sweep <= -Math.PI) sweep += 2 * Math.PI;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  const arm = Math.min(Math.hypot(a[0] - v[0], a[1] - v[1]), Math.hypot(b[0] - v[0], b[1] - v[1]));
  const rad = Math.max(10, Math.min(30, arm * 0.3));
  const ops = [];
  if (right) {
    const k = rad * 0.6;
    const p1 = [v[0] + Math.cos(ua) * k, v[1] + Math.sin(ua) * k];
    const p3 = [v[0] + Math.cos(ub) * k, v[1] + Math.sin(ub) * k];
    const p2 = [p1[0] + p3[0] - v[0], p1[1] + p3[1] - v[1]];
    ops.push({ t: "path", pts: [p1, p2, p3], width: 1.8, color });
  } else {
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = ua + (sweep * i) / 24;
      pts.push([v[0] + Math.cos(t) * rad, v[1] + Math.sin(t) * rad]);
    }
    ops.push({ t: "path", pts, width: 1.8, color });
  }
  if (label) {
    const mid = ua + sweep / 2;
    const d = rad + 13;
    ops.push(labelOp(ctx, label, v[0] + Math.cos(mid) * d, v[1] + Math.sin(mid) * d, 17, color));
  }
  return ops;
}

// Moves labels off lines, dots and other labels: each label tries spots around its intended
// position and takes the nearest one that is clear (or the least crowded one).
function placeLabels(ctx, ops) {
  const obstacles = [];
  for (const op of ops) {
    if (op.t === "path") {
      for (let i = 0; i < op.pts.length; i++) {
        const [x, y] = op.pts[i];
        obstacles.push([x, y]);
        const nxt = op.pts[i + 1];
        if (!nxt) continue;
        const n = Math.floor(Math.hypot(nxt[0] - x, nxt[1] - y) / 4);
        for (let k = 1; k < n; k++) obstacles.push([x + ((nxt[0] - x) * k) / n, y + ((nxt[1] - y) * k) / n]);
      }
    } else if (op.t === "dot") {
      for (const [dx, dy] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]]) obstacles.push([op.x + dx, op.y + dy]);
    }
  }
  const box = (op) => {
    const w = segLayout(ctx, op).width;
    return { x: op.x - 3, y: op.y - op.size * 0.62, w: w + 6, h: op.size * 1.24 };
  };
  const placed = ops.filter((op) => op.t === "text" && !op.nudge && op.middle).map(box);
  const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const tries = [[0, 0]];
  for (const d of [8, 14, 22, 32, 46]) {
    for (let k = 0; k < 12; k++) tries.push([Math.cos((k * Math.PI) / 6) * d, Math.sin((k * Math.PI) / 6) * d]);
  }
  for (const op of ops) {
    if (op.t !== "text" || !op.nudge) continue;
    const w = segLayout(ctx, op).width;
    let best = null;
    for (const [dx, dy] of tries) {
      const cand = { x: op.cx + dx - w / 2 - 3, y: op.cy + dy - op.size * 0.62, w: w + 6, h: op.size * 1.24 };
      let hits = 0;
      for (const [x, y] of obstacles) if (x >= cand.x && x <= cand.x + cand.w && y >= cand.y && y <= cand.y + cand.h) hits++;
      let over = 0;
      for (const b of placed) over += overlapArea(cand, b);
      const cost = hits * 40 + over * 2 + Math.hypot(dx, dy);
      if (!best || cost < best.cost) best = { cost, dx, dy, cand };
      if (hits === 0 && over === 0) break;
    }
    op.x = op.cx + best.dx - w / 2;
    op.y = op.cy + best.dy;
    placed.push(best.cand);
  }
}

// Converts a validated diagram spec into drawing operations that fit in maxW x maxH.
export function buildDiagram(ctx, spec, maxW, maxH, seed) {
  const r = rng(seed);
  const s = Math.min(maxW / spec.width, maxH / spec.height, DIAGRAM.maxScale);
  const P = (x, y) => [x * s, y * s];
  const fills = [];
  const ops = [];
  const amp = 2.2;

  for (const e of spec.elements) {
    const color = PENS[e.color] || PENS.blue;
    const width = e.thick ? 3.4 : 2;
    const path = (pts) => ({ t: "path", pts, width, color, dashed: Boolean(e.dashed) });
    if (e.type === "line") {
      ops.push(path(wobbleLine(r, ...P(e.x1, e.y1), ...P(e.x2, e.y2), amp)));
    } else if (e.type === "arrow") {
      const [ax, ay] = P(e.x1, e.y1), [bx, by] = P(e.x2, e.y2);
      ops.push(path(wobbleLine(r, ax, ay, bx, by, amp)));
      const ang = Math.atan2(by - ay, bx - ax);
      const head = e.thick ? 16 : 12;
      for (const side of [-1, 1]) {
        const a = ang + Math.PI + side * (0.45 + (r() - 0.5) * 0.1);
        ops.push({ ...path(wobbleLine(r, bx, by, bx + Math.cos(a) * head, by + Math.sin(a) * head, 0.8)), dashed: false });
      }
    } else if (e.type === "rect") {
      const [x, y] = P(e.x, e.y), [x2, y2] = P(e.x + e.w, e.y + e.h);
      const corners = [[x, y], [x2, y], [x2, y2], [x, y2], [x, y]];
      for (let i = 0; i < 4; i++) ops.push(path(wobbleLine(r, ...corners[i], ...corners[i + 1], amp, 3)));
    } else if (e.type === "ellipse") {
      const [cx, cy] = P(e.cx, e.cy);
      ops.push(path(ellipsePoints(r, cx, cy, e.rx * s, e.ry * s)));
    } else if (e.type === "dot") {
      const [x, y] = P(e.x, e.y);
      ops.push({ t: "dot", x, y, r: 3.6, color });
    } else if (e.type === "curve") {
      const pts = e.points.map(([x, y]) => P(x, y));
      ops.push(path(wobblePoints(r, catmullRom(pts), 0.9)));
    } else if (e.type === "fill") {
      const pts = e.points.map(([x, y]) => P(x, y));
      fills.push({ t: "fill", pts: wobblePoints(r, pts, 1.5), color: FILLS[e.color] || FILLS.blue });
    } else if (e.type === "polygon") {
      const pts = e.points.map(([x, y]) => P(x, y));
      if (e.fill) fills.push({ t: "fill", pts, color: FILLS[e.fill] || FILLS.blue });
      ops.push(path(polyPath(r, pts, e.closed !== false && pts.length > 2, 1.4)));
    } else if (e.type === "angle") {
      ops.push(...angleOps(ctx, r, P(e.x, e.y), P(e.x1, e.y1), P(e.x2, e.y2), e.right, e.label, color));
    } else if (e.type === "graph") {
      const g = graphOps(ctx, r, e, P, s);
      fills.push(...g.fills);
      ops.push(...g.ops);
    } else if (e.type === "label") {
      // x, y is the center of the label.
      ops.push(labelOp(ctx, e.text, ...P(e.x, e.y), LABEL_SIZES[e.size] || LABEL_SIZES.normal, color));
    }
  }
  placeLabels(ctx, ops);

  const all = [...fills, ...ops];
  // Include the declared box so the diagram keeps its intended proportions.
  const box = { t: "box", pts: [[0, 0], [spec.width * s, spec.height * s]] };
  const b = opsBounds(ctx, [...all, box]);
  shiftOps(all, -b.x, -b.y);
  return { w: b.w, h: b.h, ops: all };
}

// Wraps a deterministic math/physics diagram in an elevated Swiss-editorial card with a
// Math-verified pill badge and optional caption line from meta.equation / meta.summary.
export function layoutVerifiedDiagram(ctx, spec, { title = "Verified Diagram", assertionsPassed = true, meta = {}, maxWidth = 540, maxHeight = 360, seed = 42 } = {}) {
  const safeMaxW = Math.max(260, maxWidth);
  const safeMaxH = Math.max(160, maxHeight);
  const padX = 18;
  const padTop = 13;
  const padBottom = 16;
  const headerH = 34;
  const bodyGap = 12;

  const safeSpec = {
    ...spec,
    width: Number(spec?.width) > 0 ? spec.width : 400,
    height: Number(spec?.height) > 0 ? spec.height : 280,
    elements: Array.isArray(spec?.elements) ? spec.elements : []
  };
  const d = buildDiagram(ctx, safeSpec, Math.max(180, safeMaxW - 36), safeMaxH, seed);
  for (const op of d.ops) op.diagram = true;

  const verified = assertionsPassed !== false;
  const badgeLabel = verified ? "✓ Math-verified" : "Unverified";
  const badgeFill = verified ? "#edf9f2" : "#fef6e7";
  const badgeStroke = verified ? "rgba(22, 138, 87, 0.3)" : "rgba(217, 119, 6, 0.35)";
  const badgeColor = verified ? "#168a57" : "#b45309";
  const badgePadX = 10;
  const badgeH = 22;
  const badgeTextOp = { t: "text", x: 0, y: 0, text: badgeLabel, size: 11.5, color: badgeColor, weight: 600, font: "ui", middle: true };
  const badgeW = Math.ceil(segLayout(ctx, badgeTextOp).width + badgePadX * 2);

  const rawTitle = String(title || "Verified Diagram").trim() || "Verified Diagram";
  const measureTitle = (s) => segLayout(ctx, { t: "text", x: 0, y: 0, text: s, size: 14, weight: 600, font: "ui" }).width;
  const rawTitleW = measureTitle(rawTitle);

  const w = Math.ceil(Math.min(
    safeMaxW,
    Math.max(d.w + padX * 2, Math.min(safeMaxW, rawTitleW + badgeW + padX * 2 + 16), Math.min(safeMaxW, 340))
  ));

  // Truncate long titles cleanly so they never collide with the pill badge.
  const maxTitleW = Math.max(80, w - padX * 2 - badgeW - 12);
  let displayTitle = rawTitle;
  if (measureTitle(displayTitle) > maxTitleW) {
    while (displayTitle.length > 4 && measureTitle(`${displayTitle}…`) > maxTitleW) {
      displayTitle = displayTitle.slice(0, -1);
    }
    displayTitle = `${displayTitle.trimEnd()}…`;
  }

  const headerMidY = padTop + headerH / 2 - 2;
  const badgeX = w - padX - badgeW;
  const badgeY = Math.round(headerMidY - badgeH / 2);
  const badgeBg = {
    t: "card",
    x: badgeX,
    y: badgeY,
    w: badgeW,
    h: badgeH,
    r: 11,
    color: badgeFill,
    stroke: badgeStroke
  };
  badgeTextOp.x = badgeX + badgePadX;
  badgeTextOp.y = badgeY + badgeH / 2 + 0.5;

  const titleOp = {
    t: "text",
    x: padX,
    y: badgeY + badgeH / 2 + 0.5,
    text: displayTitle,
    size: 14,
    color: "#262626",
    weight: 600,
    font: "ui",
    middle: true
  };

  const dividerY = padTop + headerH;
  const dividerOp = {
    t: "path",
    pts: [[padX, dividerY], [w - padX, dividerY]],
    width: 1,
    color: "rgba(38, 38, 38, 0.08)"
  };

  const diagramX = Math.max(padX, Math.round((w - d.w) / 2));
  const diagramY = dividerY + bodyGap;
  shiftOps(d.ops, diagramX, diagramY);

  const eq = typeof meta?.equation === "string" ? meta.equation.trim() : "";
  const sum = typeof meta?.summary === "string" ? meta.summary.trim() : "";
  let captionText = "";
  if (eq && sum) captionText = sum.includes(eq) ? sum : `${eq}  ·  ${sum}`;
  else captionText = sum || eq;

  let captionBlock = null;
  if (captionText) {
    captionBlock = textOps(ctx, latexToPlain(captionText), {
      x: padX,
      y: diagramY + d.h + 12,
      size: 12.5,
      lineHeight: 18,
      color: "#52525b",
      weight: 500,
      maxWidth: Math.max(120, w - padX * 2),
      font: "ui",
      math: true
    });
  }

  const contentBottom = captionBlock ? diagramY + d.h + 12 + captionBlock.h : diagramY + d.h;
  const h = Math.ceil(contentBottom + padBottom);

  const cardBg = {
    t: "card",
    x: 0,
    y: 0,
    w,
    h,
    r: 14,
    color: "#ffffff",
    stroke: "rgba(38, 38, 38, 0.11)",
    shadow: true
  };

  const ops = [cardBg, titleOp, badgeBg, badgeTextOp, dividerOp, ...d.ops];
  if (captionBlock) ops.push(...captionBlock.ops);
  return { w, h, ops };
}

function cardAccentFor(turnStage, ink) {
  if (ink === COLORS.classmate) return COLORS.classmate;
  if (turnStage === "completed") return COLORS.green;
  if (turnStage === "analogous_solo_check" || turnStage === "analogous_example") return "#6d4aff";
  if (turnStage === "hint_3") return "#d97706";
  if (turnStage === "out_of_scope") return "#71717a";
  return COLORS.tutor;
}

// Lays out a tutor reply: an optional "Read as" line, the wrapped text, and an optional diagram
// placed to the right of the text when there is room, otherwise below it.
// When `card` is true (Mode A: Laptop + Photo), renders an instant crisp UI-font response card.
export function layoutReply(ctx, { reading, text, diagram, turnStage }, availableWidth, seed, wrapWidth = TEXT.wrapWidth, diagramH = DIAGRAM.maxH, { ink, card = false } = {}) {
  const activeDiagram = diagram && Array.isArray(diagram.elements) && diagram.elements.length ? diagram : null;

  // Blocks: paragraphs (split at blank lines), [[formula]] lines set apart in a frame, and the
  // [[diagram]] line that marks where the drawing comes in the explanation.
  const blocks = [];
  let para = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*\[\[(.+?)\]\]\s*$/);
    if (m && DIAGRAM_MARK.test(m[1])) {
      para = null;
      if (activeDiagram && !blocks.some((b) => b.diagram)) blocks.push({ diagram: true });
    } else if (m) {
      para = null;
      blocks.push({ formula: m[1].trim() });
    } else if (!line.trim()) {
      para = null;
    } else {
      const clean = line.replace(/\[\[|\]\]/g, "");
      if (para) para.push(clean);
      else blocks.push({ para: (para = [clean]) });
    }
  }
  if (activeDiagram && !blocks.some((b) => b.diagram)) {
    const first = blocks.findIndex((b) => b.para);
    blocks.splice(first >= 0 ? first + 1 : blocks.length, 0, { diagram: true });
  }

  if (card) {
    const padL = 22, padR = 20, padY = 16;
    const cardW = Math.min(Math.max(240, wrapWidth), Math.max(240, availableWidth));
    const innerW = Math.max(160, cardW - padL - padR);
    const bodyOps = [];
    let y = padY;
    let contentW = 0;

    if (reading) {
      const shown = reading.length > 160 ? reading.slice(0, 157) + "..." : reading;
      const rBlock = textOps(ctx, `Read from image: "${shown}"`, {
        x: padL, y, size: 12.5, lineHeight: 18, color: COLORS.tutorSoft, weight: 500, maxWidth: innerW, font: "ui"
      });
      bodyOps.push(...rBlock.ops);
      y += rBlock.h + 8;
      contentW = Math.max(contentW, rBlock.w);
    }

    for (const b of blocks) {
      if (b.diagram && activeDiagram) {
        const d = buildDiagram(ctx, activeDiagram, innerW, diagramH, seed);
        shiftOps(d.ops, padL, y + 4);
        bodyOps.push(...d.ops);
        y += d.h + 14;
        contentW = Math.max(contentW, d.w);
      } else if (b.formula) {
        const f = formulaCardOps(ctx, b.formula, { x: padL, y: y + 2, maxWidth: innerW });
        bodyOps.push(...f.ops);
        y += f.h + 12;
        contentW = Math.max(contentW, f.w);
      } else {
        const plain = b.para.map((ln) => latexToPlain(ln)).join("\n");
        const main = textOps(ctx, plain, {
          x: padL, y, size: 15.5, lineHeight: 24, color: "#18181b", weight: 400, maxWidth: innerW, font: "ui", math: true
        });
        bodyOps.push(...main.ops);
        y += main.h + 10;
        contentW = Math.max(contentW, main.w);
      }
    }
    const w = Math.max(Math.min(cardW, Math.max(280, Math.ceil(contentW + padL + padR))), Math.min(cardW, 420));
    const h = Math.max(54, Math.ceil(y - 10 + padY));
    const bg = {
      t: "card", x: 0, y: 0, w, h, r: 14,
      color: "#ffffff",
      stroke: "rgba(24, 24, 27, 0.09)",
      shadow: true,
      accent: cardAccentFor(turnStage, ink)
    };
    return { w, h, ops: [bg, ...bodyOps] };
  }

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

  const textTop = y;
  // The diagram goes beside the text when there is room, otherwise in the text where it is drawn.
  let d = null;
  let beside = false;
  if (activeDiagram) {
    const besideRoom = availableWidth - wrap - 32;
    beside = besideRoom >= DIAGRAM.minBeside;
    d = buildDiagram(ctx, activeDiagram, Math.min(DIAGRAM.maxW, beside ? besideRoom : availableWidth), diagramH, seed);
    for (const op of d.ops) op.diagram = true;
  }

  let h = 0;
  let k = 0;
  for (const b of blocks) {
    if (b.diagram && d) {
      const dx = beside ? wrap + 32 : 0;
      const dy = beside ? textTop : y + 4;
      shiftOps(d.ops, dx, dy);
      ops.push(...d.ops);
      w = Math.max(w, dx + d.w);
      h = Math.max(h, dy + d.h);
      if (!beside) y += d.h + 18;
    } else if (b.formula) {
      const f = formulaOps(ctx, b.formula, { x: 0, y: y + 6, maxWidth: wrap, seed: seed + ++k });
      ops.push(...f.ops);
      y += f.h + 16;
      w = Math.max(w, f.w);
    } else {
      const main = textOps(ctx, b.para.join("\n"), { x: 0, y, size: TEXT.replySize, lineHeight: TEXT.replyLine, color: ink || COLORS.tutor, maxWidth: wrap, write: true });
      ops.push(...main.ops);
      y += main.h + 12;
      w = Math.max(w, main.w);
    }
  }
  h = Math.max(h, y);
  return { w, h, ops };
}

// ---------- handwriting playback ----------

// Gives each op of a tutor reply its place on a timeline: op.t0..op.t1 in ms from the start.
// Everything is played in reply order: text line by line (a formula's frame right after the
// formula), and the diagram where it sits in the explanation: outlines, arrows, dots and labels in
// the order the tutor listed them, then its shaded regions fade in. Returns the total duration.
export function scheduleWriting(ctx, ops) {
  let t = 0;
  let started = false;
  let afterDiagram = false;
  const pause = (ms) => {
    if (started) t += ms;
    started = true;
  };

  const writeText = (op) => {
    const avg = op.size * 0.42;
    const { stops } = segLayout(ctx, op);
    op.cx = [0];   // x of each letter boundary, from the start of the line
    op.ct = [0];   // time each letter starts, from op.t0
    let time = 0;
    for (let i = 1; i < stops.length; i++) {
      const w = stops[i].x - stops[i - 1].x;
      time += stops[i].space ? WRITE.spaceMs : WRITE.charMs * Math.min(1.8, Math.max(0.45, w / avg));
      op.cx.push(stops[i].x);
      op.ct.push(time);
    }
    if (op.quick) time *= 0.35; // tick numbers and other small print
    op.t0 = t;
    op.t1 = t + time;
    t = op.t1;
  };
  const drawPath = (op) => {
    op.len = [0];
    for (let k = 1; k < op.pts.length; k++) {
      const [ax, ay] = op.pts[k - 1], [bx, by] = op.pts[k];
      op.len.push(op.len[k - 1] + Math.hypot(bx - ax, by - ay));
    }
    op.t0 = t;
    op.t1 = t + (op.quick ? 30 : Math.max(WRITE.minStrokeMs, op.len[op.len.length - 1] / WRITE.drawPxPerMs));
    t = op.t1;
  };

  let i = 0;
  while (i < ops.length) {
    const op = ops[i];
    if (op.diagram) {
      // The diagram's ops are contiguous; draw them as one sequence.
      const group = [];
      while (i < ops.length && ops[i].diagram) group.push(ops[i++]);
      pause(WRITE.diagramPauseMs);
      group.filter((g) => g.t !== "fill").forEach((g, n) => {
        if (n > 0) t += g.quick ? 10 : WRITE.liftMs;
        if (g.t === "path") drawPath(g);
        else if (g.t === "text") writeText(g);
        else {
          g.t0 = t;
          g.t1 = t + WRITE.dotMs;
          t = g.t1;
        }
      });
      const fills = group.filter((g) => g.t === "fill");
      for (const g of fills) {
        g.t0 = t;
        g.t1 = t + WRITE.fillFadeMs;
      }
      if (fills.length) t += WRITE.fillFadeMs;
      afterDiagram = true;
      continue;
    }
    if (op.t === "highlight") {
      pause(WRITE.liftMs);
      op.t0 = t;
      op.t1 = t + 240;
      t = op.t1;
    } else if (op.t === "fill" && op.layer === "under") {
      op.t0 = t;
      op.t1 = t + 200;
    } else if (op.t === "card" && op.fadeIn) {
      op.t0 = t;
      op.t1 = t + 180;
      t = op.t1;
    } else if (op.t === "text" && op.fadeIn) {
      op.t0 = Math.max(0, t - 160);
      op.t1 = Math.max(op.t0 + 120, t);
    } else if (op.frame) {
      pause(WRITE.liftMs);
      drawPath(op);
    } else if (op.t === "text" && op.write) {
      pause(afterDiagram ? WRITE.diagramPauseMs : WRITE.lineMs);
      afterDiagram = false;
      writeText(op);
    }
    i++;
  }
  return t;
}

// The part of a path drawn after `len` pixels of pen travel.
function partialPoints(op, len) {
  const out = [op.pts[0]];
  for (let k = 1; k < op.pts.length; k++) {
    if (op.len[k] <= len) {
      out.push(op.pts[k]);
      continue;
    }
    const seg = op.len[k] - op.len[k - 1] || 1;
    const f = (len - op.len[k - 1]) / seg;
    const [ax, ay] = op.pts[k - 1], [bx, by] = op.pts[k];
    out.push([ax + (bx - ax) * f, ay + (by - ay) * f]);
    break;
  }
  return out;
}

// Printed (not handwritten) blocks on a warm archival card: used for exam questions and the exam header.
// blocks: [{ text, weight?, indent?, gap? }]. Strips Markdown bold/italic markers and renders LaTeX cleanly with math: true.
function cleanPrintedMd(text) {
  return String(text || "")
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, inner) => latexToPlain(inner.trim()))
    .replace(/(^|[^\w\\])\$([^$\n]+?)\$(?!\d)/g, (_, pre, inner) => pre + latexToPlain(inner.trim()))
    .replace(/(^|[\s(])\$(?=[A-Za-z\\])/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1");
}

export function layoutPrinted(ctx, blocks, width) {
  const pad = 18;
  const size = 16.5;
  const lineHeight = 25;
  const ops = [];
  let y = pad;
  for (const b of blocks) {
    const indent = b.indent || 0;
    const cleaned = latexToPlain(cleanPrintedMd(b.text));
    const r = textOps(ctx, cleaned, {
      x: pad + indent,
      y,
      size,
      lineHeight,
      color: "#1E1D1A",
      weight: b.weight || 400,
      maxWidth: width - 2 * pad - indent,
      font: "ui",
      math: true
    });
    ops.push(...r.ops);
    y += r.h + (b.gap ?? 8);
  }
  const h = Math.ceil(y + pad - 8);
  return { w: width, h, ops: [{ t: "card", x: 0, y: 0, w: width, h, r: 12, color: "#F4EFE6", stroke: "rgba(38, 34, 28, 0.11)" }, ...ops] };
}

// An exam question: bold label with its points, the statement, then each sub-question with its points.
export function layoutQuestion(ctx, { label, points, statementMd, subparts }, width) {
  const pts = (n) => `${n} pt${n === 1 ? "" : "s"}`;
  return layoutPrinted(ctx, [
    { text: `${label} (${pts(points)})`, weight: 700 },
    { text: statementMd },
    ...subparts.map((p) => ({ text: `${p.label} ${p.statementMd} (${pts(p.points)})`, indent: 14 }))
  ], width);
}

// Warm Tactile Daylight palettes for Prof Hoo visual annotations & Check My Work marks.
const ANNOTATION_PALETTES = {
  yellow: {
    pen: "#B45309",
    fill: "rgba(255, 224, 102, 0.44)",
    softFill: "rgba(255, 224, 102, 0.24)",
    glow: "rgba(245, 185, 36, 0.22)",
    border: "rgba(196, 117, 14, 0.34)",
    tagBg: "#FFFBEB",
    tagInk: "#78350F"
  },
  red: {
    pen: "#D91515",
    fill: "rgba(217, 21, 21, 0.14)",
    softFill: "rgba(217, 21, 21, 0.08)",
    glow: "rgba(217, 21, 21, 0.20)",
    border: "rgba(217, 21, 21, 0.32)",
    tagBg: "#FEF2F2",
    tagInk: "#991B1B"
  },
  blue: {
    pen: "#2B4CB8",
    fill: "rgba(43, 76, 184, 0.14)",
    softFill: "rgba(43, 76, 184, 0.08)",
    glow: "rgba(43, 76, 184, 0.20)",
    border: "rgba(43, 76, 184, 0.30)",
    tagBg: "#EFF6FF",
    tagInk: "#1E3A8A"
  },
  green: {
    pen: "#158053",
    fill: "rgba(21, 128, 83, 0.16)",
    softFill: "rgba(21, 128, 83, 0.10)",
    glow: "rgba(21, 128, 83, 0.22)",
    border: "rgba(21, 128, 83, 0.30)",
    tagBg: "#ECFDF5",
    tagInk: "#065F46"
  },
  orange: {
    pen: "#C4750E",
    fill: "rgba(196, 117, 14, 0.14)",
    softFill: "rgba(196, 117, 14, 0.09)",
    glow: "rgba(196, 117, 14, 0.20)",
    border: "rgba(196, 117, 14, 0.30)",
    tagBg: "#FFFBEB",
    tagInk: "#92400E"
  }
};

function resolveAnnotationPalette(color, fallbackKey = "yellow") {
  const def = ANNOTATION_PALETTES[fallbackKey] || ANNOTATION_PALETTES.yellow;
  if (!color || typeof color !== "string") return def;
  const key = color.trim().toLowerCase();
  if (ANNOTATION_PALETTES[key]) return ANNOTATION_PALETTES[key];
  if (key === "amber" || key === "gold" || key === "ochre") return ANNOTATION_PALETTES.yellow;
  if (key === "crimson" || key === "vermilion") return ANNOTATION_PALETTES.red;
  if (key === "cobalt" || key === "indigo") return ANNOTATION_PALETTES.blue;
  if (key === "emerald" || key === "teal") return ANNOTATION_PALETTES.green;

  // Match known hex colors (including R.COLORS used by reviewMode.js)
  if (key === COLORS.red.toLowerCase() || key === "#c82323" || key === "#e60000") {
    return { ...ANNOTATION_PALETTES.red, pen: color };
  }
  if (key === COLORS.green.toLowerCase() || key === "#168a57") {
    return { ...ANNOTATION_PALETTES.green, pen: color };
  }
  if (key === COLORS.tutor.toLowerCase() || key === "#2546a6") {
    return { ...ANNOTATION_PALETTES.blue, pen: color };
  }
  if (key === COLORS.orange.toLowerCase() || key === "#d97706") {
    return { ...ANNOTATION_PALETTES.orange, pen: color };
  }
  if (key === "#b45309" || key === "#ffe066") {
    return ANNOTATION_PALETTES.yellow;
  }

  const hex = key.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    const rr = (n >> 16) & 255;
    const gg = (n >> 8) & 255;
    const bb = n & 255;
    return {
      pen: color,
      fill: `rgba(${rr}, ${gg}, ${bb}, 0.16)`,
      softFill: `rgba(${rr}, ${gg}, ${bb}, 0.09)`,
      glow: `rgba(${rr}, ${gg}, ${bb}, 0.20)`,
      border: `rgba(${rr}, ${gg}, ${bb}, 0.32)`,
      tagBg: "#FBF9F4",
      tagInk: color
    };
  }
  return def;
}

function buildCurvedArrowOps(r, fromPt, toPt, color, width = 1.9) {
  const [x1, y1] = fromPt;
  const [x2, y2] = toPt;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy) || 1;
  // Gentle organic arch perpendicular to chord
  const nx = -dy / dist;
  const ny = dx / dist;
  const arch = Math.min(12, Math.max(4, dist * 0.16)) * (r() > 0.5 ? 1 : -1);
  const mid = [(x1 + x2) / 2 + nx * arch, (y1 + y2) / 2 + ny * arch];
  const shaft = catmullRom([fromPt, mid, toPt], 6);

  // Tangent at tip for crisp hand-drawn arrowhead
  const prev = shaft[Math.max(0, shaft.length - 2)] || fromPt;
  const ang = Math.atan2(y2 - prev[1], x2 - prev[0]);
  const headLen = 7.5;
  const wing = (side) => [
    toPt,
    [x2 + Math.cos(ang + Math.PI + side * 0.52) * headLen, y2 + Math.sin(ang + Math.PI + side * 0.52) * headLen]
  ];
  return [
    { t: "path", pts: shaft, width, color, frame: true },
    { t: "path", pts: wing(-1), width, color, frame: true, quick: true },
    { t: "path", pts: wing(1), width, color, frame: true, quick: true }
  ];
}

function buildCalloutPillOps(ctx, r, text, pal, anchorBox, { placement = "auto", maxWidth = 220, withArrow = true } = {}) {
  const clean = latexToPlain(String(text || "").trim());
  if (!clean) return [];
  const padX = 10;
  const padY = 6;
  const tb = textOps(ctx, clean, {
    x: 0,
    y: 0,
    size: 12.5,
    lineHeight: 17,
    color: pal.tagInk,
    weight: 600,
    maxWidth: Math.max(80, maxWidth - padX * 2),
    font: "ui",
    math: true
  });
  const pillW = Math.min(maxWidth, Math.max(44, Math.ceil(tb.w + padX * 2)));
  const pillH = Math.max(26, Math.ceil(tb.h + padY * 2));

  const placeAbove = placement === "above" || (placement === "auto" && anchorBox.w > 260);
  const placeBelow = placement === "below";
  let px;
  let py;
  let arrowOps = [];

  if (placeAbove) {
    px = anchorBox.x + Math.max(-24, (anchorBox.w - pillW) * 0.5);
    py = anchorBox.y - pillH - (withArrow ? 18 : 8);
    if (withArrow) {
      const from = [px + Math.min(pillW - 14, Math.max(14, pillW * 0.45)), py + pillH + 1];
      const targetX = Math.max(anchorBox.x + 10, Math.min(anchorBox.x + anchorBox.w - 10, from[0] + 4));
      const to = [targetX, anchorBox.y - 3];
      arrowOps = buildCurvedArrowOps(r, from, to, pal.pen, 1.85);
    }
  } else if (placeBelow) {
    px = anchorBox.x + Math.max(-24, (anchorBox.w - pillW) * 0.5);
    py = anchorBox.y + anchorBox.h + (withArrow ? 18 : 8);
    if (withArrow) {
      const from = [px + Math.min(pillW - 14, Math.max(14, pillW * 0.45)), py - 1];
      const targetX = Math.max(anchorBox.x + 10, Math.min(anchorBox.x + anchorBox.w - 10, from[0] + 4));
      const to = [targetX, anchorBox.y + anchorBox.h + 3];
      arrowOps = buildCurvedArrowOps(r, from, to, pal.pen, 1.85);
    }
  } else {
    px = anchorBox.x + anchorBox.w + (withArrow ? 26 : 10);
    py = anchorBox.y + (anchorBox.h - pillH) / 2;
    if (withArrow) {
      const from = [px - 2, py + pillH / 2];
      const to = [anchorBox.x + anchorBox.w + 4, anchorBox.y + anchorBox.h / 2];
      arrowOps = buildCurvedArrowOps(r, from, to, pal.pen, 1.85);
    }
  }

  const cardOp = {
    t: "card",
    x: px,
    y: py,
    w: pillW,
    h: pillH,
    r: 9,
    color: pal.tagBg,
    stroke: pal.border,
    shadow: true,
    fadeIn: true
  };
  const labelOps = tb.ops.map((op) => ({
    ...op,
    x: op.x + px + padX,
    y: op.y + py + padY,
    fadeIn: true
  }));

  return [...arrowOps, cardOp, ...labelOps];
}

function finalizeAnnotationOps(ctx, ops, fallbackBox) {
  const b = opsBounds(ctx, ops);
  if (!b || (b.w === 0 && b.h === 0)) {
    return { x: fallbackBox.x, y: fallbackBox.y, w: fallbackBox.w, h: fallbackBox.h, ops };
  }
  const pad = 4;
  const ox = Math.floor(b.x - pad);
  const oy = Math.floor(b.y - pad);
  const ow = Math.ceil(b.w + pad * 2);
  const oh = Math.ceil(b.h + pad * 2);
  shiftOps(ops, -ox, -oy);
  return { x: ox, y: oy, w: ow, h: oh, ops };
}

// Marks drawn by Prof Hoo (Live Tutor, Mock Exam Grading, and Check My Work), hand-wobbled like diagrams.
// Returns { x, y, w, h, ops } with ops relative to (x, y).
// type: "highlight" | "circle" | "underline" | "tick" | "callout" | "margin_note"
export function buildAnnotation(ctx, { type, box, text = "", color, seed = 1, style = "auto" }) {
  const r = rng(seed);
  const pen = (pts, c, width = 2.6, extra = {}) => ({ t: "path", pts, width, color: c, frame: true, ...extra });
  const bx = Number(box?.x) || 0;
  const by = Number(box?.y) || 0;
  const bw = Math.max(14, Number(box?.w) || 60);
  const bh = Math.max(14, Number(box?.h) || 24);
  const normBox = { x: bx, y: by, w: bw, h: bh };
  const labelText = String(text || "").trim();

  if (type === "highlight") {
    const pal = resolveAnnotationPalette(color, "yellow");
    const padX = 6;
    const padY = 4;
    const anchor = { x: bx - padX, y: by - padY, w: bw + padX * 2, h: bh + padY * 2 };
    const ops = [
      {
        t: "highlight",
        layer: "under",
        sweep: true,
        x: anchor.x,
        y: anchor.y,
        w: anchor.w,
        h: anchor.h,
        r: 6,
        color: pal.fill,
        glow: pal.glow,
        border: null,
        barColor: null
      }
    ];
    if (labelText) {
      ops.push(...buildCalloutPillOps(ctx, r, labelText, pal, anchor, {
        placement: "above"
      }));
    }
    return finalizeAnnotationOps(ctx, ops, anchor);
  }

  if (type === "circle") {
    const pal = resolveAnnotationPalette(color, style === "review" ? "orange" : "red");
    const padX = 10;
    const padY = 7;
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const rx = bw * 0.56 + padX;
    const ry = bh * 0.58 + padY;

    // Soft translucent interior fill (renders behind student pen ink)
    const fillPts = [];
    const fn = 28;
    for (let i = 0; i < fn; i++) {
      const a = (i / fn) * Math.PI * 2;
      fillPts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }

    // Genuine hand-wobbled elliptical loop (~36 Catmull-Rom points sweeping 2.18 * PI)
    const ctrl = [];
    const ctrlN = 12;
    const start = -0.35 + (r() - 0.5) * 0.45;
    const sweep = Math.PI * 2.18;
    for (let i = 0; i <= ctrlN; i++) {
      const u = i / ctrlN;
      const a = start + u * sweep;
      const wobble = 1 + (r() - 0.5) * 0.065 + u * 0.032;
      ctrl.push([cx + Math.cos(a) * rx * wobble, cy + Math.sin(a) * ry * wobble]);
    }
    const loopPts = catmullRom(ctrl, 3);
    const ops = [
      { t: "fill", layer: "under", pts: fillPts, color: pal.softFill },
      pen(loopPts, pal.pen, 2.75)
    ];

    if (labelText) {
      const ovalBox = { x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2 };
      ops.push(...buildCalloutPillOps(ctx, r, labelText, pal, ovalBox, {
        placement: bw > 240 ? "above" : "right"
      }));
    }
    return finalizeAnnotationOps(ctx, ops, { x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2 });
  }

  if (type === "underline") {
    const pal = resolveAnnotationPalette(color, "red");
    const padX = 6;
    const padY = 4;
    const anchor = { x: bx - padX, y: by - padY, w: Math.max(32, bw + padX * 2), h: bh + padY * 2 };
    const ulY = anchor.y + anchor.h + 2;
    const mainLine = wobbleLine(r, anchor.x + 2, ulY, anchor.x + anchor.w - 2, ulY, 2.5, 3);
    const echoW = Math.max(18, anchor.w * 0.72);
    const echoStart = anchor.x + (anchor.w - echoW) * 0.45;
    const echoLine = wobbleLine(r, echoStart, ulY + 4.5, echoStart + echoW, ulY + 4.2, 1.8, 1);

    const ops = [
      {
        t: "highlight",
        layer: "under",
        sweep: true,
        x: anchor.x,
        y: anchor.y,
        w: anchor.w,
        h: anchor.h,
        r: 6,
        color: pal.softFill,
        glow: null,
        border: null,
        barColor: null
      },
      pen(mainLine, pal.pen, 2.8),
      pen(echoLine, pal.pen, 1.7, { quick: true })
    ];
    if (labelText) {
      ops.push(...buildCalloutPillOps(ctx, r, labelText, pal, { ...anchor, h: anchor.h + 8 }, {
        placement: bw > 240 ? "above" : "right"
      }));
    }
    return finalizeAnnotationOps(ctx, ops, anchor);
  }

  if (type === "tick") {
    const pal = resolveAnnotationPalette(color, "green");
    const padX = 8;
    const padY = 4;
    const hlBox = { x: bx - padX, y: by - padY, w: bw + padX * 2, h: bh + padY * 2 };
    const midY = hlBox.y + hlBox.h / 2;
    const tickX = hlBox.x + hlBox.w + 8;
    const tickY = midY - 8;
    const pts = [[0, 9], [5.5, 15.5], [17, 1]].map(([px, py]) => [
      tickX + px + (r() - 0.5) * 1.2,
      tickY + py + (r() - 0.5) * 1.2
    ]);
    const ops = [
      {
        t: "highlight",
        layer: "under",
        sweep: true,
        x: hlBox.x,
        y: hlBox.y,
        w: hlBox.w,
        h: hlBox.h,
        r: 8,
        color: pal.fill,
        glow: pal.glow,
        border: pal.border,
        barColor: pal.pen
      },
      pen(catmullRom(pts, 4), pal.pen, 3.1)
    ];
    if (labelText) {
      const tickAnchor = { x: hlBox.x, y: hlBox.y, w: hlBox.w + 26, h: hlBox.h };
      ops.push(...buildCalloutPillOps(ctx, r, labelText, pal, tickAnchor, {
        placement: "right",
        withArrow: false
      }));
    }
    return finalizeAnnotationOps(ctx, ops, hlBox);
  }

  if (type === "callout") {
    const pal = resolveAnnotationPalette(color, "blue");
    const padX = 6;
    const padY = 4;
    const anchor = { x: bx - padX, y: by - padY, w: bw + padX * 2, h: bh + padY * 2 };
    const ops = [
      {
        t: "highlight",
        layer: "under",
        sweep: true,
        x: anchor.x,
        y: anchor.y,
        w: anchor.w,
        h: anchor.h,
        r: 7,
        color: pal.softFill,
        glow: null,
        border: pal.border,
        barColor: null
      }
    ];
    if (labelText) {
      ops.push(...buildCalloutPillOps(ctx, r, labelText, pal, anchor, {
        placement: bw > 340 ? "above" : "right",
        maxWidth: 220,
        withArrow: true
      }));
    }
    return finalizeAnnotationOps(ctx, ops, anchor);
  }

  // margin_note (backward compatible with reviewMode.js margin placement): handwritten text with arrow pointing left
  const pal = resolveAnnotationPalette(color, "red");
  const c = pal.pen;
  const size = 17;
  const body = textOps(ctx, labelText, { x: 32, y: 0, size, lineHeight: 22, color: c, maxWidth: 220, write: true });
  const h = Math.max(22, body.h);
  const arrow = [wobbleLine(r, 26, 11, 3, 11, 1.2), [[3, 11], [9, 6]], [[3, 11], [9, 16]]];
  return { x: bx, y: by, w: 32 + body.w, h, ops: [...arrow.map((pts) => pen(pts, c, 1.8)), ...body.ops] };
}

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

// Milliseconds of playback reached by `now` (Infinity when the item is not being played back).
function playback(item, now) {
  const rv = item.write;
  if (!rv) return Infinity;
  if (rv.stoppedAt !== undefined) return rv.stoppedAt;
  const e = (now - rv.start) * rv.speed;
  return e >= rv.total ? Infinity : e;
}

// True while the item is still being written or drawn (and was not stopped).
export function isRevealing(item, now) {
  return Boolean(item.write) && item.write.stoppedAt === undefined && playback(item, now) !== Infinity;
}

// Stops the playback where it is: what is written stays, the rest is never drawn.
export function stopWriting(item, now) {
  if (isRevealing(item, now)) item.write.stoppedAt = playback(item, now);
}

// Milliseconds until the item's playback ends (0 when done or stopped).
export function writingLeft(item, now) {
  if (!isRevealing(item, now)) return 0;
  const rv = item.write;
  return (rv.total - (now - rv.start) * rv.speed) / rv.speed;
}

// Draws a text op written up to `e` ms: the pen has swept across part of the current letter.
function drawText(ctx, op, e) {
  if (op.t0 === undefined || e >= op.t1) {
    drawSegs(ctx, op);
    return;
  }
  const local = e - op.t0;
  if (local <= 0) return;
  if (op.fadeIn) {
    const f = Math.min(1, local / Math.max(1, op.t1 - op.t0));
    ctx.save();
    ctx.globalAlpha = f;
    drawSegs(ctx, op);
    ctx.restore();
    return;
  }
  let i = 0;
  while (i < op.ct.length - 2 && op.ct[i + 1] <= local) i++;
  const span = op.ct[i + 1] - op.ct[i] || 1;
  const f = Math.min(1, (local - op.ct[i]) / span);
  const reach = op.cx[i] + (op.cx[i + 1] - op.cx[i]) * f;
  ctx.save();
  ctx.beginPath();
  // Letters of a handwriting font lean and overhang a little; leave room to the left and above.
  ctx.rect(op.x - op.size, op.y - op.size * 1.5, reach + op.size, op.size * 3.5);
  ctx.clip();
  drawSegs(ctx, op);
  ctx.restore();
}

export function drawTutorItem(ctx, item, now = performance.now(), layer = "all") {
  const e = playback(item, now);

  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const op of item.ops) {
    if (layer !== "all") {
      const isUnder = op.t === "highlight" || op.layer === "under";
      if (layer === "under" && !isUnder) continue;
      if (layer === "over" && isUnder) continue;
    }
    const timed = op.t0 !== undefined && e < op.t1;
    if (timed && e <= op.t0) continue;
    const f = timed ? (e - op.t0) / Math.max(1, op.t1 - op.t0) : 1;
    ctx.globalAlpha = 1;
    if (op.t === "card") {
      ctx.save();
      if (op.fadeIn && timed) ctx.globalAlpha = f;
      if (op.shadow) {
        ctx.shadowColor = "rgba(15, 15, 30, 0.08)";
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 4;
      }
      ctx.fillStyle = op.color;
      roundRect(ctx, op.x, op.y, op.w, op.h, op.r);
      ctx.fill();
      ctx.shadowColor = "transparent";
      if (op.stroke) {
        ctx.strokeStyle = op.stroke;
        ctx.lineWidth = 1;
        roundRect(ctx, op.x + 0.5, op.y + 0.5, op.w - 1, op.h - 1, op.r);
        ctx.stroke();
      }
      if (op.accent) {
        ctx.save();
        roundRect(ctx, op.x, op.y, op.w, op.h, op.r);
        ctx.clip();
        ctx.fillStyle = op.accent;
        ctx.fillRect(op.x, op.y, 4, op.h);
        ctx.restore();
      }
      ctx.restore();
    } else if (op.t === "highlight") {
      ctx.save();
      if (op.sweep && timed) {
        ctx.globalAlpha = Math.min(1, 0.35 + f * 0.65);
        ctx.beginPath();
        ctx.rect(op.x - 4, op.y - 6, (op.w + 8) * f, op.h + 12);
        ctx.clip();
      } else {
        ctx.globalAlpha = f;
      }
      if (op.glow) {
        ctx.shadowColor = op.glow;
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 0;
      }
      ctx.fillStyle = op.color;
      roundRect(ctx, op.x, op.y, op.w, op.h, op.r ?? 8);
      ctx.fill();
      if (op.border) {
        ctx.shadowColor = "transparent";
        ctx.strokeStyle = op.border;
        ctx.lineWidth = 1.25;
        roundRect(ctx, op.x + 0.5, op.y + 0.5, op.w - 1, op.h - 1, op.r ?? 8);
        ctx.stroke();
      }
      if (op.barColor) {
        ctx.shadowColor = "transparent";
        ctx.fillStyle = op.barColor;
        roundRect(ctx, op.x, op.y + 2, 3.5, Math.max(4, op.h - 4), 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (op.t === "fill") {
      ctx.globalAlpha = f;
      ctx.fillStyle = op.color;
      pathFromPoints(ctx, op.pts, true);
      ctx.fill();
    } else if (op.t === "path") {
      const pts = timed ? partialPoints(op, f * op.len[op.len.length - 1]) : op.pts;
      if (pts.length < 2) continue;
      ctx.strokeStyle = op.color || COLORS.tutor;
      ctx.lineWidth = op.width || 2;
      ctx.setLineDash(op.dashed ? [9, 7] : []);
      pathFromPoints(ctx, pts, false);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (op.t === "dot") {
      ctx.fillStyle = op.color || COLORS.tutor;
      ctx.beginPath();
      ctx.arc(op.x, op.y, op.r * Math.min(1, 0.3 + f), 0, Math.PI * 2);
      ctx.fill();
    } else if (op.t === "text") {
      drawText(ctx, op, e);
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

// Extracts clean plain text (preserving headings & bullet points) from a rich-text note's HTML.
export function extractNotePlainText(html) {
  const src = String(html || "");
  if (!src.trim()) return "";
  if (typeof document !== "undefined") {
    const el = document.createElement("div");
    el.innerHTML = src;
    const lines = [];
    const walk = (node) => {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      const tag = node.tagName;
      if (tag === "BR") return "\n";
      if (tag === "LI") {
        const inner = [...node.childNodes].map(walk).join("").trim();
        return inner ? `• ${inner}\n` : "";
      }
      const inner = [...node.childNodes].map(walk).join("");
      if (/^(DIV|P|H1|H2|H3|H4|UL|OL|BLOCKQUOTE)$/.test(tag)) {
        return `${inner}\n`;
      }
      return inner;
    };
    const raw = [...el.childNodes].map(walk).join("");
    for (const ln of raw.split(/\r?\n/)) lines.push(ln.replace(/\u00a0/g, " ").trimEnd());
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  return src
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/(div|p|h[1-6]|li|ul|ol)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Estimates world bounds of a rich-text canvas note for crops and fitContent.
export function noteBounds(ctx, note) {
  const w = Math.max(160, Number(note?.w) || 300);
  if (Number.isFinite(note?._h) && note._h > 24) {
    return { x: Number(note.x) || 0, y: Number(note.y) || 0, w, h: note._h };
  }
  const text = extractNotePlainText(note?.html);
  const lines = ctx ? wrapText(ctx, text || " ", `400 15px ${FONTS.ui}`, Math.max(80, w - 28)).lines : (text || " ").split("\n");
  const h = Math.max(48, lines.length * 22 + 28);
  return { x: Number(note?.x) || 0, y: Number(note?.y) || 0, w, h };
}

// Renders a draggable rich-text canvas note onto an offscreen canvas (used for exam grading & lasso crops).
export function drawRichNoteToCanvas(ctx, note, scale = 1, ox = 0, oy = 0) {
  const text = extractNotePlainText(note?.html);
  if (!text) return;
  const w = Math.max(160, Number(note.w) || 300);
  const padX = 14;
  const padY = 12;
  const fontSize = 15;
  const lineH = 22;
  const wrapped = wrapText(ctx, text, `400 ${fontSize}px ${FONTS.ui}`, Math.max(80, w - padX * 2));
  const h = Math.max(Number(note._h) || 0, wrapped.lines.length * lineH + padY * 2);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(note.x - ox, note.y - oy);

  const bgFill = NOTE_TINTS[note.bg] ?? (typeof note.bg === "string" && note.bg ? note.bg : NOTE_TINTS.cream);
  if (bgFill && bgFill !== "transparent") {
    ctx.fillStyle = bgFill;
    roundRect(ctx, 0, 0, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = "rgba(38, 38, 38, 0.14)";
    ctx.lineWidth = 1;
    roundRect(ctx, 0.5, 0.5, w - 1, h - 1, 10);
    ctx.stroke();
  }

  ctx.fillStyle = COLORS.ink;
  ctx.font = `400 ${fontSize}px ${FONTS.ui}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  wrapped.lines.forEach((ln, i) => {
    ctx.fillText(ln, padX, padY + i * lineH);
  });
  ctx.restore();
}

// New ink only: highlighters behind dark ink on white, tight crop, longest side at most maxSide.
// Accepts either a numeric maxSide (legacy) or an options object `{ maxSide, pad }`.
export function renderInkCrop(strokes, opts = 768) {
  if (!Array.isArray(strokes) || !strokes.length) return null;
  const maxSide = typeof opts === "number" ? opts : (opts?.maxSide ?? 768);
  const pad = typeof opts === "object" && opts && Number.isFinite(opts.pad) ? opts.pad : 16;
  const b = unionRects(strokes.map(strokeBounds));
  if (!b) return null;
  const normB = { x: b.x, y: b.y, w: Math.max(4, b.w), h: Math.max(4, b.h) };
  const cropRect = { x: normB.x - pad, y: normB.y - pad, w: normB.w + 2 * pad, h: normB.h + 2 * pad };
  const scale = Math.min(maxSide / Math.max(cropRect.w, cropRect.h, 1), 2);
  const c = makeCanvas(cropRect.w * scale, cropRect.h * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  for (const s of strokes) {
    if (s.tool !== "highlighter") continue;
    drawStroke(ctx, s, s.color || HIGHLIGHTER_COLORS[0], scale, cropRect.x, cropRect.y);
  }
  for (const s of strokes) {
    if (s.tool === "highlighter") continue;
    drawStroke(ctx, { ...s, width: Math.max(s.width || 2.6, 1.6 / scale) }, s.color || "#111111", scale, cropRect.x, cropRect.y);
  }
  return { dataUrl: c.toDataURL("image/png"), bounds: normB, box: normB, pad, cropW: c.width, cropH: c.height };
}

// Renders a vertical exam answer band (pen strokes, highlighter strokes behind pen, rich-text notes, and optional images)
// into a crisp white-background PNG data URL + exact crop geometry metadata so visual grading marks map back to canvas space.
export function renderBandToDataUrl(strokes = [], notes = [], { images = [], maxSide = 1400, pad = 18 } = {}) {
  const probe = makeCanvas(1, 1).getContext("2d");
  const validNotes = (notes || []).filter((n) => extractNotePlainText(n?.html).length > 0);
  const validImages = (images || []).filter((im) => im?.img?.complete && im.img.naturalWidth);
  const rects = [
    ...strokes.map(strokeBounds),
    ...validNotes.map((n) => noteBounds(probe, n)),
    ...validImages.map((im) => ({ x: im.x, y: im.y, w: im.w, h: im.h }))
  ];
  if (!rects.length) return null;

  const b = unionRects(rects);
  const normB = { x: b.x, y: b.y, w: Math.max(4, b.w), h: Math.max(4, b.h) };
  const cropRect = { x: normB.x - pad, y: normB.y - pad, w: normB.w + 2 * pad, h: normB.h + 2 * pad };
  const scale = Math.min(maxSide / Math.max(cropRect.w, cropRect.h, 1), 2);
  const c = makeCanvas(cropRect.w * scale, cropRect.h * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = "high";

  for (const im of validImages) {
    ctx.drawImage(im.img, (im.x - cropRect.x) * scale, (im.y - cropRect.y) * scale, im.w * scale, im.h * scale);
  }
  for (const s of strokes) {
    if (s.tool !== "highlighter") continue;
    drawStroke(ctx, s, s.color || HIGHLIGHTER_COLORS[0], scale, cropRect.x, cropRect.y);
  }
  for (const n of validNotes) {
    drawRichNoteToCanvas(ctx, n, scale, cropRect.x, cropRect.y);
  }
  for (const s of strokes) {
    if (s.tool === "highlighter") continue;
    drawStroke(ctx, { ...s, width: Math.max(s.width || 2.6, 1.6 / scale) }, s.color || "#111111", scale, cropRect.x, cropRect.y);
  }
  return { dataUrl: c.toDataURL("image/png"), bounds: normB, box: normB, pad, cropW: c.width, cropH: c.height };
}

export function renderBandWithMeta(strokes = [], notes = [], opts = {}) {
  return renderBandToDataUrl(strokes, notes, opts);
}

// Selected region: images, highlighters, tutor items, rich-text notes, and user ink inside the loop, on white.
export function renderRegionCrop(polygon, images, strokes, maxSide = 1024, items = [], notes = []) {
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
    if (!im.img.complete || !im.img.naturalWidth) continue;
    ctx.drawImage(im.img, (im.x - box.x) * scale, (im.y - box.y) * scale, im.w * scale, im.h * scale);
  }
  for (const s of strokes) {
    if (s.tool !== "highlighter") continue;
    if (rectsOverlap(strokeBounds(s), box)) drawStroke(ctx, s, s.color || HIGHLIGHTER_COLORS[0], scale, box.x, box.y);
  }
  // Tutor output (replies, notes, diagrams, annotations) drawn exactly as on the page.
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  for (const it of items || []) {
    if (!it?.ops || !rectsOverlap(it, box)) continue;
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-box.x, -box.y);
    try { drawTutorItem(ctx, it, now); } catch { /* a malformed item must not break the crop */ }
    ctx.restore();
  }
  for (const n of notes || []) {
    if (rectsOverlap(noteBounds(ctx, n), box)) drawRichNoteToCanvas(ctx, n, scale, box.x, box.y);
  }
  for (const s of strokes) {
    if (s.tool === "highlighter") continue;
    if (rectsOverlap(strokeBounds(s), box)) drawStroke(ctx, s, s.color || "#111111", scale, box.x, box.y);
  }
  ctx.restore();
  return c.toDataURL("image/jpeg", 0.9);
}

// Mode A Photo-Snap / pasted photo encoder: resizes to <= maxSide on white background as JPEG.
export async function renderPhotoDataUrl(blob, maxSide = 1024) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const nw = img.naturalWidth || img.width || 1;
  const nh = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxSide / Math.max(nw, nh));
  const c = makeCanvas(nw * scale, nh * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { dataUrl: c.toDataURL("image/jpeg", 0.88), width: c.width, height: c.height };
}
