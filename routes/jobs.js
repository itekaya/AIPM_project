// Background job status: read progress, cancel, list the active jobs of a course.
import express from "express";

export function jobsRouter({ runner }) {
  const r = express.Router();

  r.get("/api/jobs/:id", (req, res) => {
    const job = runner.status(req.params.id);
    if (!job) return res.status(404).json({ error: "Job not found." });
    res.json({ job });
  });

  r.post("/api/jobs/:id/cancel", (req, res) => {
    if (!runner.status(req.params.id)) return res.status(404).json({ error: "Job not found." });
    runner.cancel(req.params.id);
    res.json({ job: runner.status(req.params.id) });
  });

  r.get("/api/courses/:id/jobs", (req, res) => {
    res.json({ jobs: runner.listActive(req.params.id) });
  });

  return r;
}
