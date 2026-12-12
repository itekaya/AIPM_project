// Study Plan routes:
// GET /api/courses/:id/study-plan
// POST /api/courses/:id/study-plan/generate
// PATCH /api/courses/:id/study-plan            { examDate, regenerate? }
// PATCH /api/courses/:id/study-plan/:itemId
import express from "express";
import { getStudyPlan, generateStudyPlan, toggleStudyPlanItem, setCourseMeta, normalizeExamDate } from "../lib/studyPlan.js";
import { getCourse } from "../lib/courses.js";

export function studyPlanRouter({ storage }) {
  const { db } = storage;
  const r = express.Router();

  r.get("/api/courses/:id/study-plan", (req, res) => {
    const plan = getStudyPlan(db, req.params.id);
    if (!plan) return res.status(404).json({ error: "Course not found." });
    res.json(plan);
  });

  r.post("/api/courses/:id/study-plan/generate", express.json({ limit: "32kb" }), (req, res) => {
    const opts = {};
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, "examDate")) {
      opts.examDate = req.body.examDate;
    }
    const plan = generateStudyPlan(db, req.params.id, opts);
    if (!plan) return res.status(404).json({ error: "Course not found." });
    res.json(plan);
  });

  // Saves the exam date without regenerating the plan (pass regenerate: true to rebuild the items).
  r.patch("/api/courses/:id/study-plan", express.json({ limit: "8kb" }), (req, res) => {
    if (!getCourse(db, req.params.id)) return res.status(404).json({ error: "Course not found." });
    if (!req.body || !Object.prototype.hasOwnProperty.call(req.body, "examDate")) {
      return res.status(400).json({ error: 'Field "examDate" is required (YYYY-MM-DD or null).' });
    }
    const raw = req.body.examDate;
    if (raw !== null && raw !== "" && normalizeExamDate(raw) === null) {
      return res.status(400).json({ error: "That exam date is not a valid date." });
    }
    setCourseMeta(db, req.params.id, { examDate: raw });
    const plan = req.body.regenerate === true
      ? generateStudyPlan(db, req.params.id, { examDate: raw })
      : getStudyPlan(db, req.params.id);
    res.json(plan);
  });

  r.patch("/api/courses/:id/study-plan/:itemId", express.json({ limit: "8kb" }), (req, res) => {
    if (typeof req.body?.completed !== "boolean") {
      return res.status(400).json({ error: 'Field "completed" must be a boolean.' });
    }
    const out = toggleStudyPlanItem(db, req.params.id, req.params.itemId, { completed: req.body.completed });
    if (!out) return res.status(404).json({ error: "Study plan item not found." });
    res.json(out);
  });

  return r;
}
