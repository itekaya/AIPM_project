// Phase S spike: dependency-free rasterizer for pen strokes -> grayscale PNG.
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function encodePng(gray, width, height) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    gray.copy(raw, y * (width + 1) + 1, y * width, (y + 1) * width);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

export function strokesBox(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) {
    for (const p of s.points || []) {
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.y > y1) y1 = p.y;
    }
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// rasterize(strokes, { pad, scale, maxSide, grid }) -> { png, box, scale, width, height }
// box = the padded page-coordinate area the image covers; image px = (page - box.x/y) * scale.
// maxSide caps the longest image side by lowering the scale. grid = { cols, rows } draws light grey lines.
export function rasterize(strokes, { pad = 20, scale = 1, maxSide = 0, grid = null } = {}) {
  const b = strokesBox(strokes);
  const box = { x: b.x - pad, y: b.y - pad, w: Math.max(1, b.w + 2 * pad), h: Math.max(1, b.h + 2 * pad) };
  if (maxSide) scale = Math.min(scale, maxSide / Math.max(box.w, box.h));
  const width = Math.max(1, Math.round(box.w * scale));
  const height = Math.max(1, Math.round(box.h * scale));
  const gray = Buffer.alloc(width * height, 255);

  if (grid) {
    for (let c = 1; c < grid.cols; c++) {
      const x = Math.min(width - 1, Math.round((c * width) / grid.cols));
      for (let y = 0; y < height; y++) gray[y * width + x] = 215;
    }
    const cell = width / grid.cols;
    for (let r = 1; r < grid.rows; r++) {
      const y = Math.round(r * cell);
      if (y >= height) break;
      for (let x = 0; x < width; x++) gray[y * width + x] = 215;
    }
  }

  const stamp = (cx, cy, r) => {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(height - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r2) gray[y * width + x] = 0;
      }
    }
  };

  for (const s of strokes) {
    const pts = s.points || [];
    const w = s.width || 3;
    const radius = (p) => Math.max(1.2, w * (p ?? 0.5) * 0.9 * scale);
    if (pts.length === 1) stamp((pts[0].x - box.x) * scale, (pts[0].y - box.y) * scale, radius(pts[0].p));
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], c = pts[i];
      const ax = (a.x - box.x) * scale, ay = (a.y - box.y) * scale;
      const cx = (c.x - box.x) * scale, cy = (c.y - box.y) * scale;
      const n = Math.max(1, Math.ceil(Math.hypot(cx - ax, cy - ay) / 0.5));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        stamp(ax + (cx - ax) * t, ay + (cy - ay) * t, radius((a.p ?? 0.5) + ((c.p ?? 0.5) - (a.p ?? 0.5)) * t));
      }
    }
  }
  return { png: encodePng(gray, width, height), box, scale, width, height };
}
