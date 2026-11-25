// Debug tab backend: GET /api/debug?courseId=&after=<eventId> returns new log events plus a plain snapshot of
// what the job runner is doing and what has failed recently.
import express from "express";

export function debugRouter({ storage, debug, runner }) {
  const r = express.Router();
  const startedAt = Date.now();   // problems from before this server run are history, not news
  const { db } = storage;

  r.get("/api/debug", (req, res) => {
    const courseId = typeof req.query.courseId === "string" && req.query.courseId ? req.query.courseId : null;
    const after = Number(req.query.after) || 0;
    const jobRows = courseId
      ? db.prepare("SELECT * FROM jobs WHERE course_id = ? ORDER BY created_at DESC LIMIT 12").all(courseId)
      : db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 12").all();
    const taskErrors = db.prepare("SELECT stage, key, status, attempts, error FROM tasks WHERE job_id = ? AND error IS NOT NULL ORDER BY updated_at DESC LIMIT 4");
    // A failed job is "current" only if it ran during this server run and no later job of the same kind succeeded.
    const fixedLater = db.prepare("SELECT 1 FROM jobs WHERE course_id IS ? AND kind = ? AND created_at > ? AND status = 'done' AND failed = 0 LIMIT 1");
    const jobs = jobRows.map((j) => ({
      ...runner.present(j),
      stale: j.updated_at < startedAt || Boolean(fixedLater.get(j.course_id, j.kind, j.created_at)),
      createdAt: j.created_at,
      updatedAt: j.updated_at,
      paused: runner.pausedUntil.get(j.id) > Date.now() ? runner.pausedUntil.get(j.id) : null,
      taskErrors: taskErrors.all(j.id)
    }));
    // Failed model calls of this server run, grouped so one repeated error is one line, and only while the same
    // feature+role has not worked since (a later success means the problem is gone).
    const failedCalls = db.prepare(`SELECT f.feature, f.role, f.error, COUNT(*) AS n, MAX(f.at) AS at FROM llm_calls f
      WHERE f.ok = 0 AND f.at >= ?
        AND NOT EXISTS (SELECT 1 FROM llm_calls g WHERE g.ok = 1 AND g.cached = 0 AND g.feature = f.feature AND g.role IS f.role AND g.at > f.at)
      GROUP BY f.feature, f.role, f.error ORDER BY at DESC LIMIT 8`).all(startedAt);
    res.json({
      now: Date.now(),
      lastId: debug.lastId,
      events: debug.since(after),
      jobs,
      failedCalls,
      inFlight: runner.inFlight
    });
  });

  r.post("/api/debug/clear", (req, res) => {
    debug.clear();
    res.json({ ok: true });
  });

  return r;
}
