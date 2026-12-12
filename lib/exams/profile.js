// The exam profile of a course: what its exams look like (inferred once from past exams and exercises).
import { createHash } from "node:crypto";
import * as docs from "../documents.js";
import { getCourseMap } from "../knowledge/courseMap.js";
import { getProfile, saveProfile } from "./repo.js";
import profilePrompt, { defaultProfile } from "../../prompts/exam_profile.js";
import { normalize } from "../search/text.js";

export { defaultProfile };
const sha = (s) => createHash("sha256").update(s).digest("hex");

// Disjoint French and English indicators (accent-folded lowercase tokens) for reliable course/exam detection.
const FR_WORDS = new Set([
  "le", "la", "les", "des", "du", "un", "une", "au", "aux", "et", "ou", "est", "sont",
  "que", "qui", "quoi", "dans", "pour", "avec", "sur", "par", "ce", "cet", "cette", "ces",
  "mais", "donc", "pas", "plus", "comme", "tout", "tous", "toute", "toutes", "entre", "sans",
  "sous", "apres", "avant", "aussi", "tres", "ainsi", "selon", "etre", "avoir", "faire",
  "peut", "peuvent", "doit", "doivent", "soit", "soient", "nous", "vous", "leur", "leurs",
  "de", "en", "ne", "se", "sa", "son", "ses", "quel", "quelle", "quels", "quelles", "comment", "pourquoi",
  "calculer", "montrer", "determiner", "prouver", "demontrer", "resoudre", "justifier",
  "expliquer", "verifier", "deduire", "trouver", "definir", "etudier", "donner",
  "exercice", "exercices", "examen", "examens", "semaine", "semaines", "cours", "chapitre", "chapitres",
  "serie", "analyse", "physique", "algebre", "geometrie", "probabilites", "statistique", "statistiques",
  "derivee", "derivees", "integrale", "integrales", "fonction", "fonctions", "suite", "suites",
  "matrice", "vecteur", "vecteurs", "systeme", "systemes", "vitesse", "mecanique", "cinematique",
  "thermodynamique", "chimie", "informatique", "gestion", "produit", "produits", "etude", "cas",
  "theoreme", "preuve", "demonstration", "enonce", "corrige", "reponse", "reponses", "duree", "bareme"
]);

const EN_WORDS = new Set([
  "the", "of", "and", "is", "are", "was", "were", "be", "been", "being", "for", "with",
  "that", "this", "these", "those", "from", "to", "in", "on", "by", "at", "as", "or", "not",
  "can", "will", "should", "would", "could", "may", "might", "must", "has", "have", "had",
  "do", "does", "did", "about", "into", "between", "without", "within", "through", "using",
  "what", "why", "how", "when", "where", "which", "who", "each", "all", "some", "any",
  "more", "most", "other", "such", "than", "then", "your", "our", "their", "its",
  "compute", "show", "prove", "find", "solve", "determine", "explain", "justify", "evaluate",
  "verify", "derive", "analyze", "analysis", "design", "build", "validate", "discover",
  "discovery", "define", "defining", "test", "testing", "week", "weeks", "lecture", "lectures",
  "slide", "slides", "assignment", "assignments", "homework", "problem", "problems",
  "exercise", "exercises", "exam", "exams", "review", "product", "products", "management",
  "foundations", "strategy", "study", "case", "guest", "speaker", "matters", "space", "data",
  "learning", "engineering", "science", "physics", "calculus", "linear", "algebra",
  "probability", "statistics", "economics", "chemistry", "computer", "computing",
  "introduction", "overview", "course", "chapter", "chapters", "theorem", "proof",
  "statement", "solution", "answer", "answers", "question", "questions", "given", "assume",
  "suppose", "consider", "let", "function", "functions", "sequence", "sequences", "integral",
  "integrals", "derivative", "derivatives", "matrix", "vector", "vectors", "system", "systems",
  "velocity", "mechanics", "kinematics", "dynamics", "thermodynamics", "friction", "force",
  "forces", "energy", "work", "power", "momentum", "field", "fields", "network", "networks",
  "model", "models", "algorithm", "algorithms", "roadmap", "metrics", "user", "users",
  "customer", "customers", "business", "market", "value", "research", "feedback", "sprint",
  "launch", "growth", "pricing"
]);

export function normalizeLanguage(lang) {
  const v = typeof lang === "string" ? lang.trim().toLowerCase() : "";
  return v === "en" || v === "fr" ? v : null;
}

// Language guess from a sample of text: "fr" or "en". Defaults to "en" unless French dominates.
export function detectLanguage(text) {
  const words = normalize(text).split(" ").filter(Boolean);
  let f = 0;
  let e = 0;
  for (const w of words) {
    if (FR_WORDS.has(w)) f++;
    else if (EN_WORDS.has(w)) e++;
  }
  if (e >= f && e > 0) return "en";
  if (f > e) return "fr";
  return "en";
}

export function profileSourceHash(db, courseId) {
  const past = docs.listExercises(db, courseId).filter((e) => e.sourceType === "past_exam");
  const map = getCourseMap(db, courseId);
  return sha(JSON.stringify(past.map((e) => [e.id, e.statementMd, e.solutionMd])) + `|map${map?.version ?? 0}|v${profilePrompt.version}`);
}

const stripMoodleBoilerplate = (s) => String(s || "")
  .replace(/Synced from Moodle\s*\([^)]*\)\s*[—-]?/gi, " ")
  .replace(/Course link:\s*\S+/gi, " ")
  .replace(/Moodle resource:\s*\S+/gi, " ")
  .replace(/\bType:\s*(?:slides|exercises|notes)\b/gi, " ")
  .replace(/\bTopics:\s*/gi, " ");

const safeJson = (s, fallback) => {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
};

// Strictly gathers text from THIS course (title, exercises, slide_notes, lecture_notes, moodle_weeks, course map).
export function courseLanguage(db, courseId, exercises = null) {
  const course = db.prepare("SELECT title, language FROM courses WHERE id = ?").get(courseId);
  if (course?.language === "fr" || course?.language === "en") return course.language;

  const chunks = [];
  if (course?.title) chunks.push(course.title);

  const exList = Array.isArray(exercises) ? exercises : docs.listExercises(db, courseId);
  for (const e of exList.slice(0, 12)) {
    if (e?.statementMd) chunks.push(e.statementMd.slice(0, 800));
  }

  try {
    const slides = db.prepare(`
      SELECT sn.title, sn.text_md
      FROM slide_notes sn
      JOIN documents d ON d.id = sn.document_id
      WHERE d.course_id = ?
      LIMIT 10
    `).all(courseId);
    for (const s of slides) {
      if (s.title) chunks.push(s.title);
      if (s.text_md) chunks.push(s.text_md.slice(0, 600));
    }
  } catch { /* ignore if table unavailable */ }

  try {
    const lectures = db.prepare(`
      SELECT ln.overview_md, ln.sections, ln.key_points
      FROM lecture_notes ln
      JOIN documents d ON d.id = ln.document_id
      WHERE d.course_id = ?
      LIMIT 8
    `).all(courseId);
    for (const ln of lectures) {
      if (ln.overview_md) chunks.push(stripMoodleBoilerplate(ln.overview_md).slice(0, 500));
      const sections = safeJson(ln.sections, []);
      if (Array.isArray(sections)) {
        for (const sec of sections.slice(0, 6)) {
          if (sec?.title) chunks.push(sec.title);
          if (sec?.bodyMd) chunks.push(stripMoodleBoilerplate(sec.bodyMd).slice(0, 400));
        }
      }
      const kp = safeJson(ln.key_points, []);
      if (Array.isArray(kp)) chunks.push(kp.filter((x) => typeof x === "string").join(" "));
    }
  } catch { /* ignore if table unavailable */ }

  try {
    const weeks = db.prepare(`
      SELECT title, topics_json, items_json
      FROM moodle_weeks
      WHERE course_id = ?
      ORDER BY week_num
      LIMIT 12
    `).all(courseId);
    for (const w of weeks) {
      if (w.title) chunks.push(w.title);
      const topics = safeJson(w.topics_json, []);
      if (Array.isArray(topics)) chunks.push(topics.filter((t) => typeof t === "string").join(" "));
      const items = safeJson(w.items_json, []);
      if (Array.isArray(items)) {
        for (const it of items.slice(0, 8)) {
          if (it?.title) chunks.push(it.title);
          if (it?.contentText) chunks.push(it.contentText.slice(0, 500));
        }
      }
    }
  } catch { /* ignore if table unavailable */ }

  try {
    const map = getCourseMap(db, courseId)?.map;
    if (Array.isArray(map?.topics)) {
      for (const t of map.topics.slice(0, 12)) {
        if (t?.name) chunks.push(t.name);
        if (t?.summary) chunks.push(t.summary.slice(0, 250));
      }
    }
  } catch { /* ignore */ }

  return detectLanguage(chunks.join(" "));
}

// Applies an explicit language override onto a profile while keeping structure/style consistent.
export function withProfileLanguage(profile, language) {
  const lang = normalizeLanguage(language);
  if (!lang || !profile || profile.language === lang) return profile;
  if (profile.basis === "default") return defaultProfile(lang);
  const d = defaultProfile(lang);
  return {
    ...profile,
    language: lang,
    pointScheme: d.pointScheme,
    tone: d.tone,
    formatting: d.formatting,
    instructions: d.instructions
  };
}

// Resolves the effective language for an exam, preferring the exam's stored option over course profile/detection.
export function resolveExamLanguage(db, exam) {
  const optLang = normalizeLanguage(exam?.options?.language);
  if (optLang) return optLang;
  const cached = exam?.courseId ? getProfile(db, exam.courseId)?.profile : null;
  if (cached && (cached.basis !== "default" || cached.languageSource === "user")) {
    const profLang = normalizeLanguage(cached.language);
    if (profLang) return profLang;
  }
  return exam?.courseId ? courseLanguage(db, exam.courseId) : "en";
}

// Refreshes a stale cached default profile when its language disagrees with newly detected courseLanguage.
// Never overwrites an explicit user language override (languageSource === "user").
export function refreshDefaultProfileIfStale(db, courseId, cached = getProfile(db, courseId)) {
  if (!cached || cached.profile?.basis !== "default" || cached.profile?.languageSource === "user") return cached;
  const detected = courseLanguage(db, courseId);
  if (cached.profile.language === detected) return cached;
  const refreshed = defaultProfile(detected);
  saveProfile(db, courseId, refreshed, cached.sourceHash, cached.promptVersion || profilePrompt.version);
  return getProfile(db, courseId);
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
// Optional `opts.language` ("en" | "fr") overrides the profile language cleanly.
export async function buildProfile(ctx, courseId, { language = null } = {}) {
  const { db } = ctx.storage;
  const resetToAuto = typeof language === "string" && language.trim().toLowerCase() === "auto";
  const explicitLang = normalizeLanguage(language);
  const hash = profileSourceHash(db, courseId);
  const have = getProfile(db, courseId);
  const exercises = docs.listExercises(db, courseId);

  if (have && have.sourceHash === hash) {
    if (have.profile?.basis === "default") {
      if (explicitLang) {
        if (have.profile.language !== explicitLang || have.profile.languageSource !== "user") {
          const overridden = { ...defaultProfile(explicitLang), languageSource: "user" };
          saveProfile(db, courseId, overridden, hash, profilePrompt.version);
          return overridden;
        }
        return have.profile;
      }
      if (!resetToAuto && have.profile.languageSource === "user") return have.profile;
      const desired = courseLanguage(db, courseId, exercises);
      if (have.profile.language !== desired || (resetToAuto && have.profile.languageSource === "user")) {
        const refreshed = defaultProfile(desired);
        saveProfile(db, courseId, refreshed, hash, profilePrompt.version);
        return refreshed;
      }
      return have.profile;
    }
    if (explicitLang && have.profile.language !== explicitLang) {
      const overridden = { ...withProfileLanguage(have.profile, explicitLang), languageSource: "user" };
      saveProfile(db, courseId, overridden, hash, profilePrompt.version);
      return overridden;
    }
    return have.profile;
  }

  const past = exercises.filter((e) => e.sourceType === "past_exam");
  let profile;
  if (!past.length && exercises.length < 5) {
    profile = explicitLang
      ? { ...defaultProfile(explicitLang), languageSource: "user" }
      : defaultProfile(courseLanguage(db, courseId, exercises));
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
    if (explicitLang) profile = { ...withProfileLanguage(profile, explicitLang), languageSource: "user" };
  }
  saveProfile(db, courseId, profile, hash, profilePrompt.version);
  return profile;
}
