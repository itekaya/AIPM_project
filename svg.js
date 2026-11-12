// Turns model-written SVG into a small, safe drawing description.
//
// The SVG is untrusted text. It is never sent to the browser. Instead it is parsed here, only a
// whitelist of shapes is kept, and everything is reduced to absolute path commands, plain colors
// and short texts that the page redraws in its own hand-drawn style.
//
// Result: { width, height, shapes: [{ cmds, fill, fillOpacity, stroke, strokeWidth, opacity, arrow }],
//           texts: [{ x, y, text, size, anchor, fill }] } or null when nothing drawable remains.
// cmds are ["M",x,y] ["L",x,y] ["C",x1,y1,x2,y2,x,y] ["Z"] in drawing coordinates (y points down).
// fill / stroke are "#rrggbb", "ink" (the tutor's pen color) or null.

export const LIMITS = { shapes: 250, texts: 40, commands: 3000, textLength: 40, nodes: 2500, depth: 40, coordinate: 5000 };

const NAMED = {
  black: "#000000", white: "#ffffff", red: "#e5484d", green: "#2f9e44", blue: "#3451d1", yellow: "#f5c518",
  orange: "#f08c00", purple: "#7048e8", pink: "#f06595", brown: "#8d5524", gray: "#868e96", grey: "#868e96",
  teal: "#0ca678", cyan: "#15aabf", magenta: "#d6336c", lime: "#74b816", navy: "#1c3d8f", maroon: "#862e2e",
  olive: "#808000", gold: "#f5b700", tan: "#d2b48c", beige: "#f5f5dc", salmon: "#fa8072", coral: "#ff7f50",
  lightblue: "#add8e6", lightgreen: "#90ee90", lightyellow: "#ffffe0", lightgray: "#d3d3d3", lightgrey: "#d3d3d3",
  lightpink: "#ffb6c1", skyblue: "#87ceeb", violet: "#ee82ee", indigo: "#4b0082", crimson: "#dc143c",
  darkgreen: "#006400", darkblue: "#00008b", darkred: "#8b0000", peachpuff: "#ffdab9", khaki: "#f0e68c"
};

const clampCoord = (n) => Math.max(-LIMITS.coordinate, Math.min(LIMITS.coordinate, n));

function hex2(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

// "#rrggbb", "ink", null (none), or undefined (not a usable value).
export function parseColor(value) {
  if (value == null) return undefined;
  const v = String(value).trim().toLowerCase();
  if (!v) return undefined;
  if (v === "none" || v === "transparent") return null;
  let hex = null;
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) hex = `#${m[1].split("").map((c) => c + c).join("")}`;
  else if ((m = /^#([0-9a-f]{6})$/.exec(v))) hex = `#${m[1]}`;
  else if ((m = /^rgba?\(\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)/.exec(v))) {
    const ch = m.slice(1, 4).map((x) => (x.endsWith("%") ? (parseFloat(x) / 100) * 255 : parseFloat(x)));
    if (ch.every(Number.isFinite)) hex = `#${ch.map(hex2).join("")}`;
  } else if (NAMED[v]) hex = NAMED[v];
  return hex || undefined;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Pen color for lines and text: very dark colors become the tutor's ink so the page stays coherent.
function penColor(value, fallback = "ink") {
  const c = parseColor(value);
  if (c === undefined) return fallback;
  if (c === null) return null;
  return luminance(c) < 0.16 ? "ink" : c;
}

function fillColor(value) {
  const c = parseColor(value);
  return c === undefined ? null : c;
}

// ---------- XML ----------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 31 && code < 0x10000 ? String.fromCharCode(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parseAttrs(src) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(src))) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? "");
  if (attrs.style) {
    for (const decl of attrs.style.split(";")) {
      const i = decl.indexOf(":");
      if (i > 0) attrs[decl.slice(0, i).trim().toLowerCase()] = decl.slice(i + 1).trim();
    }
  }
  return attrs;
}

// Minimal tolerant XML reader: elements, attributes and text; nothing is executed or fetched.
function parseXml(source) {
  const src = String(source)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (m, t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
  const root = { name: "#root", attrs: {}, children: [] };
  const stack = [root];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  let m;
  let nodes = 0;
  while ((m = re.exec(src))) {
    if (++nodes > LIMITS.nodes) break;
    if (m[5] !== undefined) {
      stack.at(-1).children.push({ text: decode(m[5]) });
      continue;
    }
    const name = m[2].toLowerCase().replace(/^[^:]*:/, "");
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const node = { name, attrs: parseAttrs(m[3]), children: [] };
    stack.at(-1).children.push(node);
    if (!m[4] && stack.length < LIMITS.depth) stack.push(node);
  }
  return root;
}

// ---------- transforms (affine: [a, b, c, d, e, f]) ----------

const IDENTITY = [1, 0, 0, 1, 0, 0];

function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}

function nums(s) {
  return String(s).trim().split(/[\s,]+/).filter(Boolean).map(Number);
}

export function parseTransform(value) {
  let m = IDENTITY;
  if (!value) return m;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let t;
  while ((t = re.exec(value))) {
    const a = nums(t[2]);
    if (!a.every(Number.isFinite)) continue;
    const name = t[1].toLowerCase();
    let n = null;
    if (name === "translate") n = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
    else if (name === "scale") n = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
    else if (name === "rotate") {
      const r = ((a[0] || 0) * Math.PI) / 180;
      const rot = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
      n = a.length >= 3 ? mul(mul([1, 0, 0, 1, a[1], a[2]], rot), [1, 0, 0, 1, -a[1], -a[2]]) : rot;
    } else if (name === "matrix" && a.length >= 6) n = a.slice(0, 6);
    else if (name === "skewx") n = [1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (name === "skewy") n = [1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    if (n) m = mul(m, n);
  }
  return m;
}

const apply = (m, x, y) => [clampCoord(m[0] * x + m[2] * y + m[4]), clampCoord(m[1] * x + m[3] * y + m[5])];

// ---------- path data ----------

const KAPPA = 0.5522847498;

// SVG endpoint arc to cubic curves.
function arcToCubics(x1, y1, rx, ry, phiDeg, fa, fs, x2, y2) {
  if ((x1 === x2 && y1 === y2) || rx === 0 || ry === 0) return null;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const sign = fa === fs ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / den));
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  let theta = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && delta > 0) delta -= 2 * Math.PI;
  else if (fs && delta < 0) delta += 2 * Math.PI;
  const segs = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / segs;
  const t = (4 / 3) * Math.tan(step / 4);
  const out = [];
  for (let i = 0; i < segs; i++) {
    const a1 = theta + i * step, a2 = a1 + step;
    const p = (a, k) => {
      const ex = rx * Math.cos(a), ey = ry * Math.sin(a);
      const dxk = -rx * Math.sin(a), dyk = ry * Math.cos(a);
      return [cx + cos * (ex + k * dxk) - sin * (ey + k * dyk), cy + sin * (ex + k * dxk) + cos * (ey + k * dyk)];
    };
    const [c1x, c1y] = p(a1, t);
    const [c2x, c2y] = p(a2, -t);
    const [ex, ey] = p(a2, 0);
    out.push([c1x, c1y, c2x, c2y, ex, ey]);
  }
  return out;
}

// Parses a path "d" string into absolute M/L/C/Z commands (untransformed).
export function parsePath(d) {
  const s = String(d || "");
  const cmds = [];
  let i = 0;
  const skip = () => {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
  };
  const number = () => {
    skip();
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return Number(m[0]);
  };
  const flag = () => {
    skip();
    if (s[i] === "0" || s[i] === "1") return Number(s[i++]);
    return null;
  };

  let x = 0, y = 0, sx = 0, sy = 0, lastC = null, lastQ = null, cmd = null;
  const need = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
  for (let guard = 0; guard < 20000; guard++) {
    skip();
    if (i >= s.length) break;
    if (/[A-Za-z]/.test(s[i])) {
      cmd = s[i++];
      if (!(cmd.toLowerCase() in need)) return cmds;
      if (cmd === "Z" || cmd === "z") {
        cmds.push(["Z"]);
        x = sx;
        y = sy;
        lastC = lastQ = null;
        continue;
      }
    } else if (cmd === null || cmd === "Z" || cmd === "z") {
      return cmds;
    }
    const rel = cmd === cmd.toLowerCase();
    const k = cmd.toLowerCase();
    let a = [];
    if (k === "a") {
      const r = [number(), number(), number(), flag(), flag(), number(), number()];
      if (r.some((v) => v === null)) return cmds;
      a = r;
    } else {
      for (let n = 0; n < need[k]; n++) {
        const v = number();
        if (v === null) return cmds;
        a.push(v);
      }
    }
    // Models often start a path with a curve or line command and no "M". Be forgiving: start at
    // the first point given (or at the origin for relative, horizontal and vertical commands).
    if (!cmds.length && k !== "m") {
      if (!rel && k !== "h" && k !== "v" && k !== "a") {
        x = a[0];
        y = a[1];
      }
      sx = x;
      sy = y;
      cmds.push(["M", x, y]);
    }
    const ox = rel ? x : 0, oy = rel ? y : 0;
    if (k === "m") {
      x = a[0] + ox;
      y = a[1] + oy;
      sx = x;
      sy = y;
      cmds.push(["M", x, y]);
      cmd = rel ? "l" : "L";
      lastC = lastQ = null;
    } else if (k === "l") {
      x = a[0] + ox;
      y = a[1] + oy;
      cmds.push(["L", x, y]);
      lastC = lastQ = null;
    } else if (k === "h") {
      x = a[0] + ox;
      cmds.push(["L", x, y]);
      lastC = lastQ = null;
    } else if (k === "v") {
      y = a[0] + oy;
      cmds.push(["L", x, y]);
      lastC = lastQ = null;
    } else if (k === "c") {
      const c = [a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy, a[4] + ox, a[5] + oy];
      cmds.push(["C", ...c]);
      lastC = [c[2], c[3]];
      lastQ = null;
      x = c[4];
      y = c[5];
    } else if (k === "s") {
      const c1 = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
      const c = [c1[0], c1[1], a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy];
      cmds.push(["C", ...c]);
      lastC = [c[2], c[3]];
      lastQ = null;
      x = c[4];
      y = c[5];
    } else if (k === "q" || k === "t") {
      let qx, qy, ex, ey;
      if (k === "q") {
        qx = a[0] + ox; qy = a[1] + oy; ex = a[2] + ox; ey = a[3] + oy;
      } else {
        [qx, qy] = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y];
        ex = a[0] + ox; ey = a[1] + oy;
      }
      cmds.push(["C", x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey]);
      lastQ = [qx, qy];
      lastC = null;
      x = ex;
      y = ey;
    } else if (k === "a") {
      const ex = a[5] + ox, ey = a[6] + oy;
      const cubics = arcToCubics(x, y, a[0], a[1], a[2], a[3], a[4], ex, ey);
      if (cubics) for (const c of cubics) cmds.push(["C", ...c]);
      else cmds.push(["L", ex, ey]);
      x = ex;
      y = ey;
      lastC = lastQ = null;
    }
  }
  return cmds;
}

// ---------- shapes to commands ----------

const num = (v, d = 0) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

function pointsAttr(v) {
  const a = nums(v || "").filter(Number.isFinite);
  const pts = [];
  for (let i = 0; i + 1 < a.length; i += 2) pts.push([a[i], a[i + 1]]);
  return pts;
}

function ellipseCmds(cx, cy, rx, ry) {
  const kx = rx * KAPPA, ky = ry * KAPPA;
  return [
    ["M", cx + rx, cy],
    ["C", cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry],
    ["C", cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy],
    ["C", cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry],
    ["C", cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy],
    ["Z"]
  ];
}

function rectCmds(x, y, w, h, rx, ry) {
  if (rx > 0 || ry > 0) {
    rx = Math.min(rx || ry, w / 2);
    ry = Math.min(ry || rx, h / 2);
    const kx = rx * KAPPA, ky = ry * KAPPA;
    return [
      ["M", x + rx, y], ["L", x + w - rx, y],
      ["C", x + w - rx + kx, y, x + w, y + ry - ky, x + w, y + ry], ["L", x + w, y + h - ry],
      ["C", x + w, y + h - ry + ky, x + w - rx + kx, y + h, x + w - rx, y + h], ["L", x + rx, y + h],
      ["C", x + rx - kx, y + h, x, y + h - ry + ky, x, y + h - ry], ["L", x, y + ry],
      ["C", x, y + ry - ky, x + rx - kx, y, x + rx, y], ["Z"]
    ];
  }
  return [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]];
}

function toCmds(node) {
  const a = node.attrs;
  switch (node.name) {
    case "path":
      return parsePath(a.d);
    case "line":
      return [["M", num(a.x1), num(a.y1)], ["L", num(a.x2), num(a.y2)]];
    case "polyline":
    case "polygon": {
      const pts = pointsAttr(a.points);
      if (pts.length < 2) return [];
      const c = pts.map(([x, y], i) => [i ? "L" : "M", x, y]);
      if (node.name === "polygon") c.push(["Z"]);
      return c;
    }
    case "rect": {
      const w = num(a.width), h = num(a.height);
      return w > 0 && h > 0 ? rectCmds(num(a.x), num(a.y), w, h, num(a.rx), num(a.ry)) : [];
    }
    case "circle": {
      const r = num(a.r);
      return r > 0 ? ellipseCmds(num(a.cx), num(a.cy), r, r) : [];
    }
    case "ellipse": {
      const rx = num(a.rx), ry = num(a.ry);
      return rx > 0 && ry > 0 ? ellipseCmds(num(a.cx), num(a.cy), rx, ry) : [];
    }
    default:
      return [];
  }
}

function transformCmds(cmds, m) {
  return cmds.map((c) => {
    if (c[0] === "Z") return c;
    const out = [c[0]];
    for (let i = 1; i < c.length; i += 2) out.push(...apply(m, c[i], c[i + 1]));
    return out;
  });
}

// Direction of the final segment, for an arrowhead.
function endArrow(cmds) {
  let last = null, prev = null;
  for (const c of cmds) {
    if (c[0] === "Z") continue;
    const p = [c[c.length - 2], c[c.length - 1]];
    if (c[0] === "C") {
      const ctrl = [c[3], c[4]];
      prev = ctrl[0] === p[0] && ctrl[1] === p[1] ? (last || ctrl) : ctrl;
    } else prev = last || p;
    last = p;
  }
  if (!last || !prev) return null;
  const angle = Math.atan2(last[1] - prev[1], last[0] - prev[0]);
  return Number.isFinite(angle) && (last[0] !== prev[0] || last[1] !== prev[1]) ? { x: last[0], y: last[1], angle } : null;
}

const SKIP = new Set(["defs", "style", "script", "image", "foreignobject", "use", "clippath", "mask", "filter", "pattern",
  "lineargradient", "radialgradient", "title", "desc", "metadata", "symbol", "marker", "animate", "set"]);
const SHAPES = new Set(["path", "line", "polyline", "polygon", "rect", "circle", "ellipse"]);
const GROUPS = new Set(["g", "a", "switch", "svg"]);

function textOf(node) {
  let t = "";
  for (const c of node.children) t += c.text !== undefined ? c.text : c.name === "tspan" || c.name === "textpath" ? textOf(c) : "";
  return t;
}

// Parses SVG markup. Returns a drawing or null.
export function parseSvg(markup) {
  if (typeof markup !== "string" || markup.length > 200000) return null;
  const root = parseXml(markup);
  const svg = (function find(n) {
    for (const c of n.children) {
      if (c.name === "svg") return c;
      if (c.children) {
        const f = find(c);
        if (f) return f;
      }
    }
    return null;
  })(root);
  if (!svg) return null;

  let vb = nums(svg.attrs.viewbox || "");
  if (vb.length !== 4 || !vb.every(Number.isFinite) || vb[2] <= 0 || vb[3] <= 0) {
    const w = num(svg.attrs.width, 300), h = num(svg.attrs.height, 200);
    vb = [0, 0, w > 0 ? w : 300, h > 0 ? h : 200];
  }
  const out = { width: Math.min(vb[2], 2000), height: Math.min(vb[3], 2000), shapes: [], texts: [] };
  let commands = 0;

  const walk = (node, inh, depth) => {
    if (depth > LIMITS.depth || out.shapes.length >= LIMITS.shapes) return;
    for (const child of node.children) {
      if (child.text !== undefined || SKIP.has(child.name)) continue;
      const a = child.attrs;
      const style = {
        m: mul(inh.m, parseTransform(a.transform)),
        fill: a.fill !== undefined ? a.fill : inh.fill,
        stroke: a.stroke !== undefined ? a.stroke : inh.stroke,
        strokeWidth: a["stroke-width"] !== undefined ? num(a["stroke-width"], inh.strokeWidth) : inh.strokeWidth,
        opacity: inh.opacity * Math.max(0, Math.min(1, num(a.opacity, 1))),
        fillOpacity: a["fill-opacity"] !== undefined ? Math.max(0, Math.min(1, num(a["fill-opacity"], 1))) : inh.fillOpacity,
        fontSize: a["font-size"] !== undefined ? num(a["font-size"], inh.fontSize) : inh.fontSize,
        anchor: a["text-anchor"] || inh.anchor
      };
      if (GROUPS.has(child.name)) {
        walk(child, style, depth + 1);
      } else if (SHAPES.has(child.name)) {
        const raw = toCmds(child);
        if (!raw.length || commands + raw.length > LIMITS.commands) continue;
        commands += raw.length;
        const cmds = transformCmds(raw, style.m);
        const fill = style.fill === undefined ? null : fillColor(style.fill);
        const stroke = style.stroke === undefined ? "ink" : penColor(style.stroke);
        const hasMarker = a["marker-end"] !== undefined && a["marker-end"] !== "none";
        const det = Math.sqrt(Math.abs(style.m[0] * style.m[3] - style.m[1] * style.m[2])) || 1;
        out.shapes.push({
          cmds,
          fill,
          fillOpacity: style.fillOpacity * style.opacity,
          stroke,
          strokeWidth: Math.max(0.5, Math.min(12, style.strokeWidth * det)),
          opacity: style.opacity,
          arrow: hasMarker && stroke ? endArrow(cmds) : null
        });
        if (out.shapes.length >= LIMITS.shapes) return;
      } else if (child.name === "text" && out.texts.length < LIMITS.texts) {
        const text = decode(textOf(child)).replace(/\s+/g, " ").trim().slice(0, LIMITS.textLength);
        if (!text) continue;
        const [x, y] = apply(style.m, num(a.x), num(a.y));
        const det = Math.sqrt(Math.abs(style.m[0] * style.m[3] - style.m[1] * style.m[2])) || 1;
        const anchor = ["start", "middle", "end"].includes(style.anchor) ? style.anchor : "start";
        out.texts.push({ x, y, text, size: Math.max(6, Math.min(60, style.fontSize * det)), anchor, fill: penColor(style.fill, "ink") });
      }
    }
  };

  const base = { m: [1, 0, 0, 1, -vb[0], -vb[1]], fill: undefined, stroke: undefined, strokeWidth: 2, opacity: 1, fillOpacity: 1, fontSize: 14, anchor: "start", textFill: undefined };
  walk(svg, base, 0);
  return out.shapes.length || out.texts.length ? out : null;
}

// Finds an <svg>...</svg> block inside plain text, for models that put the drawing in the message.
export function extractSvg(text) {
  if (typeof text !== "string") return null;
  const m = /<svg[\s\S]*?<\/svg>/i.exec(text);
  if (!m) return null;
  return { svg: m[0], rest: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim() };
}
