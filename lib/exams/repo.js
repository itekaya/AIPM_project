// Exam profiles, exams and their questions.
import { newId } from "../ids.js";

const parse = (s, d) => {
  try {
    return s == null ? d : JSON.parse(s);
  } catch {
    return d;
  }
};

export function getProfile(db, courseId) {
  const r = db.prepare("SELECT * FROM exam_profiles WHERE course_id = ?").get(courseId);
  return r && { profile: parse(r.profile, null), sourceHash: r.source_hash, promptVersion: r.prompt_version, updatedAt: r.updated_at };
}

export function saveProfile(db, courseId, profile, sourceHash, promptVersion) {
  db.prepare("INSERT OR REPLACE INTO exam_profiles (course_id, profile, source_hash, prompt_version, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run(courseId, JSON.stringify(profile), sourceHash, promptVersion, Date.now());
}

function examRow(r) {
  return r && {
    id: r.id, courseId: r.course_id, title: r.title, preset: r.preset, options: parse(r.options, {}), slots: parse(r.slots, []),
    status: r.status, jobId: r.job_id, totalPoints: r.total_points, minutes: r.minutes, notes: parse(r.notes, []),
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}

export function createExam(db, { courseId, title, preset, options }) {
  const id = newId("e");
  const t = Date.now();
  db.prepare("INSERT INTO exams (id, course_id, title, preset, options, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'generating', ?, ?)")
    .run(id, courseId, title, preset, JSON.stringify(options || {}), t, t);
  return getExamRow(db, id);
}

export const getExamRow = (db, id) => examRow(db.prepare("SELECT * FROM exams WHERE id = ?").get(id));

// patch: title, slots, status, jobId, totalPoints, minutes, notes.
export function updateExam(db, id, patch) {
  const cols = { title: "title", status: "status", jobId: "job_id", totalPoints: "total_points", minutes: "minutes" };
  const sets = [];
  const args = [];
  for (const [k, c] of Object.entries(cols)) if (patch[k] !== undefined) { sets.push(`${c} = ?`); args.push(patch[k]); }
  for (const k of ["slots", "notes"]) if (patch[k] !== undefined) { sets.push(`${k} = ?`); args.push(JSON.stringify(patch[k])); }
  if (!sets.length) return;
  db.prepare(`UPDATE exams SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, Date.now(), id);
}

export const setExamStatus = (db, id, status) => updateExam(db, id, { status });

function questionRow(r, withSolutions) {
  const q = {
    id: r.id, examId: r.exam_id, position: r.position, slot: parse(r.slot, {}), topicId: r.topic_id, topicName: r.topic_name,
    points: r.points, minutes: r.minutes, type: r.type, difficulty: r.difficulty, statementMd: r.statement_md,
    subparts: parse(r.subparts, []), status: r.status
  };
  if (withSolutions) {
    Object.assign(q, {
      solutionMd: r.solution_md, finalAnswers: parse(r.final_answers, []), markingScheme: parse(r.marking_scheme, []),
      verification: parse(r.verification, {}), attempts: r.attempts
    });
  }
  return q;
}

export function listQuestions(db, examId, { withSolutions = false } = {}) {
  return db.prepare("SELECT * FROM exam_questions WHERE exam_id = ? ORDER BY position").all(examId).map((r) => questionRow(r, withSolutions));
}

export function getExam(db, id, { withSolutions = false } = {}) {
  const exam = getExamRow(db, id);
  return exam && { ...exam, questions: listQuestions(db, id, { withSolutions }) };
}

export function listExams(db, courseId) {
  const job = db.prepare("SELECT status, stage, done, failed, total FROM jobs WHERE id = ?");
  return db.prepare("SELECT * FROM exams WHERE course_id = ? ORDER BY created_at DESC, id").all(courseId).map((r) => {
    const e = examRow(r);
    const j = e.jobId ? job.get(e.jobId) : null;
    return {
      ...e, questionCount: db.prepare("SELECT COUNT(*) AS c FROM exam_questions WHERE exam_id = ?").get(e.id).c,
      job: j && (j.status === "queued" || j.status === "running") ? j : null
    };
  });
}

export function deleteExam(db, id) {
  return db.prepare("DELETE FROM exams WHERE id = ?").run(id).changes > 0;
}

// q: { position, slot, topicId, topicName, points, minutes, type, difficulty, statementMd, subparts, solutionMd, finalAnswers, markingScheme, verification, status, attempts }
export function saveQuestion(db, examId, q) {
  const id = newId("q");
  db.prepare(`INSERT INTO exam_questions (id, exam_id, position, slot, topic_id, topic_name, points, minutes, type, difficulty, statement_md,
    subparts, solution_md, final_answers, marking_scheme, verification, status, attempts, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, examId, q.position, JSON.stringify(q.slot), q.topicId ?? null, q.topicName || "", q.points, q.minutes, q.type, q.difficulty,
    q.statementMd, JSON.stringify(q.subparts), q.solutionMd, JSON.stringify(q.finalAnswers), JSON.stringify(q.markingScheme),
    JSON.stringify(q.verification || {}), q.status || "ok", q.attempts || 1, Date.now()
  );
  return id;
}
