// Producing one verified exam question for a slot: generate -> duplicate check -> verify -> repair or regenerate.
import * as docs from "../documents.js";
import { retrieve } from "../search/retrieve.js";
import { getCourseMap } from "../knowledge/courseMap.js";
import { findNearDuplicate } from "./similarity.js";
import { verifyQuestion } from "./verify.js";
import { rng } from "./slots.js";
import generatePrompt from "../../prompts/exam_generate.js";
import repairPrompt from "../../prompts/exam_repair.js";

const half = (v) => Math.round(v * 2) / 2;

// Scales sub-question points and marking scheme points so the question is worth exactly slot.points.
export function normalizePoints(q, points) {
  const total = q.subparts.reduce((a, p) => a + p.points, 0) || 1;
  const subparts = q.subparts.map((p) => ({ ...p, points: Math.max(0.5, half((p.points / total) * points)) }));
  subparts[subparts.length - 1].points = Math.max(0.5, half(points - subparts.slice(0, -1).reduce((a, p) => a + p.points, 0)));
  const markingScheme = q.markingScheme.map((m) => {
    const old = q.subparts.find((p) => p.label === m.part);
    const now = subparts.find((p) => p.label === m.part);
    return old && now && old.points ? { ...m, points: half((m.points / old.points) * now.points) } : m;
  });
  return { ...q, subparts, markingScheme };
}

function pickExemplars(db, courseId, slot, rand) {
  const all = docs.listExercises(db, courseId).filter((e) => e.solutionMd);
  const score = (e) => (e.topicId && e.topicId === slot.topicId ? 4 : 0) + (e.sourceType === "past_exam" ? 2 : 0) + (e.knowledge?.type === slot.type ? 1 : 0);
  const ranked = all.map((e) => ({ e, s: score(e) + rand() * 0.5 })).sort((a, b) => b.s - a.s);
  return ranked.slice(0, 2).map(({ e }) => ({ label: e.label, source: e.sourceType, statementMd: e.statementMd.slice(0, 2500), solutionMd: e.solutionMd.slice(0, 2000) }));
}

// ctx: { storage, llm, pool, config, logger }. Returns a question object or { dropped: true, reason }.
export async function produceQuestion(ctx, { exam, slot, profile, courseId }) {
  const { db } = ctx.storage;
  const rand = rng(`${exam.id}:${slot.index}`);
  const map = getCourseMap(db, courseId);
  const topic = map?.map.topics.find((t) => t.id === slot.topicId);
  const query = `${slot.topicName} ${topic?.summary || ""}`;
  let found = await retrieve(ctx, courseId, { query, k: 6, levels: ["lecture", "slide"], topicIds: slot.topicId ? [slot.topicId] : undefined });
  if (found.length < 3) found = await retrieve(ctx, courseId, { query, k: 6, levels: ["lecture", "slide"] });
  const material = found.map((f) => ({ title: `${f.ref.documentTitle}${f.ref.page ? `, p. ${f.ref.page}` : ""}: ${f.ref.title}`, text: f.text }));
  const exemplars = pickExemplars(db, courseId, slot, rand);
  const avoid = docs.listExercises(db, courseId).filter((e) => slot.topicId && e.topicId === slot.topicId).slice(0, 8)
    .map((e) => ({ label: e.label, text: e.statementMd.slice(0, 200) }));

  const maxAttempts = 1 + (ctx.config?.exams?.maxRegenerations ?? 2);
  const differFrom = [];
  let lastReason = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const salt = `${exam.id}:${slot.index}:${attempt}`;
    const { value } = await ctx.llm.callJson(generatePrompt, { profile, slot, topicSummary: topic?.summary || "", material, exemplars, avoid, differFrom },
      { courseId, temperature: 0.8, cacheKeyExtra: salt });
    const q = normalizePoints(value, slot.points);

    const dup = await findNearDuplicate(ctx, courseId, `${q.statementMd}\n${q.subparts.map((p) => p.statementMd).join("\n")}`);
    if (dup) {
      const original = docs.getExercisesByIds(db, [dup.exerciseId])[0];
      differFrom.push(original?.statementMd || q.statementMd);
      lastReason = `too similar to ${dup.label || "an existing exercise"}`;
      continue;
    }

    const v = await verifyQuestion(ctx, q, material, { courseId, salt });
    if (v.status === "ok") return { ...q, verification: { ...v, repaired: false, duplicateOf: null }, attempts: attempt };
    lastReason = v.reason;
    if (v.status === "repair") {
      const { value: fixed } = await ctx.llm.callJson(repairPrompt, { question: q, verification: v, solves: v.solves, material },
        { courseId, temperature: 0.2, cacheKeyExtra: salt });
      const r = normalizePoints(fixed, slot.points);
      const v2 = await verifyQuestion(ctx, r, material, { courseId, salt: `${salt}:r` });
      if (v2.status === "ok") return { ...r, verification: { ...v2, repaired: true, duplicateOf: null }, attempts: attempt };
      lastReason = v2.reason;
    }
    differFrom.push(q.statementMd);
  }
  return { dropped: true, reason: lastReason || "no valid question" };
}
