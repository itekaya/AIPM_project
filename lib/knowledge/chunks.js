// Searchable chunks (slide, lecture and exercise level) with deterministic ids and content hashes.
import { createHash } from "node:crypto";
import * as docs from "../documents.js";
import { getLectureNotes } from "./lectures.js";
import { getCourseMap } from "./courseMap.js";
import { EXERCISE_TYPES } from "../ingest/detect.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");

// Splits on paragraph boundaries into pieces of at most maxChars (long paragraphs are cut on sentences or hard).
export function splitText(text, maxChars) {
  const out = [];
  let cur = "";
  const flush = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (const para of String(text).split(/\n{2,}/)) {
    if (para.length > maxChars) {
      flush();
      let rest = para;
      while (rest.length > maxChars) {
        const cut = Math.max(rest.lastIndexOf(". ", maxChars), rest.lastIndexOf("\n", maxChars));
        const at = cut > maxChars * 0.4 ? cut + 1 : maxChars;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at);
      }
      cur = rest;
      continue;
    }
    if (cur && cur.length + para.length + 2 > maxChars) flush();
    cur += (cur ? "\n\n" : "") + para;
  }
  flush();
  return out.length ? out : [String(text).trim()];
}

// Rebuilds all chunks of a course. embedModel (e.g. "openrouter/model") decides which chunks need a vector.
// Returns { upserted, deleted, needEmbedding: [chunk ids] }.
export function rebuildChunks(db, courseId, { embedModel = null } = {}) {
  const mapRow = getCourseMap(db, courseId);
  const topics = mapRow?.map.topics || [];
  const topicIdsFor = (documentId, from, to) =>
    topics.filter((t) => (t.slideRefs || []).some((r) => r.documentId === documentId && r.pageFrom <= to && r.pageTo >= from)).map((t) => t.id);

  const wanted = [];   // { id, level, documentId, page, pageTo, exerciseId, title, text, topicIds }
  const readyDocs = docs.listDocuments(db, courseId).filter((d) => d.status === "ready");
  const docTitle = new Map(readyDocs.map((d) => [d.id, d.title || d.filename]));

  for (const d of readyDocs) {
    // Exercise documents are covered by exercise chunks, so their pages are not indexed twice.
    if (!EXERCISE_TYPES.includes(d.type)) {
      for (const n of docs.getSlideNotes(db, d.id)) {
        if (n.kind === "title") continue;
        const figures = n.figures.length ? `\nFigures: ${n.figures.map((f) => `${f.description} — ${f.illustrates}`).join("; ")}` : "";
        const text = `${n.title}\n${n.textMd}${figures}`;
        splitText(text, 1500).forEach((piece, i) => wanted.push({
          id: `slide:${d.id}:${n.page}:${i}`, level: "slide", documentId: d.id, page: n.page, pageTo: n.page,
          title: n.title, text: piece, topicIds: topicIdsFor(d.id, n.page, n.page)
        }));
      }
    }
    const lecture = getLectureNotes(db, d.id);
    if (lecture) {
      lecture.sections.forEach((s, si) => {
        splitText(`${docTitle.get(d.id)} › ${s.title}\n${s.bodyMd}`, 1200).forEach((piece, i) => wanted.push({
          id: `lecture:${d.id}:${si}:${i}`, level: "lecture", documentId: d.id, page: s.pageFrom, pageTo: s.pageTo,
          title: s.title, text: piece, topicIds: topicIdsFor(d.id, s.pageFrom, s.pageTo)
        }));
      });
    }
  }
  for (const e of docs.listExercises(db, courseId)) {
    const text = `${e.label} (${docTitle.get(e.documentId) || ""})\n${e.statementMd}${e.solutionMd ? `\nSolution:\n${e.solutionMd}` : ""}`.slice(0, 3000);
    wanted.push({
      id: `exercise:${e.id}:0`, level: "exercise", documentId: e.documentId, page: e.pages[0] ?? null, pageTo: e.pages.at(-1) ?? null,
      exerciseId: e.id, title: e.label, text, topicIds: e.topicId ? [e.topicId] : []
    });
  }

  const existing = new Map(db.prepare("SELECT id, content_hash, embedding, embed_model FROM chunks WHERE course_id = ?").all(courseId).map((r) => [r.id, r]));
  const insert = db.prepare(`INSERT INTO chunks (id, course_id, level, document_id, page, page_to, exercise_id, title, text, topic_ids, content_hash, embedding, embed_model, updated_at)
    VALUES (@id, @courseId, @level, @documentId, @page, @pageTo, @exerciseId, @title, @text, @topicIds, @hash, NULL, NULL, @now)`);
  const update = db.prepare(`UPDATE chunks SET level=@level, document_id=@documentId, page=@page, page_to=@pageTo, exercise_id=@exerciseId, title=@title,
    text=@text, topic_ids=@topicIds, content_hash=@hash, embedding=NULL, embed_model=NULL, updated_at=@now WHERE id=@id`);
  const setMeta = db.prepare("UPDATE chunks SET title=?, topic_ids=?, page=?, page_to=?, updated_at=? WHERE id=?");
  let upserted = 0;
  const now = Date.now();
  const keep = new Set(wanted.map((c) => c.id));

  db.transaction(() => {
    for (const c of wanted) {
      const row = {
        id: c.id, courseId, level: c.level, documentId: c.documentId ?? null, page: c.page ?? null, pageTo: c.pageTo ?? null,
        exerciseId: c.exerciseId ?? null, title: c.title, text: c.text, topicIds: JSON.stringify(c.topicIds), hash: sha(c.text), now
      };
      const old = existing.get(c.id);
      if (!old) {
        insert.run(row);
        upserted++;
      } else if (old.content_hash !== row.hash) {
        update.run(row);
        upserted++;
      } else {
        // same text: keep the embedding, refresh metadata (topics can change when the map is rebuilt)
        const prev = db.prepare("SELECT title, topic_ids, page, page_to FROM chunks WHERE id = ?").get(c.id);
        if (prev.title !== row.title || prev.topic_ids !== row.topicIds || prev.page !== row.page || prev.page_to !== row.pageTo) {
          setMeta.run(row.title, row.topicIds, row.page, row.pageTo, now, c.id);
        }
      }
    }
    for (const id of existing.keys()) if (!keep.has(id)) db.prepare("DELETE FROM chunks WHERE id = ?").run(id);
  })();

  const deleted = [...existing.keys()].filter((id) => !keep.has(id)).length;
  return { upserted, deleted, needEmbedding: chunkIdsNeedingEmbedding(db, courseId, embedModel) };
}

export function chunkIdsNeedingEmbedding(db, courseId, embedModel) {
  if (!embedModel) return [];
  return db.prepare("SELECT id FROM chunks WHERE course_id = ? AND (embedding IS NULL OR embed_model IS NOT ?) ORDER BY id").all(courseId, embedModel).map((r) => r.id);
}
