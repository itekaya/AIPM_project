// Check my work: POST /api/review.
import express from "express";
import { reviewWork, ReviewError } from "../lib/review/review.js";
import { killSwitchBlock, courseIdOfPage } from "../lib/telemetry.js";

export function reviewRouter({ storage, llm, pool, logger = console, config, limit = (req, res, next) => next() }) {
  const r = express.Router();
  const deps = { storage, llm, pool, logger, config };

  r.post("/api/review", limit, express.json({ limit: "20mb" }), async (req, res) => {
    const blocked = killSwitchBlock(storage, courseIdOfPage(storage.db, req.body?.pageId));
    if (blocked) return res.status(503).json(blocked);
    try {
      res.json(await reviewWork(deps, { pageId: req.body?.pageId, lines: req.body?.lines, text: req.body?.text }));
    } catch (err) {
      if (err instanceof ReviewError || err?.status) return res.status(err.status || 400).json({ error: err.message, meta: err.meta || null });
      logger.error?.("[review] unexpected error:", err);
      res.status(500).json({ error: "The server failed while checking the work. Check the server log and try again.", meta: null });
    }
  });

  return r;
}
