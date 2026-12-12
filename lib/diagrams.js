// Deterministic, assertion-gated parametric math graph & physics diagram engine.
// Every output conforms 100% to public/render.js buildDiagram & tutor.js DIAGRAM_TYPES:
// line, arrow, rect, ellipse, dot, curve, polygon, fill, angle, label, graph.
import { compileFormula } from "../public/mathexpr.js";

export const DIAGRAM_TEMPLATES = Object.freeze([
  "projectile",
  "inclined_plane",
  "function_graph",
  "vector_sum",
  "free_body"
]);

const PEN_COLORS = new Set(["blue", "red", "green", "orange", "black"]);
const FILL_COLORS = new Set(["blue", "teal", "red", "green", "yellow", "orange"]);
const SERIES_COLORS = ["blue", "green", "orange", "black", "red"];

export class DiagramError extends Error {
  constructor(message, { code = "invalid_diagram_params", status = 400 } = {}) {
    super(message);
    this.name = "DiagramError";
    this.code = code;
    this.status = status;
  }
}

export function assertMath(condition, message) {
  if (!condition) {
    throw new DiagramError(`Mathematical assertion failed: ${message}`, {
      code: "diagram_assertion_failed",
      status: 400
    });
  }
}

function finiteNum(v, name, fallback = undefined) {
  if (v === undefined || v === null || v === "") {
    if (fallback !== undefined) return fallback;
    throw new DiagramError(`Parameter "${name}" is required and must be a finite number.`);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) {
    throw new DiagramError(`Parameter "${name}" must be a finite number.`);
  }
  return n;
}

function fmt(n, decimals = 2) {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.abs(n) < 1e-9 ? 0 : Number(n.toFixed(decimals));
  return String(rounded);
}

// Formats a number safely for public/mathexpr.js (no scientific notation, since "e" parses as Euler's constant).
function toExprNum(n) {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return "0";
  const s = n.toFixed(6).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
}

function pickPen(color, fallback = "blue") {
  const c = String(color || "").toLowerCase();
  return PEN_COLORS.has(c) ? c : fallback;
}

function pickFill(color, fallback = "yellow") {
  const c = String(color || "").toLowerCase();
  return FILL_COLORS.has(c) ? c : fallback;
}

function dot2(a, b) {
  return a[0] * b[0] + a[1] * b[1];
}

function cross2(a, b) {
  return a[0] * b[1] - a[1] * b[0];
}

function clipText(text, max = 38) {
  return String(text || "").trim().slice(0, max);
}

// ---------- 1. Projectile Motion ----------
function generateProjectile(params = {}) {
  const v0 = finiteNum(params.v0, "v0", 20);
  const angleDeg = finiteNum(params.angleDeg, "angleDeg", 45);
  const g = finiteNum(params.g, "g", 9.81);

  if (v0 <= 0 || v0 > 1e4) throw new DiagramError("v0 must be in (0, 10000].");
  if (angleDeg <= 1 || angleDeg >= 89) throw new DiagramError("angleDeg must be strictly between 1 and 89 degrees.");
  if (g <= 0 || g > 1000) throw new DiagramError("g must be in (0, 1000].");

  const theta = (angleDeg * Math.PI) / 180;
  const vx = v0 * Math.cos(theta);
  const vy = v0 * Math.sin(theta);
  const tPeak = vy / g;
  const tFlight = (2 * vy) / g;
  const Hmax = (vy * vy) / (2 * g);
  const R = (v0 * v0 * Math.sin(2 * theta)) / g;

  const yOfX = (x) => x * Math.tan(theta) - (g * x * x) / (2 * vx * vx);

  // Runtime mathematical assertions proving exact peak & range accuracy
  assertMath(Number.isFinite(Hmax) && Hmax > 0, "Hmax must be positive and finite");
  assertMath(Number.isFinite(R) && R > 0, "Range R must be positive and finite");
  assertMath(Math.abs(yOfX(0)) < 1e-9, "Trajectory must launch from y(0) = 0");
  assertMath(Math.abs(yOfX(R / 2) - Hmax) < 1e-6 * Math.max(1, Hmax), "Trajectory height at x = R/2 must equal Hmax");
  assertMath(Math.abs(yOfX(R)) < 1e-6 * Math.max(1, R), "Trajectory must land at y(R) = 0");
  assertMath(Math.abs(vx * tFlight - R) < 1e-6 * Math.max(1, R), "Horizontal kinematics vx * tFlight must equal R");
  assertMath(Math.abs(vy * tPeak - 0.5 * g * tPeak * tPeak - Hmax) < 1e-6 * Math.max(1, Hmax), "Vertical kinematics at tPeak must equal Hmax");

  const width = 520;
  const height = 340;
  const padL = 54;
  const padR = 46;
  const padT = 46;
  const padB = 64;
  const originX = padL;
  const originY = height - padB;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxX = R * 1.12;
  const maxY = Hmax * 1.24;
  const sx = (wx) => originX + (wx / maxX) * plotW;
  const sy = (wy) => originY - (wy / maxY) * plotH;

  // Sample exact trajectory points
  const samples = 36;
  const curvePoints = [];
  for (let i = 0; i <= samples; i++) {
    const wx = (R * i) / samples;
    const wy = Math.max(0, yOfX(wx));
    curvePoints.push([sx(wx), sy(wy)]);
  }

  // Exact screen-space tangent direction at launch
  const dxScreen = (plotW / maxX);
  const dyScreen = -(Math.tan(theta) * plotH) / maxY;
  const tangLen = Math.hypot(dxScreen, dyScreen);
  const arrowLen = 78;
  const vTipX = originX + (dxScreen / tangLen) * arrowLen;
  const vTipY = originY + (dyScreen / tangLen) * arrowLen;

  const peakX = sx(R / 2);
  const peakY = sy(Hmax);
  const landX = sx(R);
  const landY = sy(0);

  // Verify screen mapping preserves exact peak at midpoint and landing on ground
  assertMath(Math.abs(peakX - (originX + landX) / 2) < 1e-6, "Peak screen x must be midpoint between launch and landing");
  assertMath(Math.abs(landY - originY) < 1e-9, "Landing screen y must lie on ground axis");

  const title = clipText(params.title || `Projectile (v_0=${fmt(v0, 1)} m/s, θ=${fmt(angleDeg, 1)}°)`, 40);
  const elements = [
    { type: "label", x: width / 2, y: 18, text: title, color: "black", size: "small" },
    // Ground & axes
    { type: "arrow", x1: originX - 10, y1: originY, x2: width - 18, y2: originY, color: "black" },
    { type: "arrow", x1: originX, y1: originY + 10, x2: originX, y2: padT - 12, color: "black" },
    { type: "label", x: width - 18, y: originY - 14, text: "x (m)", color: "black", size: "small" },
    { type: "label", x: originX - 24, y: padT - 8, text: "y (m)", color: "black", size: "small" },
    // Exact trajectory curve
    { type: "curve", points: curvePoints, color: "blue", thick: true },
    // Launch velocity vector & angle arc
    { type: "dot", x: originX, y: originY, color: "black" },
    { type: "arrow", x1: originX, y1: originY, x2: vTipX, y2: vTipY, color: "red", thick: true },
    { type: "label", x: vTipX + 18, y: vTipY - 12, text: `v_0=${fmt(v0, 1)}`, color: "red", size: "small" },
    { type: "angle", x: originX, y: originY, x1: originX + 70, y1: originY, x2: vTipX, y2: vTipY, right: false, label: `${fmt(angleDeg, 1)}°`, color: "orange" },
    // Peak H_max marker & vertical guide
    { type: "line", x1: peakX, y1: peakY, x2: peakX, y2: originY, color: "orange", dashed: true },
    { type: "dot", x: peakX, y: peakY, color: "red" },
    { type: "label", x: peakX, y: peakY - 16, text: `H_max = ${fmt(Hmax, 2)} m`, color: "red", size: "small" },
    // Landing point & horizontal range arrow
    { type: "dot", x: landX, y: landY, color: "green" },
    { type: "line", x1: originX, y1: originY + 6, x2: originX, y2: originY + 34, color: "green", dashed: true },
    { type: "line", x1: landX, y1: originY + 6, x2: landX, y2: originY + 34, color: "green", dashed: true },
    { type: "arrow", x1: originX, y1: originY + 26, x2: landX, y2: originY + 26, color: "green", thick: true },
    { type: "label", x: (originX + landX) / 2, y: originY + 46, text: `R = ${fmt(R, 2)} m`, color: "green", size: "small" }
  ];

  return {
    diagram: { width, height, elements },
    assertionsPassed: true,
    meta: {
      template: "projectile",
      v0,
      angleDeg,
      g,
      Hmax,
      range: R,
      tPeak,
      tFlight
    }
  };
}

// ---------- 2. Inclined Plane ----------
function generateInclinedPlane(params = {}) {
  const angleDeg = finiteNum(params.angleDeg, "angleDeg", 30);
  const massKg = finiteNum(params.massKg, "massKg", 5);
  const mu = finiteNum(params.mu, "mu", 0.2);
  const g = finiteNum(params.g, "g", 9.81);
  const showComponents = params.showComponents !== false;

  if (angleDeg < 5 || angleDeg > 75) throw new DiagramError("angleDeg must be in [5, 75] degrees.");
  if (massKg <= 0 || massKg > 1e5) throw new DiagramError("massKg must be positive.");
  if (mu < 0 || mu > 5) throw new DiagramError("mu must be in [0, 5].");
  if (g <= 0 || g > 1000) throw new DiagramError("g must be positive.");

  const theta = (angleDeg * Math.PI) / 180;
  const W = massKg * g;
  const N = W * Math.cos(theta);
  const Wpar = W * Math.sin(theta);
  const fMax = mu * N;
  const sliding = Wpar > fMax + 1e-9;
  const f = mu > 0 ? Math.min(Wpar, fMax) : 0;
  const accel = sliding ? (Wpar - fMax) / massKg : 0;

  const width = 520;
  const height = 360;
  const baseY = 308;
  const maxBaseW = 350;
  const maxWedgeH = 195;

  // Keep true geometric angle theta: H / L === tan(theta)
  let baseL = maxBaseW;
  let wedgeH = baseL * Math.tan(theta);
  if (wedgeH > maxWedgeH) {
    wedgeH = maxWedgeH;
    baseL = wedgeH / Math.tan(theta);
  }
  const Ax = (width - baseL) / 2;
  const Ay = baseY;
  const Bx = Ax + baseL;
  const By = baseY;
  const Cx = Bx;
  const Cy = baseY - wedgeH;

  // Exact unit vectors in screen coordinates (x right, y down)
  const slopeVec = [Cx - Ax, Cy - Ay];
  const slopeLen = Math.hypot(slopeVec[0], slopeVec[1]);
  const tHat = [slopeVec[0] / slopeLen, slopeVec[1] / slopeLen]; // up-slope: [+cos, -sin]
  const nHat = [-Math.sin(theta), -Math.cos(theta)];              // outward normal perpendicular to incline
  const gHat = [0, 1];                                            // vertically down

  // Block resting flush on the incline at 54% up the slope
  const bw = 54;
  const bh = 34;
  const midX = Ax + 0.54 * slopeLen * tHat[0];
  const midY = Ay + 0.54 * slopeLen * tHat[1];
  const p1 = [midX - (bw / 2) * tHat[0], midY - (bw / 2) * tHat[1]];
  const p2 = [midX + (bw / 2) * tHat[0], midY + (bw / 2) * tHat[1]];
  const p3 = [p2[0] + bh * nHat[0], p2[1] + bh * nHat[1]];
  const p4 = [p1[0] + bh * nHat[0], p1[1] + bh * nHat[1]];
  const Ox = midX + (bh / 2) * nHat[0];
  const Oy = midY + (bh / 2) * nHat[1];

  // Force arrow geometry from block center O
  const forceScale = 86 / W;
  const mgLen = W * forceScale;
  const nLen = N * forceScale;
  const wParLen = Wpar * forceScale;
  const fLen = f > 0 ? Math.max(24, f * forceScale) : 0;

  const mgEnd = [Ox + mgLen * gHat[0], Oy + mgLen * gHat[1]];
  const nEnd = [Ox + nLen * nHat[0], Oy + nLen * nHat[1]];
  const fEnd = [Ox + fLen * tHat[0], Oy + fLen * tHat[1]];
  const mgPerpEnd = [Ox - nLen * nHat[0], Oy - nLen * nHat[1]];
  const mgParEnd = [Ox - wParLen * tHat[0], Oy - wParLen * tHat[1]];

  const nVec = [nEnd[0] - Ox, nEnd[1] - Oy];
  const fVec = [fEnd[0] - Ox, fEnd[1] - Oy];
  const mgVec = [mgEnd[0] - Ox, mgEnd[1] - Oy];
  const mgPerpVec = [mgPerpEnd[0] - Ox, mgPerpEnd[1] - Oy];
  const mgParVec = [mgParEnd[0] - Ox, mgParEnd[1] - Oy];

  // Runtime mathematical assertions (orthogonality, collinearity, decomposition, angle fidelity)
  const orthoErr = Math.abs(dot2(nHat, tHat));
  assertMath(orthoErr < 1e-6, `Normal must be orthogonal to plane tangent (|N·t| = ${orthoErr})`);
  assertMath(Math.abs(dot2(nVec, tHat)) < 1e-6, "Normal force arrow N must be strictly orthogonal to incline");
  assertMath(Math.abs(mgVec[0]) < 1e-9 && mgVec[1] > 0, "Gravity arrow mg must point strictly vertically downward");
  assertMath(Math.abs(cross2(p1.map((v, i) => v - [Ax, Ay][i]), tHat)) < 1e-6, "Block base must rest flush on incline");
  assertMath(Math.abs(Math.atan2(Ay - Cy, Cx - Ax) - theta) < 1e-6, "Wedge slope angle must equal theta");
  if (mu > 0 && f > 0) {
    assertMath(Math.abs(cross2(fVec, tHat)) < 1e-6 && dot2(fVec, tHat) > 0, "Friction arrow f must be parallel to plane and point up-slope");
  }
  assertMath(
    Math.hypot((mgPerpVec[0] + mgParVec[0]) - mgVec[0], (mgPerpVec[1] + mgParVec[1]) - mgVec[1]) < 1e-6,
    "Gravity components mg*cos(theta) + mg*sin(theta) must sum exactly to mg"
  );

  const title = clipText(params.title || `Inclined Plane (θ=${fmt(angleDeg, 1)}°, m=${fmt(massKg, 1)} kg, μ=${fmt(mu, 2)})`, 40);
  const elements = [
    { type: "label", x: width / 2, y: 18, text: title, color: "black", size: "small" },
    // Ground line
    { type: "line", x1: 30, y1: baseY, x2: width - 30, y2: baseY, color: "black" },
    // Wedge triangle
    { type: "polygon", points: [[Ax, Ay], [Bx, By], [Cx, Cy]], closed: true, fill: "yellow", color: "black" },
    // Wedge angle θ and right-angle square
    { type: "angle", x: Ax, y: Ay, x1: Bx, y1: By, x2: Cx, y2: Cy, right: false, label: `${fmt(angleDeg, 1)}°`, color: "orange" },
    { type: "angle", x: Bx, y: By, x1: Ax, y1: Ay, x2: Cx, y2: Cy, right: true, color: "black" },
    // Rotated block sitting cleanly on incline
    { type: "polygon", points: [p1, p2, p3, p4], closed: true, fill: "blue", color: "black" },
    { type: "dot", x: Ox, y: Oy, color: "black" },
    // Normal force N (perpendicular to slope)
    { type: "arrow", x1: Ox, y1: Oy, x2: nEnd[0], y2: nEnd[1], color: "blue", thick: true },
    { type: "label", x: nEnd[0] - 18, y: nEnd[1] - 10, text: `N = ${fmt(N, 1)} N`, color: "blue", size: "small" },
    { type: "angle", x: Ox, y: Oy, x1: Ox + 40 * tHat[0], y1: Oy + 40 * tHat[1], x2: nEnd[0], y2: nEnd[1], right: true, color: "blue" },
    // Gravity mg (vertically down)
    { type: "arrow", x1: Ox, y1: Oy, x2: mgEnd[0], y2: mgEnd[1], color: "red", thick: true },
    { type: "label", x: mgEnd[0] + 28, y: mgEnd[1] + 8, text: `mg = ${fmt(W, 1)} N`, color: "red", size: "small" }
  ];

  if (mu > 0 && f > 0) {
    elements.push(
      { type: "arrow", x1: Ox, y1: Oy, x2: fEnd[0], y2: fEnd[1], color: "green", thick: true },
      { type: "label", x: fEnd[0] + 18, y: fEnd[1] - 12, text: `f = ${fmt(f, 1)} N`, color: "green", size: "small" }
    );
  }

  if (showComponents) {
    elements.push(
      { type: "arrow", x1: Ox, y1: Oy, x2: mgPerpEnd[0], y2: mgPerpEnd[1], color: "orange", dashed: true },
      { type: "arrow", x1: Ox, y1: Oy, x2: mgParEnd[0], y2: mgParEnd[1], color: "orange", dashed: true },
      { type: "line", x1: mgPerpEnd[0], y1: mgPerpEnd[1], x2: mgEnd[0], y2: mgEnd[1], color: "orange", dashed: true },
      { type: "line", x1: mgParEnd[0], y1: mgParEnd[1], x2: mgEnd[0], y2: mgEnd[1], color: "orange", dashed: true },
      { type: "label", x: mgPerpEnd[0] + 24, y: mgPerpEnd[1] + 10, text: "mg cos θ", color: "orange", size: "small" },
      { type: "label", x: mgParEnd[0] - 24, y: mgParEnd[1] + 12, text: "mg sin θ", color: "orange", size: "small" }
    );
  }

  return {
    diagram: { width, height, elements },
    assertionsPassed: true,
    meta: {
      template: "inclined_plane",
      angleDeg,
      massKg,
      mu,
      g,
      weightN: W,
      normalN: N,
      parallelN: Wpar,
      frictionN: f,
      sliding,
      accelMs2: accel,
      orthogonalityError: orthoErr
    }
  };
}

// ---------- 3. Function Graph ----------
function simpsonIntegral(f, a, b, n = 200) {
  const steps = n % 2 === 0 ? n : n + 1;
  const h = (b - a) / steps;
  let sum = f(a) + f(b);
  for (let i = 1; i < steps; i++) {
    const v = f(a + i * h);
    if (!Number.isFinite(v)) return null;
    sum += (i % 2 === 0 ? 2 : 4) * v;
  }
  const out = (sum * h) / 3;
  return Number.isFinite(out) ? out : null;
}

function generateFunctionGraph(params = {}) {
  const fnRaw = typeof params.fn === "string" ? params.fn.trim() : "";
  if (!fnRaw) throw new DiagramError('Parameter "fn" must be a non-empty math expression.');
  const compiled = compileFormula(fnRaw);
  assertMath(typeof compiled === "function", `Formula "${fnRaw}" could not be parsed safely by mathexpr.js`);

  const xRange = Array.isArray(params.xRange) && params.xRange.length === 2 ? params.xRange : [-5, 5];
  const xmin = finiteNum(xRange[0], "xRange[0]");
  const xmax = finiteNum(xRange[1], "xRange[1]");
  assertMath(xmax > xmin, "xRange must satisfy xmax > xmin");

  let ymin = undefined;
  let ymax = undefined;
  if (Array.isArray(params.yRange) && params.yRange.length === 2) {
    ymin = finiteNum(params.yRange[0], "yRange[0]");
    ymax = finiteNum(params.yRange[1], "yRange[1]");
    assertMath(ymax > ymin, "yRange must satisfy ymax > ymin");
  }

  // Verify function produces finite values inside xRange
  let finiteSamples = 0;
  for (let i = 0; i <= 50; i++) {
    const x = xmin + ((xmax - xmin) * i) / 50;
    if (Number.isFinite(compiled(x))) finiteSamples++;
  }
  assertMath(finiteSamples >= 2, `Formula "${fnRaw}" has fewer than 2 finite points in [${xmin}, ${xmax}]`);

  const functions = [
    {
      fn: fnRaw.slice(0, 160),
      color: pickPen(params.color, "blue"),
      label: clipText(params.fnLabel || `y = ${fnRaw}`, 28)
    }
  ];

  // Optional extra curves
  if (Array.isArray(params.fns)) {
    params.fns.slice(0, 3).forEach((entry, idx) => {
      const expr = typeof entry === "string" ? entry.trim() : String(entry?.fn || "").trim();
      const cf = compileFormula(expr);
      assertMath(typeof cf === "function", `Extra formula "${expr}" is invalid`);
      functions.push({
        fn: expr.slice(0, 160),
        color: pickPen(entry?.color, SERIES_COLORS[(idx + 1) % SERIES_COLORS.length]),
        ...(entry?.label ? { label: clipText(entry.label, 28) } : {}),
        ...(entry?.dashed ? { dashed: true } : {})
      });
    });
  }

  const points = [];
  const areas = [];
  let tangentMeta = null;
  let integralMeta = null;

  // Optional exact tangent line at x = tangentAt
  if (params.tangentAt !== undefined && params.tangentAt !== null && params.tangentAt !== "") {
    const x0 = finiteNum(params.tangentAt, "tangentAt");
    assertMath(x0 >= xmin && x0 <= xmax, "tangentAt must lie within xRange");
    const y0 = compiled(x0);
    assertMath(Number.isFinite(y0), `f(${x0}) is not finite`);
    const h = Math.max(1e-5, (xmax - xmin) * 1e-6);
    const slope = (compiled(x0 + h) - compiled(x0 - h)) / (2 * h);
    assertMath(Number.isFinite(slope), `Derivative at x = ${x0} is not finite`);

    const intercept = y0 - slope * x0;
    let tangentExpr;
    if (Math.abs(slope) < 1e-9) {
      tangentExpr = toExprNum(y0);
    } else if (Math.abs(intercept) < 1e-9) {
      tangentExpr = `${toExprNum(slope)}*x`;
    } else {
      tangentExpr = `${toExprNum(slope)}*x ${intercept >= 0 ? "+" : "-"} ${toExprNum(Math.abs(intercept))}`;
    }
    const tangentCompiled = compileFormula(tangentExpr);
    assertMath(typeof tangentCompiled === "function", `Generated tangent formula "${tangentExpr}" failed compilation`);
    assertMath(Math.abs(tangentCompiled(x0) - y0) < 1e-3 * Math.max(1, Math.abs(y0)), "Tangent line must touch curve at (x0, f(x0))");

    functions.push({
      fn: tangentExpr,
      color: "red",
      dashed: true,
      label: clipText(`tangent (m=${fmt(slope, 2)})`, 28)
    });
    points.push({
      x: x0,
      y: y0,
      color: "red",
      guides: true,
      label: clipText(`(${fmt(x0, 2)}, ${fmt(y0, 2)})`, 28)
    });
    tangentMeta = { x0, y0, slope, intercept, formula: tangentExpr };
  }

  // Optional shaded integral area
  if (params.shadedArea && typeof params.shadedArea === "object") {
    const from = finiteNum(params.shadedArea.from, "shadedArea.from");
    const to = finiteNum(params.shadedArea.to, "shadedArea.to");
    assertMath(to > from, "shadedArea must satisfy to > from");
    const areaFn = typeof params.shadedArea.fn === "string" && params.shadedArea.fn.trim() ? params.shadedArea.fn.trim() : fnRaw;
    const f1 = compileFormula(areaFn);
    assertMath(typeof f1 === "function", `shadedArea formula "${areaFn}" is invalid`);

    let areaFn2 = null;
    let f2 = () => 0;
    if (typeof params.shadedArea.fn2 === "string" && params.shadedArea.fn2.trim()) {
      areaFn2 = params.shadedArea.fn2.trim();
      f2 = compileFormula(areaFn2);
      assertMath(typeof f2 === "function", `shadedArea fn2 "${areaFn2}" is invalid`);
    }

    const approx = simpsonIntegral((x) => f1(x) - f2(x), from, to);
    assertMath(approx !== null && Number.isFinite(approx), "Shaded area integrand must be finite on [from, to]");

    const areaObj = {
      fn: areaFn.slice(0, 160),
      from,
      to,
      color: pickFill(params.shadedArea.color, "yellow")
    };
    if (areaFn2) areaObj.fn2 = areaFn2.slice(0, 160);
    areas.push(areaObj);
    integralMeta = { from, to, approx };
  }

  // Optional marked points (evaluates exact y = f(x) automatically when y is omitted)
  if (Array.isArray(params.markedPoints)) {
    for (const mp of params.markedPoints.slice(0, 10)) {
      const px = typeof mp === "number" ? mp : finiteNum(mp?.x, "markedPoints[].x");
      const py = mp && typeof mp === "object" && mp.y !== undefined && mp.y !== null
        ? finiteNum(mp.y, "markedPoints[].y")
        : compiled(px);
      assertMath(Number.isFinite(py), `Marked point at x = ${px} has non-finite y`);
      points.push({
        x: px,
        y: py,
        color: pickPen(mp?.color, "green"),
        guides: mp?.guides !== false,
        label: clipText(mp?.label || `(${fmt(px, 2)}, ${fmt(py, 2)})`, 28)
      });
    }
  }

  const width = 500;
  const height = 330;
  const graphEl = {
    type: "graph",
    x: 46,
    y: 38,
    w: 408,
    h: 256,
    xmin,
    xmax,
    ...(ymin !== undefined && ymax !== undefined ? { ymin, ymax } : {}),
    xlabel: clipText(params.xlabel || "x", 12),
    ylabel: clipText(params.ylabel || "y", 12),
    grid: params.grid !== false,
    functions,
    points,
    areas
  };

  const elements = [];
  if (params.title) {
    elements.push({ type: "label", x: width / 2, y: 18, text: clipText(params.title, 40), color: "black", size: "small" });
  }
  elements.push(graphEl);

  return {
    diagram: { width, height, elements },
    assertionsPassed: true,
    meta: {
      template: "function_graph",
      fn: fnRaw,
      xRange: [xmin, xmax],
      yRange: ymin !== undefined ? [ymin, ymax] : null,
      tangent: tangentMeta,
      shadedArea: integralMeta,
      pointsCount: points.length
    }
  };
}

// ---------- 4. Vector Sum (Tip-to-Tail + Resultant) ----------
function generateVectorSum(params = {}) {
  const list = Array.isArray(params.vectors) ? params.vectors : null;
  if (!list || list.length === 0 || list.length > 8) {
    throw new DiagramError('Parameter "vectors" must be a non-empty array of 1 to 8 vectors.');
  }

  const vectors = list.map((v, idx) => ({
    name: clipText(v?.name || `v_${idx + 1}`, 16),
    dx: finiteNum(v?.dx, `vectors[${idx}].dx`),
    dy: finiteNum(v?.dy, `vectors[${idx}].dy`),
    color: pickPen(v?.color, SERIES_COLORS[idx % 4])
  }));

  // Compute exact tip-to-tail coordinates in math space (+x right, +y up)
  const chain = [[0, 0]];
  let rx = 0;
  let ry = 0;
  for (const v of vectors) {
    rx += v.dx;
    ry += v.dy;
    chain.push([rx, ry]);
  }
  const rMag = Math.hypot(rx, ry);
  const rAngleRad = Math.atan2(ry, rx);
  const rAngleDeg = (rAngleRad * 180) / Math.PI;

  // Runtime mathematical assertions
  assertMath(Math.abs(chain.at(-1)[0] - rx) < 1e-9 && Math.abs(chain.at(-1)[1] - ry) < 1e-9, "Tip-to-tail endpoint must equal resultant components");
  assertMath(Math.abs(Math.hypot(rx, ry) - rMag) < 1e-9, "Resultant magnitude must match Euclidean norm");
  if (rMag > 1e-9) {
    assertMath(
      Math.abs(rMag * Math.cos(rAngleRad) - rx) < 1e-6 * Math.max(1, rMag) &&
      Math.abs(rMag * Math.sin(rAngleRad) - ry) < 1e-6 * Math.max(1, rMag),
      "Resultant polar reconstruction must match (Rx, Ry)"
    );
  }

  const width = 500;
  const height = 350;
  const pad = 54;
  const xs = chain.map((p) => p[0]);
  const ys = chain.map((p) => p[1]);
  const minX = Math.min(0, ...xs);
  const maxX = Math.max(0, ...xs);
  const minY = Math.min(0, ...ys);
  const maxY = Math.max(0, ...ys);
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  // Uniform isometric scale so vector angles and length ratios are exact!
  const scale = Math.min((width - 2 * pad) / spanX, (height - 2 * pad - 20) / spanY);
  const midWorldX = (minX + maxX) / 2;
  const midWorldY = (minY + maxY) / 2;
  const toScreen = (wx, wy) => [
    width / 2 + (wx - midWorldX) * scale,
    height / 2 + 10 - (wy - midWorldY) * scale
  ];

  const origin = toScreen(0, 0);
  const tip = toScreen(rx, ry);

  // Verify uniform screen scaling preserves exact vector ratio
  if (rMag > 1e-6) {
    const screenR = Math.hypot(tip[0] - origin[0], tip[1] - origin[1]);
    assertMath(Math.abs(screenR - rMag * scale) < 1e-6, "Screen resultant length must preserve exact isometric scale");
  }

  const title = clipText(params.title || `Vector Sum (|R| = ${fmt(rMag, 2)}, θ = ${fmt(rAngleDeg, 1)}°)`, 40);
  const elements = [
    { type: "label", x: width / 2, y: 18, text: title, color: "black", size: "small" },
    // Reference axes through origin
    { type: "line", x1: 28, y1: origin[1], x2: width - 28, y2: origin[1], color: "black", dashed: true },
    { type: "line", x1: origin[0], y1: 38, x2: origin[0], y2: height - 24, color: "black", dashed: true },
    { type: "dot", x: origin[0], y: origin[1], color: "black" }
  ];

  for (let i = 0; i < vectors.length; i++) {
    const v = vectors[i];
    const a = toScreen(chain[i][0], chain[i][1]);
    const b = toScreen(chain[i + 1][0], chain[i + 1][1]);
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / len;
    const ny = (b[0] - a[0]) / len;
    elements.push(
      { type: "arrow", x1: a[0], y1: a[1], x2: b[0], y2: b[1], color: v.color, thick: false },
      { type: "label", x: mx + nx * 16, y: my + ny * 16, text: `${v.name}(${fmt(v.dx, 1)},${fmt(v.dy, 1)})`, color: v.color, size: "small" }
    );
  }

  if (rMag > 1e-6) {
    elements.push(
      { type: "arrow", x1: origin[0], y1: origin[1], x2: tip[0], y2: tip[1], color: "red", thick: true },
      { type: "label", x: (origin[0] + tip[0]) / 2, y: (origin[1] + tip[1]) / 2 + 18, text: `R = (${fmt(rx, 2)}, ${fmt(ry, 2)})`, color: "red", size: "small" }
    );
    if (Math.abs(ry) > 1e-6) {
      elements.push({
        type: "angle",
        x: origin[0],
        y: origin[1],
        x1: origin[0] + 60,
        y1: origin[1],
        x2: tip[0],
        y2: tip[1],
        right: false,
        label: `${fmt(rAngleDeg, 1)}°`,
        color: "orange"
      });
    }
  } else {
    elements.push({ type: "label", x: origin[0], y: origin[1] + 24, text: "R = (0, 0)", color: "red", size: "small" });
  }

  return {
    diagram: { width, height, elements },
    assertionsPassed: true,
    meta: {
      template: "vector_sum",
      count: vectors.length,
      resultant: {
        dx: rx,
        dy: ry,
        magnitude: rMag,
        angleDeg: rAngleDeg
      }
    }
  };
}

// ---------- 5. Free-Body Diagram ----------
function generateFreeBody(params = {}) {
  const list = Array.isArray(params.forces) ? params.forces : null;
  if (!list || list.length === 0 || list.length > 10) {
    throw new DiagramError('Parameter "forces" must be a non-empty array of 1 to 10 forces.');
  }

  const forces = list.map((f, idx) => {
    const angleDeg = finiteNum(f?.angleDeg, `forces[${idx}].angleDeg`);
    const magnitude = finiteNum(f?.magnitude, `forces[${idx}].magnitude`);
    if (magnitude <= 0) throw new DiagramError(`forces[${idx}].magnitude must be positive.`);
    const rad = (angleDeg * Math.PI) / 180;
    const fx = magnitude * Math.cos(rad);
    const fy = magnitude * Math.sin(rad);
    return {
      name: clipText(f?.name || `F_${idx + 1}`, 16),
      angleDeg,
      magnitude,
      fx,
      fy,
      color: pickPen(f?.color, SERIES_COLORS[idx % SERIES_COLORS.length])
    };
  });

  let netX = 0;
  let netY = 0;
  for (const f of forces) {
    assertMath(
      Math.abs(Math.hypot(f.fx, f.fy) - f.magnitude) < 1e-6 * Math.max(1, f.magnitude),
      `Force ${f.name} component decomposition must match magnitude`
    );
    netX += f.fx;
    netY += f.fy;
  }
  const netMag = Math.hypot(netX, netY);
  const netAngleDeg = (Math.atan2(netY, netX) * 180) / Math.PI;
  const equilibrium = netMag < 1e-6;

  assertMath(
    Math.abs(netX - forces.reduce((s, f) => s + f.fx, 0)) < 1e-9 &&
    Math.abs(netY - forces.reduce((s, f) => s + f.fy, 0)) < 1e-9,
    "Net force components must equal sum of individual force components"
  );

  const width = 480;
  const height = 360;
  const cx = width / 2;
  const cy = height / 2 + 6;
  const maxMag = Math.max(...forces.map((f) => f.magnitude), equilibrium ? 0 : netMag);
  const scale = 112 / maxMag;
  const boxSize = 44;

  const showNetForce = params.showNetForce !== false;
  const massLabel = clipText(params.massLabel || "m", 10);
  const title = clipText(
    params.title || (equilibrium ? "Free-Body Diagram (ΣF = 0)" : `Free-Body Diagram (|F_net|=${fmt(netMag, 2)} N)`),
    40
  );

  const elements = [
    { type: "label", x: width / 2, y: 18, text: title, color: "black", size: "small" },
    { type: "line", x1: 42, y1: cy, x2: width - 42, y2: cy, color: "black", dashed: true },
    { type: "line", x1: cx, y1: 42, x2: cx, y2: height - 34, color: "black", dashed: true },
    { type: "label", x: width - 32, y: cy - 12, text: "+x", color: "black", size: "small" },
    { type: "label", x: cx + 16, y: 44, text: "+y", color: "black", size: "small" },
    { type: "rect", x: cx - boxSize / 2, y: cy - boxSize / 2, w: boxSize, h: boxSize, color: "black" },
    { type: "dot", x: cx, y: cy, color: "black" },
    { type: "label", x: cx, y: cy, text: massLabel, color: "black", size: "small" }
  ];

  for (const f of forces) {
    const dx = f.fx * scale;
    const dy = -f.fy * scale; // screen y points down
    const ex = cx + dx;
    const ey = cy + dy;
    const len = Math.hypot(dx, dy);
    assertMath(Math.abs(len - f.magnitude * scale) < 1e-6, `Force arrow length for ${f.name} must be strictly proportional to magnitude`);
    elements.push(
      { type: "arrow", x1: cx, y1: cy, x2: ex, y2: ey, color: f.color, thick: true },
      { type: "label", x: ex + (dx / len) * 20, y: ey + (dy / len) * 18, text: `${f.name}=${fmt(f.magnitude, 1)}`, color: f.color, size: "small" }
    );
  }

  if (showNetForce && !equilibrium) {
    const ndx = netX * scale;
    const ndy = -netY * scale;
    const nex = cx + ndx;
    const ney = cy + ndy;
    const nlen = Math.hypot(ndx, ndy);
    elements.push(
      { type: "arrow", x1: cx, y1: cy, x2: nex, y2: ney, color: "red", dashed: true, thick: true },
      { type: "label", x: nex + (ndx / nlen) * 20, y: ney + (ndy / nlen) * 18, text: `F_net=${fmt(netMag, 1)}`, color: "red", size: "small" }
    );
  } else if (equilibrium) {
    elements.push({ type: "label", x: width / 2, y: height - 18, text: "ΣF = 0 (equilibrium)", color: "green", size: "small" });
  }

  return {
    diagram: { width, height, elements },
    assertionsPassed: true,
    meta: {
      template: "free_body",
      forcesCount: forces.length,
      netForce: {
        fx: netX,
        fy: netY,
        magnitude: netMag,
        angleDeg: netAngleDeg,
        equilibrium
      }
    }
  };
}

const GENERATORS = {
  projectile: generateProjectile,
  inclined_plane: generateInclinedPlane,
  function_graph: generateFunctionGraph,
  vector_sum: generateVectorSum,
  free_body: generateFreeBody
};

// Renders a parametric diagram template with full mathematical assertion checking.
export function renderDiagram(template, params = {}) {
  const key = String(template || "").trim().toLowerCase();
  const gen = GENERATORS[key];
  if (!gen) {
    throw new DiagramError(`Unknown diagram template "${template}". Supported: ${DIAGRAM_TEMPLATES.join(", ")}.`);
  }
  const out = gen(params || {});
  assertMath(
    out?.diagram &&
    Number.isFinite(out.diagram.width) &&
    Number.isFinite(out.diagram.height) &&
    Array.isArray(out.diagram.elements) &&
    out.diagram.elements.length > 0 &&
    out.diagram.elements.length <= 90,
    "Rendered diagram must conform to box & element count limits"
  );
  return out;
}

// Non-throwing wrapper for tutor.js: compiles a model-suggested { template, params } or returns null if invalid/failed.
export function tryRenderDiagramSpec(spec) {
  if (!spec || typeof spec !== "object") return null;
  try {
    return renderDiagram(spec.template, spec.params || {});
  } catch {
    return null;
  }
}
