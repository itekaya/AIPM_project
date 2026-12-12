// Mock exams: profile, generation, listing, preview (with or without solutions), delete.
import express from "express";
import { getCourse } from "../lib/courses.js";
import { getCourseMap } from "../lib/knowledge/courseMap.js";
import * as repo from "../lib/exams/repo.js";
import * as attempts from "../lib/exams/attempts.js";
import { defaultProfile, refreshDefaultProfileIfStale, resolveExamLanguage } from "../lib/exams/profile.js";
import { listMastery } from "../lib/mastery.js";

const PRESETS = ["full", "topic", "quiz"];
const DIFFICULTIES = ["easier", "exam", "harder"];
const LANGUAGES = ["auto", "en", "fr"];

function parseLanguageOption(raw) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const v = raw.trim().toLowerCase();
  return LANGUAGES.includes(v) ? { ok: true, value: v } : { ok: false };
}

export function examsRouter({ storage, runner }) {
  const { db } = storage;
  const r = express.Router();
  // Answer submissions carry handwriting images and have their own, larger limit.
  // Attach small JSON parser per-route so it never intercepts other routers (e.g. PUT /api/pages/:id).
  const small = express.json({ limit: "50kb" });

  const bad = (res, error, status = 400) => res.status(status).json({ error });
  const notFound = (res, what) => bad(res, `${what} not found. Reload the course and try again.`, 404);

  const maybeSetCourseLanguage = (course, lang) => {
    if ((lang === "en" || lang === "fr") && (!course.language || course.language === "auto")) {
      db.prepare("UPDATE courses SET language = ?, updated_at = ? WHERE id = ?").run(lang, Date.now(), course.id);
    }
  };

  r.get("/api/courses/:id/exam-profile", (req, res) => {
    let p = repo.getProfile(db, req.params.id);
    if (!p) {
      if (req.query.optional === "1" || req.query.optional === "true") {
        return res.json({ profile: null, ready: false });
      }
      return bad(res, "The exam profile is not built yet.", 404);
    }
    p = refreshDefaultProfileIfStale(db, req.params.id, p) || p;
    res.json({ profile: p.profile, basis: p.profile.basis, updatedAt: p.updatedAt });
  });

  r.post("/api/courses/:id/exam-profile", small, (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return notFound(res, "Course");
    const parsedLang = parseLanguageOption(req.body?.language);
    if (!parsedLang.ok) return bad(res, "The language must be auto, en or fr.");
    const explicitLang = parsedLang.value === "en" || parsedLang.value === "fr" ? parsedLang.value : null;
    if (parsedLang.value === "auto") {
      db.prepare("UPDATE courses SET language = 'auto', updated_at = ? WHERE id = ?").run(Date.now(), course.id);
    } else {
      maybeSetCourseLanguage(course, explicitLang);
    }
    const payload = {
      profileOnly: true,
      ...(parsedLang.value ? { language: parsedLang.value } : {}),
      dedupeKey: parsedLang.value ? `profile:${parsedLang.value}` : "profile"
    };
    const jobId = runner.enqueue("exam_generate", { courseId: req.params.id, payload });
    res.status(202).json({ jobId });
  });

  r.post("/api/courses/:id/exams", small, (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return notFound(res, "Course");
    if (!getCourseMap(db, course.id)) return bad(res, "Build the course knowledge first: upload material and wait for the course map.");
    const { preset = "full", topicId = null, difficulty = "exam" } = req.body || {};
    if (!PRESETS.includes(preset)) return bad(res, "The preset must be full, topic or quiz.");
    if (!DIFFICULTIES.includes(difficulty)) return bad(res, "The difficulty must be easier, exam or harder.");
    const parsedLang = parseLanguageOption(req.body?.language);
    if (!parsedLang.ok) return bad(res, "The language must be auto, en or fr.");
    const explicitLang = parsedLang.value === "en" || parsedLang.value === "fr" ? parsedLang.value : null;
    maybeSetCourseLanguage(course, explicitLang);
    const minutes = req.body?.minutes == null || req.body.minutes === "" ? null : Number(req.body.minutes);
    if (minutes !== null && !(minutes >= 5 && minutes <= 300)) return bad(res, "Minutes must be between 5 and 300.");
    if (preset === "topic" && !getCourseMap(db, course.id).map.topics.some((t) => t.id === topicId)) return bad(res, "Choose a topic for the topic exam.");
    const options = { topicId, difficulty, minutes, ...(explicitLang ? { language: explicitLang } : {}) };
    const exam = repo.createExam(db, { courseId: course.id, title: "…", preset, options });
    const jobId = runner.enqueue("exam_generate", {
      courseId: course.id,
      payload: { examId: exam.id, ...(explicitLang ? { language: explicitLang } : {}), dedupeKey: exam.id }
    });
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
    const cached = refreshDefaultProfileIfStale(db, exam.courseId);
    const profile = cached?.profile || null;
    const language = resolveExamLanguage(db, exam);
    const instructions = profile
      ? (profile.language === language ? profile.instructions : defaultProfile(language).instructions)
      : "";
    res.json({ exam: { ...exam, instructions, language } });
  });

  r.delete("/api/exams/:id", (req, res) => {
    const exam = repo.getExamRow(db, req.params.id);
    if (!exam) return notFound(res, "Exam");
    if (exam.jobId) runner.cancel(exam.jobId);
    repo.deleteExam(db, exam.id);
    res.json({ ok: true });
  });

  r.post("/api/exams/:id/attempts", small, (req, res) => {
    const out = attempts.createAttempt({ storage }, req.params.id, { timed: Boolean(req.body?.timed) });
    if (out.notFound) return notFound(res, "Exam");
    if (out.error) return bad(res, out.error, 409);
    res.status(201).json(out);
  });

  r.get("/api/exams/:id/attempts", (req, res) => {
    if (!repo.getExamRow(db, req.params.id)) return notFound(res, "Exam");
    res.json({ attempts: attempts.listAttempts(db, req.params.id) });
  });

  r.post("/api/attempts/:id/submit", express.json({ limit: "40mb" }), (req, res) => {
    const out = attempts.submitAttempt({ storage, runner }, req.params.id, req.body?.answers);
    if (out.notFound) return notFound(res, "Attempt");
    if (out.conflict) return bad(res, "This exam was already submitted.", 409);
    if (out.error) return bad(res, out.error);
    res.status(202).json({ jobId: out.jobId });
  });

  r.post("/api/attempts/:id/retry", small, (req, res) => {
    const out = attempts.retryAttempt({ storage, runner }, req.params.id);
    if (out.notFound) return notFound(res, "Attempt");
    if (out.conflict) return bad(res, "This attempt is not waiting for a retry.", 409);
    res.status(202).json({ jobId: out.jobId });
  });

  r.get("/api/attempts/:id", (req, res) => {
    const out = attempts.getAttempt(db, req.params.id, { runner });
    if (!out) return notFound(res, "Attempt");
    const job = out.attempt.jobId ? runner.status(out.attempt.jobId) : null;
    res.json({ ...out, job: job && { status: job.status, done: job.done, failed: job.failed, total: job.total } });
  });

  r.get("/api/courses/:id/mastery", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    res.json({ topics: listMastery(db, req.params.id) });
  });

  return r;
}
