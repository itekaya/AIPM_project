// Course view panels: Living Knowledge Atlas ("Course map") and hybrid course "Search"
// with zero-404 Course Reader modal integration for both uploaded PDFs and Moodle synthetic docs.
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderTex } from "./markdown.js";
import { renderMindMap } from "./mindmap.js";
import { createCourseReader, renderHits, openHit } from "./courseReader.js";
import { h, launchWhiteboard } from "./ui.js";

const POLL_MS = 2000;

// Opens a document or search hit inside a clean modal wrapping the shared Course Reader (zero 404s on Moodle docs).
function openCourseModal(courseId, openFn, { openWhiteboard = null, go = null } = {}) {
  let overlay = null;
  let reader = null;
  const close = () => {
    overlay?.remove();
    overlay = null;
    reader = null;
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e) => {
    if (!overlay) return;
    if (e.key === "Escape") { e.stopPropagation(); close(); }
    else if (e.key === "ArrowRight") reader?.next();
    else if (e.key === "ArrowLeft") reader?.prev();
  };
  reader = createCourseReader({
    getCourseId: () => courseId,
    onAsk: (r) => {
      close();
      const where = r.kind === "slide" ? `${r.documentTitle || "slide"} (p. ${r.page})` : (r.documentTitle || "these lecture notes");
      launchWhiteboard({
        courseId,
        prompt: `Help me understand ${where} step by step.`,
        mode: "ask",
        from: "course-search",
        openWhiteboard,
        go
      });
    },
    onClose: close
  });
  overlay = h("div", { class: "modal-backdrop", onclick: (e) => e.target === overlay && close() },
    h("div", { class: "modal viewer reader-modal", role: "dialog", "aria-label": S.openSlide }, reader.el));
  document.body.append(overlay);
  document.addEventListener("keydown", onKey, true);
  openFn(reader);
}

// nav: { go, openWhiteboard, selectTab } (passed by shell.js)
export function renderCourseMap(courseId, courseTitle = "Course", nav = {}) {
  const { go = null, openWhiteboard = null, selectTab = null } = nav || {};
  const root = h("section", { class: "course-map" });
  const status = h("p", { class: "view-note" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const content = h("div", {});
  const rebuild = h("button", { type: "button", class: "btn small", onclick: async () => {
    errorEl.hidden = true;
    try {
      await api(`/api/courses/${courseId}/consolidate`, { method: "POST" });
      refresh();
    } catch (e) {
      setError(errorEl, e);
    }
  } }, S.rebuildMap);

  let timer = null;
  let titles = new Map();
  let counts = new Map();
  let stats = null;
  let lastShownVersion = null;
  let mastery = new Map();
  let masteryEvidence = new Map();
  let studyPlan = null;
  let cards = [];

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    let active = [];
    try {
      ({ jobs: active } = await api(`/api/courses/${courseId}/jobs?active=1`));
    } catch {
      // keep going: the map itself may still load
    }
    const job = active.find((j) => j.kind === "consolidate_course");
    rebuild.disabled = Boolean(job);
    status.textContent = job ? S.mapBuilding(job.stage, job.done, job.total) : "";
    try {
      const [{ documents }, m, masteryRes, spRes, cardsRes] = await Promise.all([
        api(`/api/courses/${courseId}/documents`),
        api(`/api/courses/${courseId}/map`),
        api(`/api/courses/${courseId}/mastery`).catch(() => ({ topics: [] })),
        api(`/api/courses/${courseId}/study-plan`).catch(() => null),
        api(`/api/courses/${courseId}/cards`).catch(() => ({ cards: [] }))
      ]);
      titles = new Map((documents || []).map((d) => [d.id, d.title || d.filename]));
      counts = new Map((documents || []).map((d) => [d.id, d.pageCount]));
      const mTopics = masteryRes?.topics || [];
      mastery = new Map(mTopics.map((t) => [t.topicId, t.score]));
      masteryEvidence = new Map(mTopics.map((t) => [t.topicId, t.evidence ?? 1]));
      studyPlan = spRes;
      cards = cardsRes?.cards || [];
      stats = m.stats;
      const stamp = `${m.version}|${[...mastery].join(",")}|${cards.length}|${studyPlan?.weeks?.length || 0}`;
      if (lastShownVersion !== stamp) {
        lastShownVersion = stamp;
        draw(m.map);
      }
    } catch (e) {
      if (e.status === 404 && !job) status.textContent = S.mapNotBuilt;
      else if (e.status !== 404) setError(errorEl, e);
    }
    if (job) timer = setTimeout(refresh, POLL_MS);
  }

  function draw(map) {
    const sorted = [...map.topics].sort((a, b) => b.weight - a.weight);
    const weak = sorted.filter((t) => mastery.has(t.id) && mastery.get(t.id) < 0.6).sort((a, b) => mastery.get(a.id) - mastery.get(b.id));
    const glossary = Array.isArray(map.glossary) ? map.glossary : [];
    const formulas = Array.isArray(map.formulas) ? map.formulas : [];
    content.replaceChildren(...[
      weak.length ? h("p", { class: "weak-line" }, h("strong", {}, S.weakTopics, ": "), weak.map((t) => t.name).join(", ")) : null,
      renderMindMap({
        courseId,
        courseTitle,
        map,
        stats,
        mastery,
        masteryEvidence,
        titles,
        counts,
        studyPlan,
        cards,
        go,
        openWhiteboard,
        selectTab,
        showLecture: (docId) => openCourseModal(courseId, (reader) => reader.open({ documentId: docId, page: 1, documentTitle: titles.get(docId) || "" }), { openWhiteboard, go })
      }),
      glossary.length ? h("details", { class: "cm-details" }, h("summary", {}, S.glossary(glossary.length)),
        h("dl", {}, glossary.flatMap((g) => [h("dt", {}, g.term), h("dd", {}, g.definition)]))) : null,
      formulas.length ? h("details", { class: "cm-details" }, h("summary", {}, S.formulas(formulas.length)),
        h("ul", { class: "formulas" }, formulas.map((f) => h("li", {},
          h("strong", {}, f.name), ": ",
          h("span", { class: "cm-formula-tex", title: f.latex, html: renderTex(f.latex, false) }))))) : null
    ].filter(Boolean));
  }

  root.append(h("div", { class: "panel-head" }, h("h2", {}, S.courseMap), rebuild), status, errorEl, content);
  setTimeout(refresh, 0);
  return root;
}

export function renderSearch(courseId) {
  const root = h("section", { class: "course-search" });
  const input = h("input", { type: "search", placeholder: S.searchPlaceholder, "aria-label": S.search });
  const resultsWrap = h("div", { class: "cm-search-results" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const run = async () => {
    const query = input.value.trim();
    if (!query) {
      resultsWrap.replaceChildren();
      return;
    }
    errorEl.hidden = true;
    try {
      const { results: found } = await api(`/api/courses/${courseId}/search`, { method: "POST", body: { query, k: 8 } });
      resultsWrap.replaceChildren(renderHits(found, (hit) => {
        openCourseModal(courseId, (reader) => openHit(reader, hit));
      }));
    } catch (e) {
      setError(errorEl, e);
    }
  };
  input.addEventListener("keydown", (e) => e.key === "Enter" && run());
  root.append(
    h("h2", {}, S.search),
    h("div", { class: "search-row" }, input, h("button", { type: "button", class: "btn", onclick: run }, S.search)),
    errorEl,
    resultsWrap);
  return root;
}
