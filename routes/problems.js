// GET /api/courses/:id/problems: what went wrong in this course, in plain terms, for the "Needs attention" banner.
// Each item: {id, kind, title, detail, action: {type, documentId?} | null}. Nothing here calls a model.
import express from "express";
import { getCourse } from "../lib/courses.js";
import * as docs from "../lib/documents.js";

const JOB_TITLES = {
  consolidate_course: "The course map could not be built completely",
  cards_generate: "Flashcards could not be created completely",
  exam_generate: "A mock exam could not be generated completely",
  exam_grade: "An exam could not be graded completely",
  pair_exercises: "Exercises could not be matched with their solutions"
};
const JOB_ACTIONS = { consolidate_course: "rebuild_map", pair_exercises: "rebuild_map" };

export function problemsRouter({ storage }) {
  const { db } = storage;
  const r = express.Router();

  r.get("/api/courses/:id/problems", (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return res.status(404).json({ error: "Course not found. Go back to the course list and open it again." });
    const problems = [];

    for (const d of docs.listDocuments(db, course.id)) {
      const name = d.title || d.filename;
      if (d.status === "failed") {
        problems.push({ id: `doc-failed-${d.id}`, kind: "document", title: `"${name}" could not be read`, detail: d.error || "Unknown error.", action: { type: "retry_document", documentId: d.id } });
      } else if (d.status === "ready" && d.unreadPages > 0) {
        problems.push({
          id: `doc-pages-${d.id}`, kind: "document",
          title: `${d.unreadPages} of ${d.pageCount} pages of "${name}" could not be read by the AI`,
          detail: `${d.readError ? `${d.readError} ` : ""}For those pages only the plain text is used: figures, images and formulas drawn as pictures are missing from the course map and the tutor's answers.`,
          action: { type: "retry_document", documentId: d.id }
        });
      }
    }

    // The most recent job of each kind that is not running: report it if it failed or lost tasks.
    const kinds = db.prepare("SELECT DISTINCT kind FROM jobs WHERE course_id = ? AND kind != 'ingest_document'").all(course.id).map((k) => k.kind);
    for (const kind of kinds) {
      const j = db.prepare("SELECT * FROM jobs WHERE course_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1").get(course.id, kind);
      if (!j || j.status === "queued" || j.status === "running" || j.status === "cancelled") continue;
      if (j.status !== "failed" && !j.failed) continue;
      const task = db.prepare("SELECT stage, error FROM tasks WHERE job_id = ? AND status = 'failed' AND error IS NOT NULL ORDER BY updated_at DESC LIMIT 1").get(j.id);
      problems.push({
        id: `job-${j.id}`, kind: "job",
        title: JOB_TITLES[kind] || `A background job (${kind}) failed`,
        detail: (j.status === "failed" ? j.error : null) || (task ? `${j.failed} of ${j.total} steps failed (${task.stage}): ${task.error}` : `${j.failed} of ${j.total} steps failed.`),
        action: JOB_ACTIONS[kind] ? { type: JOB_ACTIONS[kind] } : null
      });
    }
    res.json({ problems });
  });

  return r;
}
