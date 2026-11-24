// Mock exams: profile, generation, listing, preview (with or without solutions), delete.
import express from "express";
import { getCourse } from "../lib/courses.js";
import { getCourseMap } from "../lib/knowledge/courseMap.js";
import * as repo from "../lib/exams/repo.js";

const PRESETS = ["full", "topic", "quiz"];
const DIFFICULTIES = ["easier", "exam", "harder"];

export function examsRouter({ storage, runner }) {
  const { db } = storage;
  const r = express.Router();
  r.use(express.json({ limit: "50kb" }));

  const bad = (res, error, status = 400) => res.status(status).json({ error });
  const notFound = (res, what) => bad(res, `${what} not found. Reload the course and try again.`, 404);

  r.get("/api/courses/:id/exam-profile", (req, res) => {
    const p = repo.getProfile(db, req.params.id);
    if (!p) return bad(res, "The exam profile is not built yet.", 404);
    res.json({ profile: p.profile, basis: p.profile.basis, updatedAt: p.updatedAt });
  });

  r.post("/api/courses/:id/exam-profile", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    const jobId = runner.enqueue("exam_generate", { courseId: req.params.id, payload: { profileOnly: true, dedupeKey: "profile" } });
    res.status(202).json({ jobId });
  });

  r.post("/api/courses/:id/exams", (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return notFound(res, "Course");
    if (!getCourseMap(db, course.id)) return bad(res, "Build the course knowledge first: upload material and wait for the course map.");
    const { preset = "full", topicId = null, difficulty = "exam" } = req.body || {};
    if (!PRESETS.includes(preset)) return bad(res, "The preset must be full, topic or quiz.");
    if (!DIFFICULTIES.includes(difficulty)) return bad(res, "The difficulty must be easier, exam or harder.");
    const minutes = req.body?.minutes == null || req.body.minutes === "" ? null : Number(req.body.minutes);
    if (minutes !== null && !(minutes >= 5 && minutes <= 300)) return bad(res, "Minutes must be between 5 and 300.");
    if (preset === "topic" && !getCourseMap(db, course.id).map.topics.some((t) => t.id === topicId)) return bad(res, "Choose a topic for the topic exam.");
    const exam = repo.createExam(db, { courseId: course.id, title: "…", preset, options: { topicId, difficulty, minutes } });
    const jobId = runner.enqueue("exam_generate", { courseId: course.id, payload: { examId: exam.id, dedupeKey: exam.id } });
    repo.updateExam(db, exam.id, { jobId });
    res.status(201).json({ exam: repo.getExamRow(db, exam.id), jobId });
  });

  r.get("/api/courses/:id/exams", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    res.json({ exams: repo.listExams(db, req.params.id).map((e) => ({
      id: e.id, title: e.title, preset: e.preset, status: e.status, totalPoints: e.totalPoints, minutes: e.minutes,
      questionCount: e.questionCount, createdAt: e.createdAt, job: e.job
    })) });
  });

  r.get("/api/exams/:id", (req, res) => {
    const exam = repo.getExam(db, req.params.id, { withSolutions: req.query.solutions === "1" });
    if (!exam) return notFound(res, "Exam");
    const profile = repo.getProfile(db, exam.courseId)?.profile;
    res.json({ exam: { ...exam, instructions: profile?.instructions || "", language: profile?.language || "fr" } });
  });

  r.delete("/api/exams/:id", (req, res) => {
    const exam = repo.getExamRow(db, req.params.id);
    if (!exam) return notFound(res, "Exam");
    if (exam.jobId) runner.cancel(exam.jobId);
    repo.deleteExam(db, exam.id);
    res.json({ ok: true });
  });

  return r;
}
