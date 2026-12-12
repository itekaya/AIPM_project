// Flashcards: review summary, due queue, list/edit, generation, review and spoken-answer grading.
import express from "express";
import { getCourse } from "../lib/courses.js";
import { getCourseMap } from "../lib/knowledge/courseMap.js";
import * as cards from "../lib/cards.js";
import trainPrompt from "../prompts/train_grade.js";
import { killSwitchBlock } from "../lib/telemetry.js";

export function cardsRouter({ storage, runner, llm, config }) {
  const { db } = storage;
  const r = express.Router();
  const json = express.json({ limit: "50kb" });   // per route: this router sees every request, and other routers need raw bodies
  const cfg = () => ({ newPerDay: config.cards?.newPerDay ?? 20, retention: config.cards?.retention ?? 0.9, maxIntervalDays: config.cards?.maxIntervalDays ?? 365 });
  const bad = (res, error, status = 400) => res.status(status).json({ error });
  const notFound = (res, what) => bad(res, `${what} not found. Reload and try again.`, 404);

  r.get("/api/review/summary", (req, res) => {
    res.json({ courses: cards.dueSummary(db, Date.now(), { newPerDay: cfg().newPerDay }) });
  });

  r.get("/api/courses/:id/cards/due", (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return notFound(res, "Course");
    res.json({ course: { id: course.id, title: course.title }, ...cards.dueQueue(db, course.id, Date.now(), { newPerDay: cfg().newPerDay }) });
  });

  r.get("/api/courses/:id/cards", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    res.json({ cards: cards.listCards(db, req.params.id, { topicId: req.query.topicId || undefined }) });
  });

  r.post("/api/courses/:id/cards/generate", json, (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return notFound(res, "Course");
    const fromMistakes = Boolean(req.body?.fromMistakes);
    const topicIds = Array.isArray(req.body?.topicIds) && req.body.topicIds.length ? req.body.topicIds.map(String) : null;
    if (!fromMistakes && !getCourseMap(db, course.id)) return bad(res, "Build the course knowledge first: upload material and wait for the course map.");
    const jobId = runner.enqueue("cards_generate", {
      courseId: course.id,
      payload: { topicIds, fromMistakes, dedupeKey: `${fromMistakes ? "m" : "t"}:${(topicIds || []).join(",")}` }
    });
    res.status(202).json({ jobId });
  });

  r.patch("/api/cards/:id", json, (req, res) => {
    const b = req.body || {};
    for (const k of ["front", "back"]) if (b[k] !== undefined && (typeof b[k] !== "string" || !b[k].trim())) return bad(res, `The ${k} of a card cannot be empty.`);
    const c = cards.updateCard(db, req.params.id, { front: b.front?.trim(), back: b.back?.trim(), suspended: b.suspended });
    if (!c) return notFound(res, "Card");
    res.json({ card: c });
  });

  r.delete("/api/cards/:id", (req, res) => {
    if (!cards.deleteCard(db, req.params.id)) return notFound(res, "Card");
    res.json({ ok: true });
  });

  r.post("/api/cards/:id/review", json, (req, res) => {
    const { retention, maxIntervalDays } = cfg();
    if (req.query.preview === "1") {
      const outcomes = cards.previewCard(db, req.params.id, Date.now(), { retention, maxIntervalDays });
      return outcomes ? res.json({ outcomes }) : notFound(res, "Card");
    }
    const rating = Number(req.body?.rating);
    if (![1, 2, 3, 4].includes(rating)) return bad(res, "The rating must be 1, 2, 3 or 4.");
    const mode = req.body?.mode === "train" ? "train" : "cards";
    const card = cards.reviewCard(db, req.params.id, rating, { mode, answer: req.body?.answer, retention, maxIntervalDays });
    if (!card) return notFound(res, "Card");
    res.json({ card });
  });

  r.post("/api/train/grade", json, async (req, res) => {
    const card = cards.getCard(db, String(req.body?.cardId || ""));
    if (!card) return notFound(res, "Card");
    const answer = String(req.body?.answer || "").trim().slice(0, 1000);
    if (!answer) return res.json({ verdict: "wrong", rating: 1, feedback: card.back });
    const blocked = killSwitchBlock({ db }, card.courseId);
    if (blocked) return res.status(503).json(blocked);
    try {
      const { value } = await llm.callJson(trainPrompt, { front: card.front, back: card.back, answer, language: card.language }, { courseId: card.courseId, cache: false });
      res.json(value);
    } catch (err) {
      bad(res, err.status ? err.message : "The answer could not be graded. Rate yourself instead.", err.status || 500);
    }
  });

  return r;
}
