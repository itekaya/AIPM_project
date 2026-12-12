// Job handler "exam_grade": read each handwritten answer (tutor role), grade the transcription + visuals (reasoning role).
import { readBlob, blobInfo } from "../blobs.js";
import * as repo from "./repo.js";
import { resolveExamLanguage } from "./profile.js";
import { latexToPlain } from "../../public/latex.js";
import { updateMastery } from "../mastery.js";
import readPrompt from "../../prompts/exam_read.js";
import gradePrompt from "../../prompts/exam_grade.js";

function parseJsonObject(raw) {
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function createGradeHandler({ maxAttempts = 3 } = {}) {
  const attemptOf = (ctx) => ctx.storage.db.prepare("SELECT * FROM exam_attempts WHERE id = ?").get(ctx.payload.attemptId);

  return {
    group: "grading",
    role: "reasoning",
    stages: ["grade"],

    plan(ctx) {
      const { db } = ctx.storage;
      return db.prepare("SELECT id FROM attempt_answers WHERE attempt_id = ? AND status IN ('pending', 'failed') ORDER BY rowid")
        .all(ctx.payload.attemptId).map((a) => ({ key: `a:${a.id}`, input: { answerId: a.id } }));
    },

    async run(ctx, task) {
      const { db } = ctx.storage;
      const attempt = attemptOf(ctx);
      const answer = db.prepare("SELECT * FROM attempt_answers WHERE id = ?").get(task.input.answerId);
      if (!attempt || !answer) return { skipped: true };
      const question = repo.listQuestions(db, attempt.exam_id, { withSolutions: true }).find((q) => q.id === answer.question_id);
      const language = resolveExamLanguage(db, repo.getExamRow(db, attempt.exam_id));
      // Photos keep their real type (a JPEG labelled image/png is rejected by some providers).
      const shas = JSON.parse(answer.ink_shas);
      const images = shas.map((sha) => `data:${blobInfo(ctx.storage, sha)?.mime || "image/png"};base64,${readBlob(ctx.storage, sha)?.toString("base64")}`);
      const layoutMeta = parseJsonObject(answer.layout_meta);
      const notes = Array.isArray(layoutMeta.notes) ? layoutMeta.notes : [];
      // A typed answer (Laptop mode) is stored in `reading` at submit time; it needs no transcription.
      // (Only pending/failed answers are planned, so `reading` here still holds the typed text, never a past transcription.)
      const typed = typeof answer.reading === "string" ? answer.reading.trim() : "";
      try {
        let reading = typed;
        if (images.length) {
          const { value: read } = await ctx.llm.callJson(readPrompt, { label: question.slot.label, statement: latexToPlain(question.statementMd), images }, { courseId: attempt.course_id });
          reading = typed ? `${typed}\n\n(handwritten/photo) ${read.reading}` : read.reading;
        }
        if (!reading && notes.length) {
          reading = notes.map((n) => (typeof n?.text === "string" ? n.text.trim() : "")).filter(Boolean).join("\n\n");
        }
        const { value: graded } = await ctx.llm.callJson(
          gradePrompt,
          { question, reading, language, images: images.slice(0, 3), notes },
          { courseId: attempt.course_id }
        );
        const awarded = graded.criteria.reduce((a, c) => a + c.awarded, 0);
        db.prepare(`UPDATE attempt_answers SET reading = ?, awarded = ?, criteria = ?, feedback = ?, mistakes = ?, annotations = ?, status = 'graded' WHERE id = ?`)
          .run(reading, Math.min(answer.max_points, awarded), JSON.stringify(graded.criteria), graded.feedback, JSON.stringify(graded.mistakes), JSON.stringify(graded.annotations || []), answer.id);
        return { graded: true };
      } catch (err) {
        // the runner retries; only after its last attempt does the answer stay failed
        if (task.attempts >= maxAttempts) db.prepare("UPDATE attempt_answers SET status = 'failed' WHERE id = ?").run(answer.id);
        throw err;
      }
    },

    // Totals the attempt and records topic mastery from the graded answers.
    finish(ctx) {
      const { db } = ctx.storage;
      const attempt = attemptOf(ctx);
      if (!attempt) return null;
      const answers = db.prepare("SELECT * FROM attempt_answers WHERE attempt_id = ?").all(attempt.id);
      const open = answers.filter((a) => a.status === "pending" || a.status === "failed");
      const graded = answers.filter((a) => a.status === "graded" || a.status === "blank");
      if (!graded.some((a) => a.status === "graded") && open.length) {
        db.prepare("UPDATE exam_attempts SET status = 'failed' WHERE id = ?").run(attempt.id);
        return { failed: true };
      }
      const score = graded.reduce((a, r) => a + (r.awarded ?? 0), 0);
      const max = answers.reduce((a, r) => a + r.max_points, 0);
      db.prepare("UPDATE exam_attempts SET status = 'graded', score = ?, max_score = ?, graded_at = ? WHERE id = ?").run(score, max, Date.now(), attempt.id);
      const questions = new Map(repo.listQuestions(db, attempt.exam_id).map((q) => [q.id, q]));
      for (const a of graded) {
        const q = questions.get(a.question_id);
        if (q?.topicId && a.max_points > 0) updateMastery(db, attempt.course_id, q.topicId, q.topicName, (a.awarded ?? 0) / a.max_points);
      }
      return { score, max };
    }
  };
}
