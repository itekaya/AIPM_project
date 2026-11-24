// Course map: topics with weights, glossary and formulas, built from lecture notes and exercise knowledge.
// Topic ids (t1..tn) stay stable across rebuilds because topics are matched by normalized name.
import { createHash } from "node:crypto";
import * as docs from "../documents.js";
import { getLectureNotes } from "./lectures.js";
import { normalize, tokenize } from "../search/text.js";
import prompt from "../../prompts/course_map.js";

const MAX_EXERCISES = 400;
const sha = (s) => createHash("sha256").update(s).digest("hex");

export function getCourseMap(db, courseId) {
  const r = db.prepare("SELECT * FROM course_maps WHERE course_id = ?").get(courseId);
  if (!r) return null;
  try {
    return { map: JSON.parse(r.map), version: r.version, updatedAt: r.updated_at };
  } catch {
    return null;
  }
}

const nameKey = (name) => tokenize(name).join(" ") || normalize(name);

// Returns one id per name: the old topic's id when the normalized name matches, else a new t<n>.
export function matchTopicIds(oldMap, names) {
  const old = new Map();
  let max = 0;
  for (const t of oldMap?.topics || []) {
    old.set(nameKey(t.name), t.id);
    max = Math.max(max, Number(String(t.id).replace(/\D/g, "")) || 0);
  }
  const used = new Set();
  return names.map((n) => {
    const id = old.get(nameKey(n));
    if (id && !used.has(id)) {
      used.add(id);
      return id;
    }
    let fresh;
    do fresh = `t${++max}`;
    while (used.has(fresh));
    used.add(fresh);
    return fresh;
  });
}

// data: { exercises: [{ sourceType, topicId }], totalSlidePages }. Returns a copy of the map with weights summing to 1.
export function computeWeights(map, data) {
  const exercises = data.exercises || [];
  const past = exercises.filter((e) => e.sourceType === "past_exam");
  const others = exercises.filter((e) => e.sourceType !== "past_exam");
  const covered = new Map();
  for (const t of map.topics) {
    const pages = new Set();
    for (const r of t.slideRefs || []) for (let p = r.pageFrom; p <= r.pageTo; p++) pages.add(`${r.documentId}:${p}`);
    covered.set(t.id, pages.size);
  }
  const totalPages = data.totalSlidePages || [...covered.values()].reduce((a, b) => a + b, 0);
  const raw = map.topics.map((t) => {
    const examShare = past.length ? past.filter((e) => e.topicId === t.id).length / past.length : 0;
    const exerciseShare = others.length ? others.filter((e) => e.topicId === t.id).length / others.length : 0;
    const slideShare = totalPages ? covered.get(t.id) / totalPages : 0;
    if (past.length) return 0.6 * examShare + 0.3 * exerciseShare + 0.1 * slideShare;
    if (others.length) return 0.75 * exerciseShare + 0.25 * slideShare;
    return slideShare;
  });
  const sum = raw.reduce((a, b) => a + b, 0);
  const topics = map.topics.map((t, i) => ({ ...t, weight: sum > 0 ? raw[i] / sum : 1 / map.topics.length }));
  return { ...map, topics };
}

// Short text version for prompts: topic names with one-line summaries, then the top formulas.
export function compactMap(map, { maxChars = 2500 } = {}) {
  const topics = [...map.topics].sort((a, b) => (b.weight || 0) - (a.weight || 0));
  const lines = topics.map((t) => `- ${t.name}${t.summary ? `: ${t.summary.split(/(?<=[.!?])\s/)[0]}` : ""}`);
  const formulas = (map.formulas || []).slice(0, 12).map((f) => `${f.name}: ${f.latex}`);
  let out = lines.join("\n");
  if (formulas.length) out += `\nKey formulas:\n${formulas.join("\n")}`;
  return out.length > maxChars ? `${out.slice(0, maxChars - 1)}…` : out;
}

// Keeps every past-exam exercise, then samples the others evenly up to the limit.
function sampleExercises(list) {
  if (list.length <= MAX_EXERCISES) return list;
  const past = list.filter((e) => e.sourceType === "past_exam").slice(0, MAX_EXERCISES);
  const rest = list.filter((e) => e.sourceType !== "past_exam");
  const room = MAX_EXERCISES - past.length;
  const step = rest.length / Math.max(1, room);
  const picked = room > 0 ? Array.from({ length: Math.min(room, rest.length) }, (_, i) => rest[Math.floor(i * step)]) : [];
  const keep = new Set([...past, ...picked].map((e) => e.id));
  return list.filter((e) => keep.has(e.id));
}

// ctx: { storage, llm }. Returns { skipped: true } or { topics, version }.
export async function buildCourseMap(ctx, courseId) {
  const { db } = ctx.storage;
  const course = db.prepare("SELECT title FROM courses WHERE id = ?").get(courseId);
  if (!course) return { skipped: true };

  const lectureDocs = docs.listDocuments(db, courseId).filter((d) => d.status === "ready" && (d.type === "slides" || d.type === "notes"));
  const lectures = [];
  let totalSlidePages = 0;
  for (const d of lectureDocs) {
    const n = getLectureNotes(db, d.id);
    if (!n) continue;
    totalSlidePages += docs.getSlideNotes(db, d.id).length;
    lectures.push({
      documentId: d.id, title: d.title || d.filename, overview: n.overviewMd,
      sections: n.sections.map((s) => ({ title: s.title, pageFrom: s.pageFrom, pageTo: s.pageTo }))
    });
  }
  const allExercises = docs.listExercises(db, courseId);
  if (!lectures.length && !allExercises.length) return { skipped: true };
  const sampled = sampleExercises(allExercises);

  const hash = sha(JSON.stringify([lectures, sampled.map((e) => [e.id, e.knowledge?.topics || []])]) + prompt.version);
  const old = db.prepare("SELECT map, version, source_hash FROM course_maps WHERE course_id = ?").get(courseId);
  if (old && old.source_hash === hash) return { skipped: true };

  const input = {
    courseTitle: course.title,
    lectures,
    exercises: sampled.map((e) => ({
      id: e.id, sourceType: e.sourceType, label: e.label, topics: e.knowledge?.topics || [], type: e.knowledge?.type, difficulty: e.knowledge?.difficulty
    }))
  };
  const { value } = await ctx.llm.callJson(prompt, input, { courseId });

  let oldMap = null;
  try {
    oldMap = old ? JSON.parse(old.map) : null;
  } catch {
    // treat as no previous map
  }
  const ids = matchTopicIds(oldMap, value.topics.map((t) => t.name));
  const idByName = new Map(value.topics.map((t, i) => [t.name, ids[i]]));
  const topics = value.topics.map((t, i) => ({
    id: ids[i],
    name: t.name,
    summary: t.summary,
    docs: [...new Set(t.lectures.map((l) => l.documentId))],
    slideRefs: t.lectures,
    weight: 0,
    prerequisites: t.prerequisites.map((p) => idByName.get(p)).filter(Boolean)
  }));
  const map = computeWeights({
    topics,
    glossary: value.glossary.map((g) => ({ term: g.term, definition: g.definition, topicId: idByName.get(g.topic) ?? null })),
    formulas: value.formulas.map((f) => ({ name: f.name, latex: f.latex, topicId: idByName.get(f.topic) ?? null }))
  }, {
    totalSlidePages,
    exercises: allExercises.map((e) => ({ sourceType: e.sourceType, topicId: idByName.get(value.exerciseTopics[e.id] ?? "") ?? null }))
  });

  const version = (old?.version ?? 0) + 1;
  db.transaction(() => {
    db.prepare("INSERT OR REPLACE INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(courseId, JSON.stringify(map), version, hash, Date.now());
    for (const e of allExercises) docs.setExerciseTopic(db, e.id, idByName.get(value.exerciseTopics[e.id] ?? "") ?? null);
  })();
  return { topics: topics.length, version };
}
