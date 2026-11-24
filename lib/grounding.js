// Course grounding for a tutor turn: pinned slides (from the circled region) + retrieved excerpts + a short course map.
import * as docs from "./documents.js";
import { getCourseMap, compactMap } from "./knowledge/courseMap.js";
import { retrieve } from "./search/retrieve.js";
import { weakTopics } from "./mastery.js";
import tutorQuery from "../prompts/tutor_query.js";

const MAX_PINNED = 2;
const MAX_TEXT = 1500;

// deps: { storage, llm, pool, logger, config }.
// Returns { sources: [{ label: "S1", text, ref }], mapText, regionPages: ["Lecture 3 p.12"], queryMeta }.
export async function buildContext(deps, { courseId, text, inkImage, regionImage, regionSources }) {
  const { storage, llm, logger = console, config = {} } = deps;
  const { db } = storage;
  const empty = { sources: [], mapText: "", regionPages: [], queryMeta: null };
  if (!db.prepare("SELECT 1 FROM chunks WHERE course_id = ? LIMIT 1").get(courseId)) return empty;

  const maxSources = config.tutor?.maxSources ?? 8;
  const budget = config.tutor?.contextChars ?? 9000;
  const parts = [typeof text === "string" ? text.trim() : ""];
  let queryMeta = null;
  if (inkImage || regionImage) {
    try {
      const { value } = await llm.callJson(tutorQuery, { text, inkImage, regionImage }, { role: "fast", feature: "query", courseId });
      queryMeta = value;
      parts.push(value.search_query, value.ink_reading, value.region_text.slice(0, 300));
    } catch (err) {
      logger.error?.("[grounding] query step failed, using the typed text only:", err?.message);
    }
  }

  const pinned = [];
  const regionPages = [];
  for (const rs of Array.isArray(regionSources) ? regionSources.slice(0, MAX_PINNED) : []) {
    const doc = docs.getDocument(db, rs?.documentId);
    const note = doc && doc.courseId === courseId ? docs.getSlideNote(db, doc.id, rs.page) : null;
    if (!note) continue;
    const documentTitle = doc.title || doc.filename;
    regionPages.push(`${documentTitle} p.${rs.page}`);
    pinned.push({
      text: `${note.title}\n${note.textMd}`.slice(0, MAX_TEXT),
      ref: { documentId: doc.id, page: rs.page, pageTo: rs.page, title: note.title, documentTitle, level: "slide", exerciseId: null }
    });
  }

  const query = parts.filter(Boolean).join(" ");
  let found = [];
  if (query) found = await retrieve(deps, courseId, { query, k: 8 });
  const isPinned = (r) => pinned.some((p) => p.ref.documentId === r.ref.documentId && r.ref.page != null && r.ref.page <= p.ref.page && p.ref.page <= (r.ref.pageTo ?? r.ref.page));
  const results = found.filter((r) => !isPinned(r)).map((r) => ({
    text: r.text.slice(0, MAX_TEXT),
    ref: { documentId: r.ref.documentId, page: r.ref.page, pageTo: r.ref.pageTo, title: r.ref.title, documentTitle: r.ref.documentTitle, level: r.level, exerciseId: r.ref.exerciseId }
  }));

  const sources = [];
  let used = 0;
  for (const s of [...pinned, ...results]) {
    if (sources.length >= maxSources) break;
    if (used + s.text.length > budget && sources.length) break;
    used += s.text.length;
    sources.push({ label: `S${sources.length + 1}`, ...s });
  }

  const m = getCourseMap(db, courseId);
  let mapText = m ? compactMap(m.map, { maxChars: 2000 }) : "";
  const weak = weakTopics(db, courseId);
  if (weak.length) mapText += `${mapText ? "\n" : ""}Weak topics of this student (from mock exams): ${weak.map((t) => t.topicName).join(", ")}`;
  return { sources, mapText, regionPages, queryMeta };
}
