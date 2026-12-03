// Telemetry routes: POST /api/telemetry/flag and GET /api/telemetry/summary.
import express from "express";
import { flagTelemetry, telemetrySummary } from "../lib/telemetry.js";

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
    res.json(telemetrySummary(storage, {
      since: Number.isFinite(since) && since > 0 ? since : 0,
      includeInternal
    }));
  });

  return r;
}
