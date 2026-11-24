// Lecture notes: per-page notes of a slides/notes document -> sections (map, per window of pages) + overview (reduce).
import { createHash } from "node:crypto";
import * as docs from "../documents.js";
import mapPrompt from "../../prompts/lecture_notes_map.js";
import reducePrompt from "../../prompts/lecture_notes_reduce.js";

export const LECTURE_PROMPT_VERSION = `${mapPrompt.version}.${reducePrompt.version}`;
const WINDOW = 40;
const MAX_WINDOW = 55;   // the last window may be a little longer to avoid a tiny tail

const sha = (s) => createHash("sha256").update(s).digest("hex");

function parse(s, fallback) {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

export function lectureSourceHash(notes) {
  return sha(JSON.stringify(notes.map((n) => [n.page, n.title, n.kind, n.textMd, n.figures])) + LECTURE_PROMPT_VERSION);
}

// Splits notes into windows of 40 pages; a remainder of up to 55 pages stays in one window.
export function windows(notes) {
  const out = [];
  let i = 0;
  while (i < notes.length) {
    const size = notes.length - i <= MAX_WINDOW ? notes.length - i : WINDOW;
    out.push(notes.slice(i, i + size));
    i += size;
  }
  return out;
}

export function getLectureNotes(db, documentId) {
  const r = db.prepare("SELECT * FROM lecture_notes WHERE document_id = ?").get(documentId);
  return r && {
    documentId: r.document_id, courseId: r.course_id, overviewMd: r.overview_md, sections: parse(r.sections, []),
    keyPoints: parse(r.key_points, []), sourceHash: r.source_hash, promptVersion: r.prompt_version, model: r.model
  };
}

// Full Markdown of a lecture: overview, key points, then the sections with their page references.
export function lectureMarkdown(notes, title = "") {
  const out = [];
  if (title) out.push(`# ${title}`, "");
  out.push(notes.overviewMd, "");
  if (notes.keyPoints?.length) out.push("## Key points", "", ...notes.keyPoints.map((k) => `- ${k}`), "");
  for (const s of notes.sections) {
    out.push(`## ${s.title} [p${s.pageFrom}${s.pageTo !== s.pageFrom ? `–${s.pageTo}` : ""}]`, "", s.bodyMd, "");
  }
  return out.join("\n").trim();
}

// ctx: { storage, llm }. Returns { skipped: true } or { windows, sections }.
export async function buildLectureNotes(ctx, documentId) {
  const { db } = ctx.storage;
  const doc = docs.getDocument(db, documentId);
  if (!doc) return { skipped: true };
  const notes = docs.getSlideNotes(db, documentId);
  if (!notes.length) return { skipped: true };
  const hash = lectureSourceHash(notes);
  const existing = getLectureNotes(db, documentId);
  if (existing && existing.sourceHash === hash) return { skipped: true };

  const title = doc.title || doc.filename;
  const sections = [];
  let model = null;
  const wins = windows(notes);
  for (const win of wins) {
    const input = {
      title, filename: doc.filename, total: notes.length,
      pages: win.map((n) => ({ page: n.page, title: n.title, kind: n.kind, textMd: n.textMd, figures: n.figures }))
    };
    const { value, meta } = await ctx.llm.callJson(mapPrompt, input, { courseId: doc.courseId });
    sections.push(...value);
    model = meta?.model ?? model;
  }
  const { value: overview } = await ctx.llm.callJson(reducePrompt, { title, sections }, { courseId: doc.courseId });

  db.prepare(`INSERT OR REPLACE INTO lecture_notes
    (document_id, course_id, overview_md, sections, key_points, source_hash, prompt_version, model, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    documentId, doc.courseId, overview.overviewMd, JSON.stringify(sections), JSON.stringify(overview.keyPoints), hash, LECTURE_PROMPT_VERSION, model, Date.now()
  );
  return { windows: wins.length, sections: sections.length };
}
