// Explain mode: start a session on a page, take turns, finish with a summary.
import express from "express";
import { startSession, getActiveSession, explainTurn, finishSession, ExplainError, sessionProgress } from "../lib/explain.js";
import { checkTurnInput } from "../tutor.js";
import { killSwitchBlock, courseIdOfPage } from "../lib/telemetry.js";

export function explainRouter({ storage, llm, pool, logger = console, config }) {
  const r = express.Router();
  const deps = { storage, llm, pool, logger, config };
  const json = express.json({ limit: "20mb" });

  const fail = (res, err) => {
    if (err instanceof ExplainError || err?.status) return res.status(err.status || 400).json({ error: err.message, meta: err.meta || null });
    logger.error?.("[explain] unexpected error:", err);
    res.status(500).json({ error: "The server failed while handling the request. Check the server log and send again.", meta: null });
  };

  r.post("/api/explain/sessions", json, (req, res) => {
    try {
      const session = startSession(deps, { pageId: req.body?.pageId, topicId: req.body?.topicId ?? null, topicText: req.body?.topicText });
      res.status(201).json({ session: { id: session.id, topicText: session.topicText, topicId: session.topicId, status: session.status } });
    } catch (err) {
      fail(res, err);
    }
  });

  r.get("/api/explain/sessions", (req, res) => {
    const s = typeof req.query.pageId === "string" ? getActiveSession(storage.db, req.query.pageId) : null;
    res.json({ session: s && { id: s.id, topicText: s.topicText, topicId: s.topicId, status: s.status, turns: s.state.turns, progress: sessionProgress(s.state) } });
  });

  r.post("/api/explain", json, async (req, res) => {
    const blocked = killSwitchBlock(storage, courseIdOfPage(storage.db, req.body?.pageId));
    if (blocked) return res.status(503).json(blocked);
    const problem = checkTurnInput({ ...req.body, regionImage: null });
    if (problem) return res.status(400).json({ error: problem, meta: null });
    try {
      res.json(await explainTurn(deps, { pageId: req.body.pageId, text: req.body.text, inkImage: req.body.inkImage ?? null }));
    } catch (err) {
      fail(res, err);
    }
  });

  r.post("/api/explain/:sessionId/finish", async (req, res) => {
    try {
      res.json(await finishSession(deps, req.params.sessionId));
    } catch (err) {
      fail(res, err);
    }
  });

  return r;
}
