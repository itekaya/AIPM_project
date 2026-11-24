// Job handler "exam_generate": profile -> one task per question slot -> assemble. Group "exams".
import * as docs from "../documents.js";
import * as repo from "./repo.js";
import { buildProfile } from "./profile.js";
import { planSlots } from "./slots.js";
import { produceQuestion } from "./generate.js";
import { getCourseMap } from "../knowledge/courseMap.js";

export function createExamHandler({ config }) {
  const examOf = (ctx) => (ctx.payload.examId ? repo.getExamRow(ctx.storage.db, ctx.payload.examId) : null);

  return {
    group: "exams",
    role: "reasoning",
    stages: ["profile", "questions", "assemble"],

    plan(ctx, stage) {
      if (stage === "profile") return [{ key: "profile" }];
      if (ctx.payload.profileOnly) return [];
      const exam = examOf(ctx);
      if (!exam) return [];
      if (stage === "questions") return exam.slots.map((s) => ({ key: `q:${s.index}`, input: { index: s.index } }));
      return [{ key: "assemble" }];
    },

    async run(ctx, task) {
      const { db } = ctx.storage;
      const courseId = ctx.job.course_id;
      const deps = { storage: ctx.storage, llm: ctx.llm, pool: ctx.pool, logger: ctx.logger, config: config };
      if (task.stage === "profile") {
        const profile = await buildProfile(deps, courseId);
        const exam = examOf(ctx);
        if (exam && !exam.slots.length) {
          const map = getCourseMap(db, courseId)?.map;
          const o = exam.options || {};
          repo.updateExam(db, exam.id, { slots: planSlots({ profile, map, preset: exam.preset, topicId: o.topicId, difficulty: o.difficulty, minutes: o.minutes, seed: exam.id }) });
        }
        return { basis: profile.basis };
      }
      if (task.stage === "questions") {
        const exam = examOf(ctx);
        const slot = exam.slots.find((s) => s.index === task.input.index);
        const profile = (await buildProfile(deps, courseId));
        const q = await produceQuestion(deps, { exam, slot, profile, courseId });
        if (q.dropped) return { dropped: true, index: slot.index, reason: q.reason };
        repo.saveQuestion(db, exam.id, {
          position: slot.index, slot, topicId: slot.topicId, topicName: slot.topicName, points: slot.points, minutes: slot.minutes,
          type: slot.type, difficulty: slot.difficulty, statementMd: q.statementMd, subparts: q.subparts, solutionMd: q.solutionMd,
          finalAnswers: q.finalAnswers, markingScheme: q.markingScheme, verification: q.verification, status: "ok", attempts: q.attempts
        });
        return { ok: true, index: slot.index };
      }
      return null;
    },

    // Renumbers kept questions, sums points and minutes, titles the exam and sets its status.
    async finish(ctx) {
      if (ctx.payload.profileOnly) return { profileOnly: true };
      const { db } = ctx.storage;
      const exam = examOf(ctx);
      if (!exam) return null;
      const profile = await buildProfile({ storage: ctx.storage, llm: ctx.llm, pool: ctx.pool, logger: ctx.logger, config: config }, exam.courseId);
      const rows = db.prepare("SELECT id, slot, points, minutes FROM exam_questions WHERE exam_id = ? ORDER BY position").all(exam.id);
      const fr = profile.language !== "en";
      const quiz = exam.preset === "quiz";
      const notes = db.prepare("SELECT result FROM tasks WHERE job_id = ? AND stage = 'questions'").all(ctx.job.id)
        .map((t) => { try { return JSON.parse(t.result); } catch { return null; } })
        .filter((r) => r?.dropped).map((r) => ({ index: r.index, reason: r.reason }));
      if (!rows.length) {
        repo.updateExam(db, exam.id, { status: "failed", notes });
        return { failed: true };
      }
      db.transaction(() => {
        rows.forEach((r, i) => {
          const slot = JSON.parse(r.slot);
          slot.label = quiz ? `Q${i + 1}` : `${fr ? "Exercice" : "Question"} ${i + 1}`;
          db.prepare("UPDATE exam_questions SET position = ?, slot = ? WHERE id = ?").run(i + 1, JSON.stringify(slot), r.id);
        });
      })();
      const n = db.prepare("SELECT COUNT(*) AS c FROM exams WHERE course_id = ? AND created_at <= ?").get(exam.courseId, exam.createdAt).c;
      const topic = exam.preset === "topic" ? exam.slots[0]?.topicName : "";
      const kind = quiz ? (fr ? "Quiz" : "Quiz") : fr ? "Examen blanc" : "Mock exam";
      repo.updateExam(db, exam.id, {
        title: `${kind} ${n}${topic ? ` — ${topic}` : ""}`, status: "ready", notes,
        totalPoints: rows.reduce((a, r) => a + r.points, 0), minutes: rows.reduce((a, r) => a + r.minutes, 0)
      });
      return { questions: rows.length, dropped: notes.length };
    }
  };
}
