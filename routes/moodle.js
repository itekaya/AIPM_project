// Moodle sync routes: POST /api/moodle/import and GET /api/courses/:id/moodle-weeks.
import express from "express";
import { importMoodleCourse } from "../lib/moodle.js";
import { listMoodleWeeks } from "../lib/studyPlan.js";
import { getCourse } from "../lib/courses.js";

const ALLOWED_MOODLE_ORIGIN = /^(?:chrome-extension:\/\/[a-z0-9_-]+|https:\/\/moodle\.epfl\.ch|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)$/i;

export function moodleCors(req, res, next) {
  const origin = req.get("origin");
  if (origin && ALLOWED_MOODLE_ORIGIN.test(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, X-Access-Code");
    res.set("Vary", "Origin");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
}

export function moodleRouter({ storage, requireCode = (req, res, next) => next() }) {
  const { db } = storage;
  const r = express.Router();

  r.options("/api/moodle/import", moodleCors);
  r.post("/api/moodle/import", moodleCors, requireCode, express.json({ limit: "4mb" }), (req, res) => {
    const out = importMoodleCourse(db, req.body || {});
    if (!out.ok) return res.status(400).json({ error: out.error });
    res.json({
      course: out.course,
      weeksCount: out.weeksCount,
      itemsCount: out.itemsCount,
      documentsCount: out.documentsCount,
      studyPlan: out.studyPlan
    });
  });

  r.get("/api/courses/:id/moodle-weeks", requireCode, (req, res) => {
    if (!getCourse(db, req.params.id)) return res.status(404).json({ error: "Course not found." });
    res.json({ weeks: listMoodleWeeks(db, req.params.id) });
  });

  return r;
}
