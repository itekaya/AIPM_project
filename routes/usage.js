// Token and cost summary for the Usage view: GET /api/usage?since=<ms>&courseId=<id>.
import express from "express";
import { usageReport } from "../lib/llm.js";

// usageReport prices in USD ({inputPerMillion, outputPerMillion}). When config.pricing is empty, the
// live CHF table (config.pricingChfPer1M, which the telemetry already uses) is converted back to USD
// so the Usage view no longer reports every paid model as "free/unknown".
export function usagePricing(config = {}) {
  if (config.pricing && Object.keys(config.pricing).length) return config.pricing;
  const rate = Number(config.usdToChf) || 0.88;
  const out = {};
  for (const [model, p] of Object.entries(config.pricingChfPer1M || {})) {
    out[model] = { inputPerMillion: (p.input ?? p.inputPerMillion ?? 0) / rate, outputPerMillion: (p.output ?? p.outputPerMillion ?? 0) / rate };
  }
  return out;
}

export function usageRouter({ storage, config }) {
  const r = express.Router();
  const pricing = usagePricing(config);

  r.get("/api/usage", (req, res) => {
    const since = Number(req.query.since);
    const courseId = typeof req.query.courseId === "string" && req.query.courseId ? req.query.courseId : null;
    res.json(usageReport(storage, { since: Number.isFinite(since) && since > 0 ? since : 0, courseId, pricing }));
  });

  return r;
}
