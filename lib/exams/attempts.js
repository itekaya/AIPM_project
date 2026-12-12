// Exam attempts: creating the exam page, receiving the handwritten answers, reading results.
import { newId } from "../ids.js";
import { putBlob } from "../blobs.js";
import { findOrCreateNotebook } from "../courses.js";
import * as repo from "./repo.js";
import { resolveExamLanguage } from "./profile.js";

const parse = (s, d) => {
  try {
    return s == null ? d : JSON.parse(s);
  } catch {
    return d;
  }
};
const MAX_IMAGES_PER_ANSWER = 8;
const MAX_TYPED_CHARS = 8000;
const MAX_NOTES_PER_ANSWER = 20;
const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

function finite(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function sanitizeImageBoxes(raw, expectedLen) {
  if (!Array.isArray(raw) || expectedLen <= 0) return [];
  const out = [];
  for (let i = 0; i < Math.min(raw.length, expectedLen); i++) {
    const b = raw[i];
    if (!b || typeof b !== "object") {
      out.push(null);
      continue;
    }
    const x = finite(b.x), y = finite(b.y), w = finite(b.w), h = finite(b.h);
    if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) {
      out.push(null);
      continue;
    }
    const pad = finite(b.pad) ?? 0;
    const rawCropW = finite(b.cropW);
    const rawCropH = finite(b.cropH);
    const cropW = rawCropW !== null && rawCropW > 0 ? rawCropW : w + 2 * pad;
    const cropH = rawCropH !== null && rawCropH > 0 ? rawCropH : h + 2 * pad;
    out.push({ x, y, w, h, pad, cropW, cropH });
  }
  return out.some(Boolean) ? out : [];
}

function sanitizeLayoutNotes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const n of raw) {
    if (!n || typeof n !== "object") continue;
    const id = typeof n.id === "string"
      ? n.id.trim().slice(0, 80)
      : (typeof n.id === "number" && Number.isFinite(n.id) ? String(n.id) : "");
    const text = typeof n.text === "string" ? n.text.trim().slice(0, 2000) : "";
    if (!id || !text) continue;
    const x = finite(n.x), y = finite(n.y), w = finite(n.w), h = finite(n.h);
    out.push({
      id,
      text,
      ...(x !== null ? { x } : {}),
      ...(y !== null ? { y } : {}),
      ...(w !== null ? { w } : {}),
      ...(h !== null ? { h } : {})
    });
    if (out.length >= MAX_NOTES_PER_ANSWER) break;
  }
  return out;
}

function attemptRow(r) {
  return r && {
    id: r.id, examId: r.exam_id, courseId: r.course_id, pageId: r.page_id, status: r.status, timed: Boolean(r.timed), minutes: r.minutes,
    startedAt: r.started_at, submittedAt: r.submitted_at, gradedAt: r.graded_at, score: r.score, maxScore: r.max_score, jobId: r.job_id
  };
}

export function getAttemptRow(db, id) {
  return attemptRow(db.prepare("SELECT * FROM exam_attempts WHERE id = ?").get(id));
}

// Creates the attempt and a page of kind "exam" in the course's "Exams" notebook. Returns { attemptId, pageId }.
export function createAttempt({ storage }, examId, { timed = false } = {}) {
  const { db } = storage;
  const exam = repo.getExamRow(db, examId);
  if (!exam) return { notFound: true };
  if (exam.status !== "ready") return { error: "This exam is not ready yet." };
  const language = resolveExamLanguage(db, exam);
  const attemptId = newId("a");
  const now = Date.now();
  return db.transaction(() => {
    const nb = findOrCreateNotebook(db, exam.courseId, language === "en" ? "Exams" : "Examens");
    const doc = JSON.stringify({ v: 1, strokes: [], images: [], items: [], exam: { attemptId, examId, laidOut: false, zones: [] } });
    let pageId = nb.firstPageId;   // a fresh notebook starts with one empty page: use it
    if (pageId) {
      db.prepare("UPDATE pages SET kind = 'exam', title = ?, doc = ?, updated_at = ? WHERE id = ?").run(exam.title, doc, now, pageId);
    } else {
      pageId = newId("p");
      const pos = db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM pages WHERE notebook_id = ?").get(nb.notebookId).p;
      db.prepare("INSERT INTO pages (id, notebook_id, title, position, kind, doc, created_at, updated_at) VALUES (?, ?, ?, ?, 'exam', ?, ?, ?)")
        .run(pageId, nb.notebookId, exam.title, pos, doc, now, now);
    }
    db.prepare(`INSERT INTO exam_attempts (id, exam_id, course_id, page_id, status, timed, minutes, started_at)
      VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?)`).run(attemptId, examId, exam.courseId, pageId, timed ? 1 : 0, exam.minutes, now);
    return { attemptId, pageId };
  })();
}

export function listAnswers(db, attemptId) {
  return db.prepare("SELECT * FROM attempt_answers WHERE attempt_id = ?").all(attemptId).map((r) => ({
    id: r.id, attemptId: r.attempt_id, questionId: r.question_id, inkShas: parse(r.ink_shas, []), reading: r.reading, awarded: r.awarded,
    maxPoints: r.max_points, criteria: parse(r.criteria, []), feedback: r.feedback, mistakes: parse(r.mistakes, []),
    annotations: parse(r.annotations, []), layoutMeta: parse(r.layout_meta, {}), status: r.status
  }));
}

// A grading job that failed outright leaves the attempt in "grading": report it as failed.
function syncFailedJob(db, attempt, runner) {
  if (attempt.status === "grading" && attempt.jobId && runner?.status(attempt.jobId)?.status === "failed") {
    db.prepare("UPDATE exam_attempts SET status = 'failed' WHERE id = ?").run(attempt.id);
    attempt.status = "failed";
  }
}

// Full attempt for the results view: answers with question labels and topics, plus per-topic sums.
export function getAttempt(db, id, { runner = null } = {}) {
  const attempt = getAttemptRow(db, id);
  if (!attempt) return null;
  syncFailedJob(db, attempt, runner);
  const exam = repo.getExam(db, attempt.examId, { withSolutions: false });
  const byQuestion = new Map((exam?.questions || []).map((q) => [q.id, q]));
  const answers = listAnswers(db, id).map((a) => {
    const q = byQuestion.get(a.questionId);
    return { ...a, label: q?.slot?.label || "", topicId: q?.topicId ?? null, topicName: q?.topicName || "", points: a.maxPoints, position: q?.position ?? 0 };
  }).sort((a, b) => a.position - b.position);
  const topics = new Map();
  for (const a of answers) {
    if (!a.topicId || a.status === "pending" || a.status === "failed") continue;
    const t = topics.get(a.topicId) || { topicId: a.topicId, topicName: a.topicName, awarded: 0, points: 0 };
    t.awarded += a.awarded ?? 0;
    t.points += a.points;
    topics.set(a.topicId, t);
  }
  return { attempt, exam: { title: exam?.title || "" }, answers, byTopic: [...topics.values()] };
}

// answers: [{ questionId, inkImages: [dataUrl] }]. Stores the images, marks blank answers and queues grading.
export function submitAttempt({ storage, runner }, attemptId, answers) {
  const { db } = storage;
  const attempt = getAttemptRow(db, attemptId);
  if (!attempt) return { notFound: true };
  if (attempt.status !== "in_progress") return { conflict: true };
  if (!Array.isArray(answers)) return { error: "The answers are missing." };
  const questions = repo.listQuestions(db, attempt.examId);
  const given = new Map();
  for (const a of answers) {
    if (!a || typeof a.questionId !== "string" || !questions.some((q) => q.id === a.questionId)) return { error: "An answer refers to an unknown question." };
    const images = Array.isArray(a.inkImages) ? a.inkImages : [];
    if (images.length > MAX_IMAGES_PER_ANSWER) return { error: "An answer has too many images." };
    const shas = [];
    for (const url of images) {
      const m = DATA_URL.exec(String(url));
      if (!m) return { error: "An answer image is not a valid image." };
      shas.push(putBlob(storage, Buffer.from(m[2], "base64"), m[1]).sha);
    }
    // Optional typed answer (Laptop mode: text/Markdown/LaTeX). Kept in `reading`, graded without transcription.
    const typedText = typeof a.typedText === "string" ? a.typedText.trim().slice(0, MAX_TYPED_CHARS) : "";
    const imageBoxes = sanitizeImageBoxes(a.imageBoxes, shas.length);
    const notes = sanitizeLayoutNotes(a.notes);
    given.set(a.questionId, { shas, typedText, layoutMeta: { imageBoxes, notes } });
  }
  db.transaction(() => {
    const upsert = db.prepare(`INSERT INTO attempt_answers (id, attempt_id, question_id, ink_shas, max_points, status, awarded, feedback, reading, annotations, layout_meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?) ON CONFLICT(attempt_id, question_id) DO UPDATE SET ink_shas = excluded.ink_shas, status = excluded.status,
      awarded = excluded.awarded, feedback = excluded.feedback, reading = excluded.reading, annotations = '[]', layout_meta = excluded.layout_meta`);
    for (const q of questions) {
      const { shas = [], typedText = "", layoutMeta = { imageBoxes: [], notes: [] } } = given.get(q.id) || {};
      const blank = shas.length === 0 && !typedText && layoutMeta.notes.length === 0;
      upsert.run(
        newId("n"),
        attemptId,
        q.id,
        JSON.stringify(shas),
        q.points,
        blank ? "blank" : "pending",
        blank ? 0 : null,
        blank ? "No answer." : null,
        typedText || null,
        JSON.stringify(layoutMeta)
      );
    }
    db.prepare("UPDATE exam_attempts SET status = 'grading', submitted_at = ? WHERE id = ?").run(Date.now(), attemptId);
  })();
  const jobId = runner.enqueue("exam_grade", { courseId: attempt.courseId, payload: { attemptId, dedupeKey: attemptId } });
  db.prepare("UPDATE exam_attempts SET job_id = ? WHERE id = ?").run(jobId, attemptId);
  return { jobId };
}

// Re-runs grading after a failure: unfinished answers are graded again, finished ones are kept.
export function retryAttempt({ storage, runner }, attemptId) {
  const { db } = storage;
  const attempt = getAttemptRow(db, attemptId);
  if (!attempt) return { notFound: true };
  if (attempt.status !== "failed" && attempt.status !== "grading") return { conflict: true };
  db.prepare("UPDATE attempt_answers SET status = 'pending' WHERE attempt_id = ? AND status = 'failed'").run(attemptId);
  db.prepare("UPDATE exam_attempts SET status = 'grading' WHERE id = ?").run(attemptId);
  const jobId = runner.enqueue("exam_grade", { courseId: attempt.courseId, payload: { attemptId, dedupeKey: `${attemptId}:retry:${Date.now()}` } });
  db.prepare("UPDATE exam_attempts SET job_id = ? WHERE id = ?").run(jobId, attemptId);
  return { jobId };
}

export function listAttempts(db, examId) {
  return db.prepare("SELECT * FROM exam_attempts WHERE exam_id = ? ORDER BY started_at DESC").all(examId).map(attemptRow);
}
