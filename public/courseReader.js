// Shared course reader: one place that knows how to show a course document page.
// - Uploaded PDFs: the rendered page image plus an "AI notes" view of the extracted slide notes (notes.textMd).
// - Moodle-synced documents (source "moodle", no page images) and any page that 404s: the lecture notes
//   (GET /api/courses/:id/lectures/:docId) rendered as Markdown. No more 404 dead ends.
// Used by the whiteboard reference drawer (slidePicker.js), the Materials side reader and the course map.
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";
import { h, eyebrow } from "./ui.js";

const C = () => S.lt.reader;
const shaOf = (url) => String(url || "").split("/").pop();

// Cached per course: GET /api/courses/:id/slides (documents with source/hasPages).
const docCache = new Map();
export async function courseDocuments(courseId, { fresh = false } = {}) {
  if (!courseId) return [];
  if (!fresh && docCache.has(courseId)) return docCache.get(courseId);
  const p = api(`/api/courses/${courseId}/slides`).then((r) => r.documents || []).catch((e) => {
    docCache.delete(courseId);
    throw e;
  });
  docCache.set(courseId, p);
  return p;
}
export const forgetDocuments = (courseId) => docCache.delete(courseId);

// createCourseReader({ getCourseId, onAsk(ref), onPin(img), onClose?, compact? })
// -> { el, open({ documentId, page }), openText({ title, text }), next(), prev(), current() }
export function createCourseReader({ getCourseId, onAsk = null, onPin = null, onClose = null } = {}) {
  let state = null;   // { doc, page, count, data, view, kind: "slide" | "lecture" | "text" }
  let token = 0;
  const titleEl = h("strong", { class: "rd-title" });
  const pageEl = h("span", { class: "rd-page num" });
  const prevBtn = h("button", { type: "button", class: "icon-btn small", "aria-label": S.prevPage, onclick: () => prev() }, "‹");
  const nextBtn = h("button", { type: "button", class: "icon-btn small", "aria-label": S.nextPage, onclick: () => next() }, "›");
  const viewSeg = h("div", { class: "segmented small", role: "tablist" });
  const body = h("div", { class: "rd-body" });
  const askBtn = onAsk ? h("button", { type: "button", class: "btn small primary instrument", onclick: () => state && onAsk(refOf()) }, C().ask) : null;
  const pinBtn = onPin ? h("button", { type: "button", class: "btn small", onclick: () => pin() }, C().pin) : null;
  const closeBtn = onClose ? h("button", { type: "button", class: "icon-btn small", "aria-label": S.ui.close, onclick: onClose }, "×") : null;
  const el = h("div", { class: "course-reader" },
    h("div", { class: "rd-head" }, h("div", { class: "rd-titles" }, titleEl, pageEl), h("div", { class: "rd-nav" }, prevBtn, nextBtn, closeBtn)),
    viewSeg, body,
    h("div", { class: "rd-actions" }, askBtn, pinBtn));

  const refOf = () => ({ documentId: state.doc.id, page: state.page || 1, title: state.data?.notes?.title || "", documentTitle: state.doc.title, kind: state.kind });

  function pin() {
    const d = state?.data;
    if (!d?.imageUrl) return;
    onPin({ sha: shaOf(d.imageUrl), url: d.imageUrl, naturalW: d.width, naturalH: d.height, source: { documentId: state.doc.id, page: state.page } });
  }

  function paintSeg(hasNotes) {
    viewSeg.replaceChildren();
    viewSeg.hidden = !(state?.kind === "slide" && hasNotes);
    if (viewSeg.hidden) return;
    for (const [v, label] of [["slide", C().slide], ["notes", C().notes]]) {
      viewSeg.append(h("button", {
        type: "button", class: "seg", role: "tab", "aria-selected": String(state.view === v),
        onclick: () => { state.view = v; paint(); }
      }, label));
    }
  }

  function paint() {
    if (!state) return;
    const d = state.data;
    titleEl.textContent = state.doc.title || C().untitled;
    pageEl.textContent = state.kind === "slide" ? `p. ${state.page}${state.count ? ` / ${state.count}` : ""}` : state.kind === "lecture" ? C().lectureNotes : "";
    prevBtn.disabled = state.kind !== "slide" || state.page <= 1;
    nextBtn.disabled = state.kind !== "slide" || (state.count ? state.page >= state.count : false);
    if (pinBtn) pinBtn.hidden = state.kind !== "slide";
    if (askBtn) askBtn.hidden = !state.doc.id;
    const notes = d?.notes;
    paintSeg(Boolean(notes?.textMd));
    if (state.kind === "slide") {
      if (state.view === "notes" && notes) {
        body.replaceChildren(
          notes.title ? h("h3", {}, notes.title) : null,
          h("div", { class: "md", html: renderMarkdown(notes.textMd || "") }),
          (notes.topics || []).length ? h("div", { class: "chip-row" }, notes.topics.map((t) => h("span", { class: "chip" }, t))) : null);
      } else {
        const img = h("img", { src: d.imageUrl, alt: notes?.title || state.doc.title || "", class: "rd-img" });
        body.replaceChildren(img, notes?.title ? h("p", { class: "rd-caption" }, notes.title) : null);
      }
    } else if (state.kind === "lecture") {
      body.replaceChildren(
        state.doc.source === "moodle" ? h("p", { class: "rd-badge" }, eyebrow(C().moodleNotes)) : null,
        h("div", { class: "md", html: renderMarkdown(d.markdown || "") }));
    } else {
      body.replaceChildren(h("div", { class: "md", html: renderMarkdown(d.text || "") }));
    }
  }

  async function loadLecture(doc, my) {
    const lec = await api(`/api/courses/${getCourseId()}/lectures/${encodeURIComponent(doc.id)}`);
    if (my !== token) return;
    state = { doc, page: 1, count: 0, data: { markdown: lec.markdown, title: lec.title }, view: "notes", kind: "lecture" };
    paint();
  }

  // ref: { documentId, page }. Never throws: shows a calm message when nothing can be shown.
  async function open(ref) {
    const my = ++token;
    body.replaceChildren(h("p", { class: "muted" }, "…"));
    let docs = [];
    try {
      docs = await courseDocuments(getCourseId());
    } catch {
      docs = [];
    }
    const doc = docs.find((x) => x.id === ref.documentId) || { id: ref.documentId, title: ref.documentTitle || ref.title || "", pageCount: 0, source: "upload", hasPages: true };
    const view = state?.view === "notes" ? "notes" : "slide";
    try {
      if (doc.source === "moodle" || doc.hasPages === false) {
        await loadLecture(doc, my);
        return;
      }
      const page = Math.max(1, Number(ref.page) || 1);
      const data = await api(`/api/documents/${encodeURIComponent(doc.id)}/pages/${page}`);
      if (my !== token) return;
      state = { doc, page, count: doc.pageCount || 0, data, view, kind: "slide" };
      paint();
      // Warm the next page image.
      if (state.count > page) api(`/api/documents/${encodeURIComponent(doc.id)}/pages/${page + 1}`).then((n) => { const i = new Image(); i.src = n.imageUrl; }).catch(() => {});
    } catch {
      try {
        await loadLecture(doc, my);
      } catch {
        if (my !== token) return;
        state = { doc, page: ref.page || 1, count: 0, data: { text: ref.text || C().unavailable }, view: "notes", kind: "text" };
        paint();
      }
    }
  }

  // A search hit without a document (e.g. Moodle weekly summaries): show its text.
  function openText({ title = "", text = "", documentId = null }) {
    token++;
    state = { doc: { id: documentId, title }, page: 1, count: 0, data: { text }, view: "notes", kind: "text" };
    paint();
  }

  function next() {
    if (state?.kind === "slide" && (!state.count || state.page < state.count)) open({ documentId: state.doc.id, page: state.page + 1 });
  }
  function prev() {
    if (state?.kind === "slide" && state.page > 1) open({ documentId: state.doc.id, page: state.page - 1 });
  }

  return { el, open, openText, next, prev, current: () => (state ? refOf() : null) };
}

// Hybrid search results as clickable cards: renderHits(results, onPick).
export function renderHits(results, onPick) {
  if (!results?.length) return h("p", { class: "muted" }, S.noResults);
  return h("ul", { class: "hit-list" }, results.map((r) => {
    const ref = r.ref || {};
    const where = r.level === "slide" ? `${S.levels.slide} · p. ${ref.page ?? "?"}` : r.level === "lecture" ? S.levels.lecture : `${S.levels.exercise}${ref.title ? ` · ${ref.title}` : ""}`;
    return h("li", {}, h("button", { type: "button", class: "hit", onclick: () => onPick(r) },
      h("span", { class: `hit-kind k-${r.level}` }, where),
      h("strong", {}, ref.documentTitle || ref.title || ""),
      h("span", { class: "hit-text" }, String(r.text || "").replace(/\s+/g, " ").slice(0, 180))));
  }));
}

// Opens a search hit in a reader.
export function openHit(reader, r) {
  const ref = r.ref || {};
  if (ref.documentId) reader.open({ documentId: ref.documentId, page: ref.page || 1, text: r.text, title: ref.title });
  else reader.openText({ title: ref.title || ref.documentTitle || "", text: r.text });
}
