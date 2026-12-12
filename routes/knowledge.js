// Course knowledge: start consolidation, read the course map and lecture notes, search chunks.
import express from "express";
import * as docs from "../lib/documents.js";
import { getCourse } from "../lib/courses.js";
import { getCourseMap } from "../lib/knowledge/courseMap.js";
import { getLectureNotes, lectureMarkdown } from "../lib/knowledge/lectures.js";
import { retrieve } from "../lib/search/retrieve.js";

const LEVELS = ["slide", "lecture", "exercise"];

// What each topic weight is made of, so the map can explain it: past-exam questions, other exercises and slide pages per topic.
function mapStats(db, courseId, map) {
  const exercises = docs.listExercises(db, courseId);
  const byTopic = {};
  for (const t of map.topics) {
    const pages = new Set();
    for (const ref of t.slideRefs || []) for (let p = ref.pageFrom; p <= ref.pageTo; p++) pages.add(`${ref.documentId}:${p}`);
    byTopic[t.id] = { pastExam: 0, exercises: 0, slidePages: pages.size };
  }
  let pastExam = 0;
  let others = 0;
  for (const e of exercises) {
    const past = e.sourceType === "past_exam";
    if (past) pastExam++;
    else others++;
    if (e.topicId && byTopic[e.topicId]) byTopic[e.topicId][past ? "pastExam" : "exercises"]++;
  }
  const slidePages = Object.values(byTopic).reduce((n, s) => n + s.slidePages, 0);
  return { basis: pastExam ? "past_exams" : others ? "exercises" : "slides", totals: { pastExam, exercises: others, slidePages }, byTopic };
}

export function knowledgeRouter({ storage, llm, pool, runner, logger = console }) {
  const { db } = storage;
  const r = express.Router();

  const bad = (res, error, status = 400) => res.status(status).json({ error });
  const notFound = (res, what) => bad(res, `${what} not found. Reload the course and try again.`, 404);

  r.post("/api/courses/:id/consolidate", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    const jobId = runner.enqueue("consolidate_course", { courseId: req.params.id, payload: { dedupeKey: "consolidate" } });
    res.status(202).json({ jobId });
  });

  r.get("/api/courses/:id/map", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    const m = getCourseMap(db, req.params.id);
    if (!m) {
      if (req.query.optional === "1") return res.json({ map: { topics: [] }, ready: false });
      return bad(res, "The course map is not built yet.", 404);
    }
    res.json({ ...m, stats: mapStats(db, req.params.id, m.map) });
  });

  r.get("/api/courses/:id/lectures/:docId", (req, res) => {
    const doc = docs.getDocument(db, req.params.docId);
    if (!doc || doc.courseId !== req.params.id) return notFound(res, "Document");
    const notes = getLectureNotes(db, doc.id);
    if (!notes) return bad(res, "The lecture notes are not built yet.", 404);
    const title = doc.title || doc.filename;
    res.json({ title, markdown: lectureMarkdown(notes, title) });
  });

  r.post("/api/courses/:id/search", express.json({ limit: "50kb" }), async (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
    if (!query) return bad(res, "Type something to search for.");
    const k = Math.min(30, Math.max(1, Number.isInteger(req.body.k) ? req.body.k : 8));
    const levels = Array.isArray(req.body.levels) ? req.body.levels.filter((l) => LEVELS.includes(l)) : undefined;
    const topicIds = Array.isArray(req.body.topicIds) ? req.body.topicIds.filter((t) => typeof t === "string") : undefined;
    try {
      const results = await retrieve({ storage, llm, pool, logger }, req.params.id, { query, k, levels, topicIds });
      res.json({ results });
    } catch (err) {
      logger.error?.("[search] failed:", err);
      bad(res, "The search failed. Check the server log.", 500);
    }
  });

  return r;
}
