// Ephemeral single-page companion pairing tokens (iPad QR pairing) and LAN IP discovery.
import { randomBytes, timingSafeEqual } from "node:crypto";
import os from "node:os";

function isPrivate172(ip) {
  const m = /^172\.(\d+)\./.exec(ip);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 16 && second <= 31;
}

function lanPriority(ifaceName, ip) {
  const name = String(ifaceName || "").toLowerCase();
  const isEn0 = name === "en0";
  const isWifiLike = isEn0 || /^(?:en\d+|wlan\d*|wi-?fi|eth\d+)$/.test(name);
  const is192 = ip.startsWith("192.168.");
  const is172 = isPrivate172(ip);
  const is10 = ip.startsWith("10.");
  const isPrivate = is192 || is172 || is10;

  if (isEn0 && isPrivate) return 0;
  if (isWifiLike && is192) return 1;
  if (is192) return 2;
  if (isWifiLike && (is172 || is10)) return 3;
  if (is172 || is10) return 4;
  return 5;
}

// Finds non-internal IPv4 LAN addresses, preferring en0 and RFC1918 private subnets (192.168.*, 172.16-31.*, 10.*).
export function getLanIps(networkInterfaces = os.networkInterfaces) {
  let ifaces;
  try {
    ifaces = networkInterfaces();
  } catch {
    return [];
  }
  const found = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const info of list || []) {
      const isV4 = info && (info.family === "IPv4" || info.family === 4);
      if (!isV4 || info.internal) continue;
      const ip = String(info.address || "").trim();
      if (!ip || ip.startsWith("169.254.") || ip === "0.0.0.0") continue;
      found.push({ ip, prio: lanPriority(name, ip), name });
    }
  }
  found.sort((a, b) => a.prio - b.prio || a.name.localeCompare(b.name) || a.ip.localeCompare(b.ip));
  return [...new Set(found.map((x) => x.ip))];
}

function safeEqualString(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// Manages short-lived, single-page-scoped companion tokens for iPad pairing.
export function createCompanionManager({ ttlMs = 12 * 3600 * 1000, now = () => Date.now() } = {}) {
  const tokens = new Map();

  function prune() {
    const t = now();
    for (const [key, entry] of tokens) {
      if (t >= entry.expiresAt) tokens.delete(key);
    }
  }

  function issue({ pageId, courseId }) {
    if (!pageId || typeof pageId !== "string") throw new Error("pageId is required");
    prune();
    const token = randomBytes(32).toString("base64url");
    const createdAt = now();
    const expiresAt = createdAt + ttlMs;
    const entry = { token, pageId, courseId: courseId || null, createdAt, expiresAt };
    tokens.set(token, entry);
    return { token, pageId: entry.pageId, courseId: entry.courseId, expiresAt: entry.expiresAt };
  }

  function verify(candidate) {
    if (typeof candidate !== "string" || candidate.length < 16 || candidate.length > 128) return null;
    prune();
    const t = now();
    let matched = null;
    for (const entry of tokens.values()) {
      if (safeEqualString(candidate, entry.token)) {
        matched = entry;
      }
    }
    if (!matched || t >= matched.expiresAt) return null;
    return { pageId: matched.pageId, courseId: matched.courseId, expiresAt: matched.expiresAt };
  }

  function revokeForPage(pageId) {
    let removed = 0;
    for (const [key, entry] of tokens) {
      if (entry.pageId === pageId) {
        tokens.delete(key);
        removed++;
      }
    }
    return removed;
  }

  function countForPage(pageId) {
    prune();
    let count = 0;
    for (const entry of tokens.values()) {
      if (entry.pageId === pageId) count++;
    }
    return count;
  }

  function clear() {
    tokens.clear();
  }

  return { issue, verify, revokeForPage, countForPage, clear };
}
