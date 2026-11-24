// The exam profile of a course: what its exams look like (inferred once from past exams and exercises).
import { createHash } from "node:crypto";
import * as docs from "../documents.js";
import { getCourseMap } from "../knowledge/courseMap.js";
import { getProfile, saveProfile } from "./repo.js";
import profilePrompt, { defaultProfile } from "../../prompts/exam_profile.js";
import { normalize } from "../search/text.js";

export { defaultProfile };
const sha = (s) => createHash("sha256").update(s).digest("hex");

// Rough language guess from a sample of the course text: "fr" or "en".
export function detectLanguage(text) {
  const words = normalize(text).split(" ");
  const fr = new Set(["le", "la", "les", "des", "est", "une", "que", "pour", "dans", "avec", "sur", "est", "sont", "calculer", "montrer"]);
  const en = new Set(["the", "of", "and", "is", "are", "for", "with", "that", "this", "compute", "show"]);
  let f = 0;
  let e = 0;
  for (const w of words) {
    if (fr.has(w)) f++;
    else if (en.has(w)) e++;
  }
  return e > f ? "en" : "fr";
}

export function profileSourceHash(db, courseId) {
  const past = docs.listExercises(db, courseId).filter((e) => e.sourceType === "past_exam");
  const map = getCourseMap(db, courseId);
  return sha(JSON.stringify(past.map((e) => [e.id, e.statementMd, e.solutionMd])) + `|map${map?.version ?? 0}|v${profilePrompt.version}`);
}

function courseLanguage(db, courseId, exercises) {
  const lang = db.prepare("SELECT language FROM courses WHERE id = ?").get(courseId)?.language;
  if (lang === "fr" || lang === "en") return lang;
  return detectLanguage(exercises.slice(0, 8).map((e) => e.statementMd).join(" ") || db.prepare("SELECT text_md FROM slide_notes LIMIT 5").all().map((r) => r.text_md).join(" "));
}

function stats(exercises) {
  const k = exercises.map((e) => e.knowledge).filter(Boolean);
  if (!k.length) return "(no analysis available)";
  const counts = {};
  for (const x of k) counts[x.type] = (counts[x.type] || 0) + 1;
  const mean = k.reduce((a, x) => a + x.difficulty, 0) / k.length;
  return `${k.length} analysed exercises; types ${JSON.stringify(counts)}; mean difficulty ${mean.toFixed(1)}`;
}

// ctx: { storage, llm }. Returns the profile (builds and stores it when missing or outdated).
export async function buildProfile(ctx, courseId) {
  const { db } = ctx.storage;
  const hash = profileSourceHash(db, courseId);
  const have = getProfile(db, courseId);
  if (have && have.sourceHash === hash) return have.profile;

  const exercises = docs.listExercises(db, courseId);
  const past = exercises.filter((e) => e.sourceType === "past_exam");
  let profile;
  if (!past.length && exercises.length < 5) {
    profile = defaultProfile(courseLanguage(db, courseId, exercises));
  } else {
    const map = getCourseMap(db, courseId);
    const byDoc = new Map();
    for (const e of past) byDoc.set(e.documentId, [...(byDoc.get(e.documentId) || []), e]);
    const exams = [...byDoc.entries()].slice(0, 3).map(([documentId, list]) => {
      const d = docs.getDocument(db, documentId);
      return {
        title: d?.title || d?.filename || "Exam",
        exercises: list.map((e) => `--- ${e.label}${e.knowledge ? ` (${e.knowledge.points ?? "?"} pts, ~${e.knowledge.minutes} min)` : ""}\nStatement: ${e.statementMd.slice(0, 2500)}\nSolution: ${e.solutionMd ? e.solutionMd.slice(0, 1500) : "(not available)"}`)
      };
    });
    if (!exams.length) {
      exams.push({ title: "Exercise sheets", exercises: exercises.slice(0, 12).map((e) => `--- ${e.label}\nStatement: ${e.statementMd.slice(0, 1500)}`) });
    }
    const course = db.prepare("SELECT title FROM courses WHERE id = ?").get(courseId);
    const { value } = await ctx.llm.callJson(profilePrompt, {
      courseTitle: course?.title || "",
      topics: (map?.map.topics || []).map((t) => `${t.name} (${t.weight.toFixed(2)})`).join(", ") || "(none)",
      stats: stats(exercises), exams
    }, { courseId });
    profile = { ...value, basis: past.length ? "past_exams" : "exercises" };
  }
  saveProfile(db, courseId, profile, hash, profilePrompt.version);
  return profile;
}
