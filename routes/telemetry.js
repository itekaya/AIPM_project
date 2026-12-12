// Telemetry & Professor/TA Governance routes:
// POST /api/telemetry/flag, GET /api/telemetry/summary,
// GET /api/admin/flags, POST /api/admin/flags/:id/resolve, POST /api/admin/killswitch.
import express from "express";
import {
  flagTelemetry,
  telemetrySummary,
  listAdminFlags,
  resolveAdminFlag,
  setKillSwitch,
  getKillSwitch
} from "../lib/telemetry.js";

export function telemetryRouter({ storage, logger = console }) {
  const r = express.Router();

  r.post("/api/telemetry/flag", express.json({ limit: "10kb" }), (req, res) => {
    const { callId, turnId, reason, note } = req.body || {};
    if (callId == null && !turnId) {
      return res.status(400).json({ error: "Provide callId or turnId to flag a hint." });
    }
    const out = flagTelemetry(storage, { callId, turnId, reason, note }, logger);
    if (out.notFound) return res.status(404).json({ error: "That tutor response could not be found." });
    res.json(out);
  });

  r.get("/api/telemetry/summary", (req, res) => {
    const since = Number(req.query.since);
    const includeInternal = req.query.includeInternal === "1" || req.query.includeInternal === "true";
    const courseId = typeof req.query.courseId === "string" ? req.query.courseId : null;
    res.json(telemetrySummary(storage, {
      since: Number.isFinite(since) && since > 0 ? since : 0,
      includeInternal,
      courseId
    }));
  });

  // Professor / TA Flag Queue + Hotspots + Kill Switch status (optionally scoped by ?courseId=<id>)
  r.get("/api/admin/flags", (req, res) => {
    const includeResolved = req.query.includeResolved !== "0" && req.query.includeResolved !== "false";
    const limit = Number(req.query.limit) || 100;
    const courseId = typeof req.query.courseId === "string" ? req.query.courseId : null;
    res.json(listAdminFlags(storage, { includeResolved, limit, courseId }));
  });

  r.post("/api/admin/flags/:id/resolve", express.json({ limit: "4kb" }), (req, res) => {
    const resolved = req.body?.resolved !== undefined ? Boolean(req.body.resolved) : true;
    const out = resolveAdminFlag(storage, req.params.id, { resolved }, logger);
    if (out.notFound) return res.status(404).json({ error: "Flagged response not found." });
    res.json(out);
  });

  // ?courseId=<id> returns the effective state for that course (global wins when enabled).
  r.get("/api/admin/killswitch", (req, res) => {
    const courseId = typeof req.query.courseId === "string" ? req.query.courseId : null;
    res.json(getKillSwitch(storage, { courseId }));
  });

  r.post("/api/admin/killswitch", express.json({ limit: "8kb" }), (req, res) => {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ error: 'Field "enabled" must be a boolean.' });
    }
    const state = setKillSwitch(storage, {
      enabled: req.body.enabled,
      reason: req.body.reason || "",
      courseId: typeof req.body.courseId === "string" ? req.body.courseId : null
    }, logger);
    res.json(state);
  });

  return r;
}
