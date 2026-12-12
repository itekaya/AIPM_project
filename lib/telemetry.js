// Zero-PII telemetry sink (append-only data/telemetry.jsonl), wrong-hint flagging,
// Professor/TA flag queue, emergency kill switch, and live summary metrics.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { tokenize } from "./search/text.js";

const VALID_REASONS = new Set(["wrong_math", "leaked_answer", "confusing", "bad_ocr", "other"]);
const KILL_SWITCH_KEY = "kill_switch";

export function normalizeFlagReason(reason) {
  if (typeof reason !== "string" || !reason.trim()) return "other";
  const slug = reason.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (VALID_REASONS.has(slug)) return slug;
  if (slug.includes("math") || slug.includes("calc")) return "wrong_math";
  if (slug.includes("leak") || slug.includes("spoiler") || slug.includes("answer")) return "leaked_answer";
  if (slug.includes("confus") || slug.includes("unclear")) return "confusing";
  if (slug.includes("ocr") || slug.includes("read") || slug.includes("handwrit")) return "bad_ocr";
  return "other";
}

// Appends one zero-PII JSON line into <dataDir>/telemetry.jsonl (gitignored in data/).
export function appendTelemetryJsonl(storage, entry, logger = null) {
  if (!storage?.dataDir) return;
  try {
    const file = path.join(storage.dataDir, "telemetry.jsonl");
    const safe = { ts: Date.now(), ...entry };
    appendFileSync(file, `${JSON.stringify(safe)}\n`, "utf8");
  } catch (err) {
    logger?.error?.("[telemetry] could not append telemetry.jsonl:", err?.message);
  }
}

// ---------- Emergency Kill Switch (persisted in SQLite admin_settings) ----------

function readKillSwitchRow(storage, key) {
  const fallback = { enabled: false, reason: "", updatedAt: null };
  if (!storage?.db) return fallback;
  try {
    const row = storage.db.prepare("SELECT value_json, updated_at FROM admin_settings WHERE key = ?").get(key);
    if (!row) return fallback;
    const parsed = JSON.parse(row.value_json);
    return {
      enabled: Boolean(parsed?.enabled),
      reason: typeof parsed?.reason === "string" ? parsed.reason : "",
      updatedAt: row.updated_at ?? parsed?.updatedAt ?? null
    };
  } catch {
    return fallback;
  }
}

// Global switch (key "kill_switch") always wins when enabled; otherwise a course may have its own
// override under "kill_switch:<courseId>". Without a courseId the shape stays exactly
// { enabled, reason, updatedAt } (backward compatible with the original global-only switch).
export function getKillSwitch(storage, { courseId = null } = {}) {
  const global = readKillSwitchRow(storage, KILL_SWITCH_KEY);
  const cid = normalizeCourseId(courseId);
  if (!cid) return global;
  if (global.enabled) return { ...global, scope: "global", courseId: cid };
  const course = readKillSwitchRow(storage, `${KILL_SWITCH_KEY}:${cid}`);
  return { ...course, scope: course.enabled ? "course" : "none", courseId: cid };
}

export function setKillSwitch(storage, { enabled, reason = "", courseId = null } = {}, logger = null) {
  const now = Date.now();
  const cid = normalizeCourseId(courseId);
  const state = {
    enabled: Boolean(enabled),
    reason: typeof reason === "string" ? reason.trim().slice(0, 300) : "",
    updatedAt: now
  };
  storage.db.prepare(
    `INSERT INTO admin_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(cid ? `${KILL_SWITCH_KEY}:${cid}` : KILL_SWITCH_KEY, JSON.stringify(state), now);

  appendTelemetryJsonl(storage, {
    event: "kill_switch",
    enabled: state.enabled,
    reason: state.reason,
    scope: cid ? "course" : "global"
  }, logger);

  return cid ? { ...state, courseId: cid, scope: "course" } : state;
}

// The exact 503 body every AI route returns while paused, or null when the tutor may answer.
export function killSwitchBlock(storage, courseId = null) {
  const ks = getKillSwitch(storage, { courseId });
  if (!ks.enabled) return null;
  return { error: "Tutor temporarily paused by course staff", code: "KILL_SWITCH_ACTIVE", reason: ks.reason || "" };
}

// The course of a page (null when unknown), so AI routes can honour per-course switches.
export function courseIdOfPage(db, pageId) {
  if (typeof pageId !== "string" || !pageId) return null;
  try {
    const row = db.prepare("SELECT n.course_id FROM pages p JOIN notebooks n ON n.id = p.notebook_id WHERE p.id = ?").get(pageId);
    return row?.course_id || null;
  } catch {
    return null;
  }
}

// ---------- Flagging & Professor/TA Flag Queue ----------

// Flags an llm_calls row (resolved directly by callId or via turns.call_id using turnId).
export function flagTelemetry(storage, { callId = null, turnId = null, reason = "other", note = "" } = {}, logger = null) {
  const { db } = storage;
  let resolvedCallId = Number.isInteger(Number(callId)) && Number(callId) > 0 ? Number(callId) : null;
  let resolvedTurnId = typeof turnId === "string" && turnId.trim() ? turnId.trim().slice(0, 64) : null;

  if (!resolvedCallId && resolvedTurnId) {
    const turn = db.prepare("SELECT call_id FROM turns WHERE id = ?").get(resolvedTurnId);
    if (turn?.call_id) resolvedCallId = Number(turn.call_id);
  }
  if (!resolvedCallId) return { notFound: true };

  const existing = db.prepare("SELECT id, is_internal FROM llm_calls WHERE id = ?").get(resolvedCallId);
  if (!existing) return { notFound: true };

  if (!resolvedTurnId) {
    const t = db.prepare("SELECT id FROM turns WHERE call_id = ? ORDER BY created_at DESC LIMIT 1").get(resolvedCallId);
    if (t?.id) resolvedTurnId = t.id;
  }

  const cleanReason = normalizeFlagReason(reason);
  const cleanNote = typeof note === "string" ? note.trim().slice(0, 500) : "";
  const now = Date.now();
  db.prepare(
    "UPDATE llm_calls SET flagged = 1, flag_reason = ?, flag_note = ?, flagged_at = ?, flag_resolved = 0, flag_resolved_at = NULL WHERE id = ?"
  ).run(cleanReason, cleanNote || null, now, resolvedCallId);

  appendTelemetryJsonl(storage, {
    event: "flag",
    callId: resolvedCallId,
    turnId: resolvedTurnId,
    reason: cleanReason,
    isInternal: Boolean(existing.is_internal)
  }, logger);

  return { ok: true, callId: resolvedCallId, turnId: resolvedTurnId, flagged: true, reason: cleanReason };
}

export function resolveAdminFlag(storage, id, { resolved = true } = {}, logger = null) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return { notFound: true };
  const row = storage.db.prepare("SELECT id FROM llm_calls WHERE id = ? AND flagged = 1").get(numId);
  if (!row) return { notFound: true };
  const now = Date.now();
  storage.db.prepare("UPDATE llm_calls SET flag_resolved = ?, flag_resolved_at = ? WHERE id = ?")
    .run(resolved ? 1 : 0, resolved ? now : null, numId);

  appendTelemetryJsonl(storage, {
    event: "flag_resolved",
    callId: numId,
    resolved: Boolean(resolved)
  }, logger);

  return { ok: true, id: numId, resolved: Boolean(resolved) };
}

function normalizeCourseId(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.toLowerCase() === "all") return null;
  return s.slice(0, 80);
}

// Word-boundary text preview that avoids harshly cutting mid-word.
export function previewText(text, max = 280) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const safe = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${safe.replace(/[,;:\-–—\s]+$/, "")}…`;
}

function buildHotspots(db, flags, { courseId = null } = {}) {
  const scopedCourseId = normalizeCourseId(courseId);
  const masteryRows = scopedCourseId
    ? db.prepare(
        `SELECT tm.course_id, tm.topic_name, tm.score, tm.evidence, c.title AS course_title
         FROM topic_mastery tm LEFT JOIN courses c ON c.id = tm.course_id
         WHERE tm.course_id = ?
         ORDER BY tm.score ASC, tm.evidence DESC`
      ).all(scopedCourseId)
    : db.prepare(
        `SELECT tm.course_id, tm.topic_name, tm.score, tm.evidence, c.title AS course_title
         FROM topic_mastery tm LEFT JOIN courses c ON c.id = tm.course_id
         ORDER BY tm.score ASC, tm.evidence DESC`
      ).all();

  const map = new Map();
  for (const m of masteryRows) {
    const key = m.topic_name.trim().toLowerCase();
    const cur = map.get(key);
    if (!cur || m.score < cur.weakScore) {
      map.set(key, {
        topic: m.topic_name,
        courseId: m.course_id,
        tokens: tokenize(m.topic_name),
        flagCount: cur?.flagCount || 0,
        weakScore: Number(m.score.toFixed(3))
      });
    }
  }

  for (const f of flags) {
    const hay = tokenize(`${f.promptText} ${f.replyPreview}`);
    let matched = false;
    for (const h of map.values()) {
      if (f.courseId && h.courseId && f.courseId !== h.courseId) continue;
      if (h.tokens.length && h.tokens.some((tok) => hay.includes(tok))) {
        h.flagCount += 1;
        matched = true;
        break;
      }
    }
    if (!matched) {
      const label = f.courseTitle ? `${f.courseTitle} (${f.reason})` : f.reason;
      const key = label.toLowerCase();
      const cur = map.get(key) || { topic: label, courseId: f.courseId, tokens: [], flagCount: 0, weakScore: null };
      cur.flagCount += 1;
      if (cur.weakScore === null) cur.weakScore = Number(Math.max(0.1, 1 - cur.flagCount * 0.2).toFixed(2));
      else cur.weakScore = Number(Math.max(0.1, Math.min(cur.weakScore, 1 - cur.flagCount * 0.2)).toFixed(2));
      map.set(key, cur);
    }
  }

  return [...map.values()]
    .filter((h) => h.flagCount > 0 || (h.weakScore !== null && h.weakScore < 0.6))
    .sort((a, b) => b.flagCount - a.flagCount || (a.weakScore ?? 1) - (b.weakScore ?? 1))
    .slice(0, 12)
    .map(({ topic, flagCount, weakScore }) => ({ topic, flagCount, weakScore }));
}

export function listAdminFlags(storage, { includeResolved = true, limit = 100, courseId = null } = {}) {
  const { db } = storage;
  const scopedCourseId = normalizeCourseId(courseId);
  const where = ["c.flagged = 1"];
  const args = [];
  if (!includeResolved) where.push("COALESCE(c.flag_resolved, 0) = 0");
  if (scopedCourseId) {
    where.push("c.course_id = ?");
    args.push(scopedCourseId);
  }
  args.push(Math.max(1, Math.min(500, Number(limit) || 100)));

  const rows = db.prepare(
    `SELECT
       c.id, c.at, c.flagged_at, c.flag_reason, c.flag_note, c.flag_resolved, c.flag_resolved_at,
       c.course_id, c.turn_stage, c.hint_level, c.model,
       co.title AS course_title,
       (SELECT t.student FROM turns t WHERE t.call_id = c.id ORDER BY t.created_at DESC LIMIT 1) AS student_text,
       (SELECT t.tutor FROM turns t WHERE t.call_id = c.id ORDER BY t.created_at DESC LIMIT 1) AS tutor_text
     FROM llm_calls c
     LEFT JOIN courses co ON co.id = c.course_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(c.flag_resolved, 0) ASC, COALESCE(c.flagged_at, c.at) DESC
     LIMIT ?`
  ).all(...args);

  const flags = rows.map((r) => ({
    id: r.id,
    callId: r.id,
    reason: r.flag_reason || "other",
    note: r.flag_note || "",
    createdAt: r.flagged_at || r.at,
    resolved: Boolean(r.flag_resolved),
    resolvedAt: r.flag_resolved_at || null,
    promptText: previewText(r.student_text, 280),
    replyPreview: previewText(r.tutor_text, 280),
    courseId: r.course_id || null,
    courseTitle: r.course_title || null,
    turnStage: r.turn_stage || null,
    hintLevel: r.hint_level ?? null,
    model: r.model || null
  }));

  const fullSummary = telemetrySummary(storage, { courseId: scopedCourseId });
  const hotspots = buildHotspots(db, flags, { courseId: scopedCourseId });
  return {
    courseId: scopedCourseId,
    killSwitch: getKillSwitch(storage, { courseId: scopedCourseId }),
    flags,
    hotspots,
    summary: {
      turns: fullSummary.turns,
      flagRate: fullSummary.flagRate,
      p50LatencyMs: fullSummary.p50LatencyMs,
      p95LatencyMs: fullSummary.p95LatencyMs,
      avgCostChf: fullSummary.avgCostChf,
      flaggedCount: fullSummary.flaggedCount,
      unresolvedCount: flags.filter((f) => !f.resolved).length
    }
  };
}

export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round(v, digits = 6) {
  if (!Number.isFinite(v)) return 0;
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

// Summarizes live tutor telemetry. Excludes internal eval/dev traffic (is_internal = 1) by default.
export function telemetrySummary(storage, { since = 0, includeInternal = false, courseId = null } = {}) {
  const scopedCourseId = normalizeCourseId(courseId);
  const where = ["feature = 'tutor'", "ok = 1", "cached = 0", "at >= ?"];
  const args = [since];
  if (!includeInternal) where.push("COALESCE(is_internal, 0) = 0");
  if (scopedCourseId) {
    where.push("course_id = ?");
    args.push(scopedCourseId);
  }

  const rows = storage.db.prepare(
    `SELECT ms, ttft_ms, estimated_cost_chf, hint_level, turn_stage, input_mode, flagged
     FROM llm_calls WHERE ${where.join(" AND ")} ORDER BY at ASC`
  ).all(...args);

  const latencies = rows.map((r) => Number(r.ms) || 0).sort((a, b) => a - b);
  const ttfts = rows.map((r) => r.ttft_ms).filter((v) => typeof v === "number" && Number.isFinite(v));
  const costs = rows.map((r) => r.estimated_cost_chf).filter((v) => typeof v === "number" && Number.isFinite(v));
  const flaggedCount = rows.filter((r) => Boolean(r.flagged)).length;
  const totalCost = costs.reduce((s, v) => s + v, 0);

  const byInputMode = {};
  for (const mode of ["laptop", "photo", "stylus"]) {
    const subset = rows.filter((r) => (r.input_mode || "laptop") === mode);
    const subLat = subset.map((r) => Number(r.ms) || 0).sort((a, b) => a - b);
    const subCosts = subset.map((r) => r.estimated_cost_chf).filter((v) => typeof v === "number" && Number.isFinite(v));
    byInputMode[mode] = {
      turns: subset.length,
      p95LatencyMs: Math.round(percentile(subLat, 95)),
      avgCostChf: subCosts.length ? round(subCosts.reduce((s, v) => s + v, 0) / subCosts.length, 6) : 0,
      flaggedCount: subset.filter((r) => Boolean(r.flagged)).length
    };
  }

  const byTurnStage = {};
  for (const r of rows) {
    const st = r.turn_stage || "unknown";
    byTurnStage[st] = (byTurnStage[st] || 0) + 1;
  }

  return {
    turns: rows.length,
    p50LatencyMs: Math.round(percentile(latencies, 50)),
    p95LatencyMs: Math.round(percentile(latencies, 95)),
    avgTtftMs: ttfts.length ? Math.round(ttfts.reduce((s, v) => s + v, 0) / ttfts.length) : 0,
    avgCostChf: costs.length ? round(totalCost / costs.length, 6) : 0,
    totalCostChf: round(totalCost, 6),
    flaggedCount,
    flagRate: rows.length ? round(flaggedCount / rows.length, 4) : 0,
    byInputMode,
    byTurnStage
  };
}
