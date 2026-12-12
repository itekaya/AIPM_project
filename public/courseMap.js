// Course view panels: "Course map" (topics, weights, lecture notes, glossary, formulas) and "Search".
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";
import { renderMindMap } from "./mindmap.js";

const POLL_MS = 2000;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;   // conditional children: cond ? el : null
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Modal with a document's lecture notes.
async function showLecture(courseId, docId) {
  const body = h("div", { class: "md" }, "…");
  const close = () => overlay.remove();
  const overlay = h("div", { class: "modal-backdrop", onclick: (e) => e.target === overlay && close() },
    h("div", { class: "modal", role: "dialog" },
      h("button", { type: "button", class: "icon-btn small modal-close", "aria-label": S.cancel, onclick: close }, "×"),
      body));
  document.body.append(overlay);
  try {
    const { markdown } = await api(`/api/courses/${courseId}/lectures/${docId}`);
    body.innerHTML = renderMarkdown(markdown);   // renderMarkdown escapes its input
  } catch (e) {
    body.textContent = e.message;
  }
}

export function renderCourseMap(courseId, courseTitle = "Course") {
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
      const { documents } = await api(`/api/courses/${courseId}/documents`);
      titles = new Map(documents.map((d) => [d.id, d.title || d.filename]));
      counts = new Map(documents.map((d) => [d.id, d.pageCount]));
      const m = await api(`/api/courses/${courseId}/map`);
      mastery = new Map((await api(`/api/courses/${courseId}/mastery`).catch(() => ({ topics: [] }))).topics.map((t) => [t.topicId, t.score]));
      stats = m.stats;
      const stamp = `${m.version}|${[...mastery].join(",")}`;
      if (lastShownVersion !== stamp) {
        lastShownVersion = stamp;
        draw(m.map);
      }
    } catch (e) {
      if (e.status === 404 && !job) status.textContent = S.mapNotBuilt;
      else if (e.status !== 404) {
        setError(errorEl, e);
      }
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
      renderMindMap({ courseId, courseTitle, map, stats, mastery, titles, counts, showLecture: (docId) => showLecture(courseId, docId) }),
      glossary.length ? h("details", {}, h("summary", {}, S.glossary(glossary.length)),
        h("dl", {}, glossary.flatMap((g) => [h("dt", {}, g.term), h("dd", {}, g.definition)]))) : null,
      formulas.length ? h("details", {}, h("summary", {}, S.formulas(formulas.length)),
        h("ul", { class: "formulas" }, formulas.map((f) => h("li", {}, h("strong", {}, f.name), ": ", h("code", {}, f.latex))))) : null
    ].filter(Boolean));
  }

  root.append(h("div", { class: "panel-head" }, h("h2", {}, S.courseMap), rebuild), status, errorEl, content);
  setTimeout(refresh, 0);
  return root;
}

export function renderSearch(courseId) {
  const root = h("section", { class: "course-search" });
  const input = h("input", { type: "search", placeholder: S.searchPlaceholder, "aria-label": S.search });
  const results = h("ul", { class: "results" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const run = async () => {
    const query = input.value.trim();
    if (!query) return;
    errorEl.hidden = true;
    try {
      const { results: found } = await api(`/api/courses/${courseId}/search`, { method: "POST", body: { query, k: 8 } });
      results.replaceChildren(...(found.length ? found.map((r) => h("li", { class: "result" },
        h("span", { class: `badge ${r.level}` }, S.levels[r.level] || r.level),
        h("strong", {}, " ", r.ref.title || r.ref.documentTitle),
        h("span", { class: "card-sub" }, ` ${r.ref.documentTitle}${r.ref.page ? `, p. ${r.ref.page}${r.ref.pageTo && r.ref.pageTo !== r.ref.page ? `–${r.ref.pageTo}` : ""}` : ""}`),
        h("p", {}, r.text.slice(0, 300)))) : [h("li", { class: "view-note" }, S.noResults)]));
    } catch (e) {
      setError(errorEl, e);
    }
  };
  input.addEventListener("keydown", (e) => e.key === "Enter" && run());
  root.append(h("h2", {}, S.search), h("div", { class: "search-row" }, input, h("button", { type: "button", class: "btn", onclick: run }, S.search)), errorEl, results);
  return root;
}
