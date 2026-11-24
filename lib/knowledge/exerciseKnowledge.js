// Exercise knowledge: topics, type, difficulty and solution steps per exercise (batches of 5).
import { createHash } from "node:crypto";
import * as docs from "../documents.js";
import prompt from "../../prompts/exercise_knowledge.js";

export const BATCH = 5;
const sha = (s) => createHash("sha256").update(s).digest("hex");

export const exerciseHash = (e) => sha(`${e.statementMd}\n${e.solutionMd ?? ""}\nv${prompt.version}`);

// Exercises whose knowledge is missing or out of date.
export function pendingExercises(db, courseId) {
  return docs.listExercises(db, courseId).filter((e) => e.knowledgeHash !== exerciseHash(e));
}

// ctx: { storage, llm }. Analyses the given exercises (those already up to date are skipped).
export async function buildExerciseKnowledge(ctx, exerciseIds) {
  const { db } = ctx.storage;
  const todo = docs.getExercisesByIds(db, exerciseIds).filter((e) => e.knowledgeHash !== exerciseHash(e));
  if (!todo.length) return { skipped: true };
  const input = {
    exercises: todo.map((e) => ({
      id: e.id, label: e.label, sourceType: e.sourceType, statementMd: e.statementMd, solutionMd: e.solutionMd,
      docTitle: (() => { const d = docs.getDocument(db, e.documentId); return d?.title || d?.filename || ""; })()
    }))
  };
  const { value } = await ctx.llm.callJson(prompt, input, { courseId: todo[0].courseId });
  for (const e of todo) docs.setExerciseKnowledge(db, e.id, value[e.id], exerciseHash(e));
  return { analysed: todo.length };
}
