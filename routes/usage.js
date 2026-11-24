// Token and cost summary for the Usage view: GET /api/usage?since=<ms>&courseId=<id>.
import express from "express";
import { usageReport } from "../lib/llm.js";

export function usageRouter({ storage, config }) {
  const r = express.Router();

  r.get("/api/usage", (req, res) => {
    const since = Number(req.query.since);
    const courseId = typeof req.query.courseId === "string" && req.query.courseId ? req.query.courseId : null;
    res.json(usageReport(storage, { since: Number.isFinite(since) && since > 0 ? since : 0, courseId, pricing: config.pricing || {} }));
  });

  return r;
}
