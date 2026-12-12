// Study Plan routes:
// GET /api/courses/:id/study-plan
// POST /api/courses/:id/study-plan/generate
// PATCH /api/courses/:id/study-plan/:itemId
import express from "express";
import { getStudyPlan, generateStudyPlan, toggleStudyPlanItem } from "../lib/studyPlan.js";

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
