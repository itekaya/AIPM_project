// Zero-PII telemetry sink (append-only data/telemetry.jsonl), wrong-hint flagging, and live summary metrics.
import { appendFileSync } from "node:fs";
import path from "node:path";

const VALID_REASONS = new Set(["wrong_math", "leaked_answer", "confusing", "bad_ocr", "other"]);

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
  db.prepare("UPDATE llm_calls SET flagged = 1, flag_reason = ?, flag_note = ? WHERE id = ?")
    .run(cleanReason, cleanNote || null, resolvedCallId);

  appendTelemetryJsonl(storage, {
    event: "flag",
    callId: resolvedCallId,
    turnId: resolvedTurnId,
    reason: cleanReason,
    isInternal: Boolean(existing.is_internal)
  }, logger);

  return { ok: true, callId: resolvedCallId, turnId: resolvedTurnId, flagged: true, reason: cleanReason };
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
export function telemetrySummary(storage, { since = 0, includeInternal = false } = {}) {
  const where = ["feature = 'tutor'", "ok = 1", "cached = 0", "at >= ?"];
  const args = [since];
  if (!includeInternal) where.push("COALESCE(is_internal, 0) = 0");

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
