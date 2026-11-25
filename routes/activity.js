// GET /api/activity: what the backend is working on, in words a student understands.
// Active jobs (queued, running, paused) plus jobs that finished in the last few minutes, across all courses.
// Polled every ~2 s by public/activity.js. No model call.
import express from "express";

const KIND_TITLES = {
  ingest_document: "Reading a document",
  pair_exercises: "Matching exercises with solutions",
  consolidate_course: "Building the course map",
  exam_generate: "Generating a mock exam",
  exam_grade: "Grading an exam",
  cards_generate: "Creating flashcards"
};

// Stage -> what is happening, per kind. Order follows the handler's stages (the step counter uses it).
const STAGES = {
  ingest_document: [
    ["prepare", "Opening the file"], ["render", "Turning pages into images"], ["classify", "Working out what kind of document it is"], ["extract", "Reading every page with the AI"]
  ],
  pair_exercises: [["segment", "Splitting exercises"], ["pair", "Matching exercises with solutions"]],
  consolidate_course: [
    ["lectures", "Writing lecture notes"], ["exercises", "Analysing exercises"], ["map", "Building the topic map"], ["chunks", "Building the search index"], ["embed", "Computing search embeddings"]
  ],
  exam_generate: [["profile", "Studying the exam style"], ["questions", "Writing and verifying questions"], ["assemble", "Assembling the exam"]],
  exam_grade: [["grade", "Reading and grading the answers"]],
  cards_generate: [["topics", "Writing cards for topics"], ["mistakes", "Writing cards from your mistakes"]]
};

export function activityRouter({ storage, runner, finishedWindowMs = 5 * 60_000 }) {
  const { db } = storage;
  const r = express.Router();

  const docName = (id) => {
    const d = id ? db.prepare("SELECT title, filename FROM documents WHERE id = ?").get(id) : null;
    return d ? d.title || d.filename : null;
  };
  const pageRange = (pages) => (pages?.length ? (pages.length === 1 ? `page ${pages[0]}` : `pages ${pages[0]}–${pages[pages.length - 1]}`) : null);

  r.get("/api/activity", (req, res) => {
    const now = Date.now();
    const rows = db.prepare(`SELECT * FROM jobs WHERE status IN ('queued','running')
      OR (status IN ('done','failed') AND updated_at > ?) ORDER BY created_at DESC LIMIT 40`).all(now - finishedWindowMs);
    const courseTitle = db.prepare("SELECT title FROM courses WHERE id = ?");
    const running = db.prepare("SELECT stage, key, input FROM tasks WHERE job_id = ? AND status = 'running' ORDER BY updated_at LIMIT 3");

    const jobs = rows.map((j) => {
      let payload = {};
      try {
        payload = JSON.parse(j.payload || "{}");
      } catch {
        // empty
      }
      const stages = STAGES[j.kind] || [];
      const idx = stages.findIndex(([k]) => k === j.stage);
      const subject = j.kind === "ingest_document" ? docName(payload.documentId) : null;
      const doing = running.all(j.id).map((t) => {
        let input = {};
        try {
          input = JSON.parse(t.input || "{}");
        } catch {
          // empty
        }
        if (j.kind === "ingest_document") return pageRange(input.pages) ? `${input.mode === "t" ? "Reading" : "Looking at"} ${pageRange(input.pages)}` : null;
        if (t.key.startsWith("lecture:")) return `Lecture notes of "${docName(t.key.slice(8)) || "a document"}"`;
        return null;
      }).filter(Boolean);
      const paused = (runner.pausedUntil.get(j.id) ?? 0) > now ? runner.pausedUntil.get(j.id) : null;
      return {
        id: j.id, kind: j.kind, status: j.status, courseId: j.course_id, courseTitle: courseTitle.get(j.course_id)?.title ?? null,
        title: KIND_TITLES[j.kind] || j.kind, subject,
        stage: j.stage, stageLabel: stages[idx]?.[1] || (j.status === "queued" ? "Waiting for its turn" : "Starting"),
        step: idx >= 0 ? idx + 1 : 0, steps: stages.length,
        done: j.done, failed: j.failed, total: j.total, doing,
        paused, error: j.status === "failed" ? j.error : null,
        createdAt: j.created_at, updatedAt: j.updated_at
      };
    });
    res.json({ now, jobs, inFlight: runner.inFlight });
  });

  return r;
}
