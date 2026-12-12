// Zero-dependency ISO/IEC 18004 Byte-mode QR Code encoder (Versions 1–12, ECC Level M).
// Produces genuinely scannable QR matrices and crisp SVG paths for iPad Companion pairing URLs.

// [version, totalDataCodewords, eccPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters]
const VERSIONS_M = [
  [1, 16, 10, 1, 16, 0, 0, []],
  [2, 28, 16, 1, 28, 0, 0, [6, 18]],
  [3, 44, 26, 1, 44, 0, 0, [6, 22]],
  [4, 64, 18, 2, 32, 0, 0, [6, 26]],
  [5, 86, 24, 2, 43, 0, 0, [6, 30]],
  [6, 108, 16, 4, 27, 0, 0, [6, 34]],
  [7, 124, 18, 4, 31, 0, 0, [6, 22, 38]],
  [8, 154, 22, 2, 38, 2, 39, [6, 24, 42]],
  [9, 182, 22, 3, 36, 2, 37, [6, 26, 46]],
  [10, 216, 26, 4, 43, 1, 44, [6, 28, 50]],
  [11, 254, 30, 1, 50, 4, 51, [6, 30, 54]],
  [12, 290, 22, 6, 36, 2, 37, [6, 32, 58]]
];

// GF(2^8) tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11D;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

const rsGenCache = new Map();
function rsGenerator(degree) {
  if (rsGenCache.has(degree)) return rsGenCache.get(degree);
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  rsGenCache.set(degree, poly);
  return poly;
}

function rsRemainder(data, eccLen) {
  const gen = rsGenerator(eccLen);
  const rem = new Uint8Array(eccLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[eccLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < eccLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function selectVersion(byteLen) {
  for (const spec of VERSIONS_M) {
    const [ver, totalData] = spec;
    const countBits = ver <= 9 ? 8 : 16;
    const maxBytes = Math.floor((totalData * 8 - 4 - countBits) / 8);
    if (byteLen <= maxBytes) return spec;
  }
  throw new Error(`QR payload too long (${byteLen} bytes; max 287 bytes at ECC-M V12).`);
}

function encodeDataCodewords(bytes, spec) {
  const [ver, totalData] = spec;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Byte mode indicator = 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const totalBits = totalData * 8;
  const term = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalData);
  const byteCount = bits.length / 8;
  for (let i = 0; i < byteCount; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    out[i] = b;
  }
  let padIdx = 0;
  for (let i = byteCount; i < totalData; i++) {
    out[i] = padIdx++ % 2 === 0 ? 0xEC : 0x11;
  }
  return out;
}

function interleaveCodewords(dataCodewords, spec) {
  const [, , eccLen, g1Blocks, g1Data, g2Blocks, g2Data] = spec;
  const dataBlocks = [];
  const eccBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const blk = dataCodewords.subarray(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(blk);
    eccBlocks.push(rsRemainder(blk, eccLen));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const blk = dataCodewords.subarray(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(blk);
    eccBlocks.push(rsRemainder(blk, eccLen));
  }

  const maxData = Math.max(g1Data, g2Data);
  const result = [];
  for (let i = 0; i < maxData; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result.push(blk[i]);
    }
  }
  for (let i = 0; i < eccLen; i++) {
    for (const blk of eccBlocks) result.push(blk[i]);
  }
  return new Uint8Array(result);
}

// BCH(15, 5) format bits for ECC Level M (format indicator 0b00) and mask pattern 0..7.
function formatBitsM(mask) {
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
  return (((data << 10) | rem) ^ 0x5412) & 0x7FFF;
}

// Golay(18, 6) version info bits for versions >= 7.
function versionBits(ver) {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1F25);
  return (ver << 12) | rem;
}

function drawFunctionPatterns(ver, alignCenters) {
  const size = 17 + 4 * ver;
  const mod = Array.from({ length: size }, () => new Uint8Array(size));
  const fn = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    mod[r][c] = dark ? 1 : 0;
    fn[r][c] = 1;
  };

  // Timing patterns
  for (let i = 0; i < size; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Three 7x7 finder patterns + 1-module white separators
  const drawFinder = (cr, cc) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(cr + dy, cc + dx, d !== 2 && d !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  // Alignment patterns (skip any overlapping the three finder regions)
  for (const r of alignCenters) {
    for (const c of alignCenters) {
      if ((r < 9 && c < 9) || (r < 9 && c >= size - 8) || (r >= size - 8 && c < 9)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(r + dy, c + dx, d !== 1);
        }
      }
    }
  }

  // Reserve format info strips + fixed dark module
  drawFormat(mod, fn, size, 0);

  // Version information blocks (V7+)
  if (ver >= 7) {
    const bits = versionBits(ver);
    for (let i = 0; i < 18; i++) {
      const bit = (bits >>> i) & 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { size, mod, fn };
}

function drawFormat(mod, fn, size, mask) {
  const bits = formatBitsM(mask);
  const put = (r, c, bit) => {
    mod[r][c] = bit;
    if (fn) fn[r][c] = 1;
  };
  // Copy 1 (around top-left finder): LSB at (0,8) .. MSB at (8,0)
  for (let i = 0; i <= 5; i++) put(i, 8, (bits >>> i) & 1);
  put(7, 8, (bits >>> 6) & 1);
  put(8, 8, (bits >>> 7) & 1);
  put(8, 7, (bits >>> 8) & 1);
  for (let i = 9; i < 15; i++) put(8, 14 - i, (bits >>> i) & 1);

  // Copy 2 (top-right & bottom-left) + fixed dark module at (size - 8, 8)
  for (let i = 0; i < 8; i++) put(8, size - 1 - i, (bits >>> i) & 1);
  for (let i = 8; i < 15; i++) put(size - 15 + i, 8, (bits >>> i) & 1);
  put(size - 8, 8, 1);
}

function placeCodewords(mod, fn, size, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing column
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (fn[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        mod[r][c] = bit;
      }
    }
    upward = !upward;
  }
}

function maskBit(pattern, r, c) {
  switch (pattern) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(mod, fn, size, pattern) {
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!fn[r][c] && maskBit(pattern, r, c)) mod[r][c] ^= 1;
    }
  }
}

function finderRunPenalty(runs) {
  let penalty = 0;
  for (let i = 0; i + 4 < runs.length; i++) {
    // Look for dark:light:dark:light:dark with ratio 1:1:3:1:1
    if (runs[i].color !== 1) continue;
    const u = runs[i].len;
    if (
      runs[i + 1].len === u &&
      runs[i + 2].len === 3 * u &&
      runs[i + 3].len === u &&
      runs[i + 4].len === u
    ) {
      const beforeLight = i === 0 ? 0 : runs[i - 1].len;
      const afterLight = i + 5 >= runs.length ? 0 : runs[i + 5].len;
      if (beforeLight >= 4 * u || afterLight >= 4 * u) penalty += 40;
    }
  }
  return penalty;
}

function penaltyScore(mod, size) {
  let score = 0;

  // Rule 1 (adjacent same-color runs >= 5) & Rule 3 (finder-like 1:1:3:1:1 patterns)
  for (let r = 0; r < size; r++) {
    const rowRuns = [];
    let color = mod[r][0];
    let len = 1;
    for (let c = 1; c < size; c++) {
      if (mod[r][c] === color) {
        len++;
      } else {
        if (len >= 5) score += 3 + (len - 5);
        rowRuns.push({ color, len });
        color = mod[r][c];
        len = 1;
      }
    }
    if (len >= 5) score += 3 + (len - 5);
    rowRuns.push({ color, len });
    score += finderRunPenalty(rowRuns);
  }

  for (let c = 0; c < size; c++) {
    const colRuns = [];
    let color = mod[0][c];
    let len = 1;
    for (let r = 1; r < size; r++) {
      if (mod[r][c] === color) {
        len++;
      } else {
        if (len >= 5) score += 3 + (len - 5);
        colRuns.push({ color, len });
        color = mod[r][c];
        len = 1;
      }
    }
    if (len >= 5) score += 3 + (len - 5);
    colRuns.push({ color, len });
    score += finderRunPenalty(colRuns);
  }

  // Rule 2 (2x2 same-color blocks)
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = mod[r][c];
      if (v === mod[r][c + 1] && v === mod[r + 1][c] && v === mod[r + 1][c + 1]) score += 3;
    }
  }

  // Rule 4 (dark module ratio balance)
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += mod[r][c];
  }
  const total = size * size;
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
  score += k * 10;

  return score;
}

/**
 * Encode `text` (UTF-8) into a standard ISO/IEC 18004 QR Code matrix (ECC Level M).
 * Returns a 2D array of `0 | 1` (`1` = dark module).
 */
export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text ?? ""));
  const spec = selectVersion(bytes.length);
  const [ver, , , , , , , alignCenters] = spec;
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalCodewords = interleaveCodewords(dataCodewords, spec);
  const { size, mod, fn } = drawFunctionPatterns(ver, alignCenters);
  placeCodewords(mod, fn, size, finalCodewords);

  let bestMask = 0;
  let bestPenalty = Infinity;
  for (let m = 0; m < 8; m++) {
    applyMask(mod, fn, size, m);
    drawFormat(mod, null, size, m);
    const p = penaltyScore(mod, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = m;
    }
    applyMask(mod, fn, size, m); // revert
  }
  applyMask(mod, fn, size, bestMask);
  drawFormat(mod, null, size, bestMask);

  return mod.map((row) => Array.from(row));
}

function escapeAttr(val) {
  return String(val ?? "").replace(/[&"<]/g, (ch) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;" }[ch]));
}

/**
 * Render `text` as a crisp, scannable standalone SVG QR Code string.
 */
export function qrSvg(text, { size = 220, fg = "#1F1E1B", bg = "#FFFFFF", quiet = 4 } = {}) {
  const matrix = qrMatrix(text);
  const n = matrix.length;
  const q = Math.max(0, Math.floor(Number(quiet) || 0));
  const total = n + q * 2;
  const px = Math.max(48, Math.round(Number(size) || 220));

  // Merge consecutive horizontal dark modules into compact path runs for crisp, zero-seam rendering.
  const parts = [];
  for (let r = 0; r < n; r++) {
    const row = matrix[r];
    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c++;
        continue;
      }
      let run = 1;
      while (c + run < n && row[c + run]) run++;
      parts.push(`M${c + q},${r + q}h${run}v1h-${run}z`);
      c += run;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code">`
    + `<rect width="${total}" height="${total}" fill="${escapeAttr(bg)}"/>`
    + `<path fill="${escapeAttr(fg)}" d="${parts.join("")}"/>`
    + `</svg>`;
}
