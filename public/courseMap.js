// Course view panels: "Course map" (topics, weights, lecture notes, glossary, formulas) and "Search".
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";

const POLL_MS = 2000;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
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

export function renderCourseMap(courseId) {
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
      errorEl.textContent = e.message;
      errorEl.hidden = false;
    }
  } }, S.rebuildMap);
  let timer = null;
  let titles = new Map();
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
      const m = await api(`/api/courses/${courseId}/map`);
      mastery = new Map((await api(`/api/courses/${courseId}/mastery`).catch(() => ({ topics: [] }))).topics.map((t) => [t.topicId, t.score]));
      const stamp = `${m.version}|${[...mastery].join(",")}`;
      if (lastShownVersion !== stamp) {
        lastShownVersion = stamp;
        draw(m.map);
      }
    } catch (e) {
      if (e.status === 404 && !job) status.textContent = S.mapNotBuilt;
      else if (e.status !== 404) {
        errorEl.textContent = e.message;
        errorEl.hidden = false;
      }
    }
    if (job) timer = setTimeout(refresh, POLL_MS);
  }

  function draw(map) {
    const names = new Map(map.topics.map((t) => [t.id, t.name]));
    const sorted = [...map.topics].sort((a, b) => b.weight - a.weight);
    const top = sorted[0]?.weight || 1;
    const topics = sorted.map((t) => h("li", { class: "topic" },
      h("div", { class: "topic-head" },
        mastery.has(t.id) ? h("span", { class: `mastery-dot ${mastery.get(t.id) < 0.4 ? "low" : mastery.get(t.id) < 0.7 ? "mid" : "high"}`, title: `${Math.round(mastery.get(t.id) * 100)}%` }) : null,
        h("strong", {}, t.name),
        h("span", { class: "weight", title: S.topicWeight }, h("span", { class: "weight-bar", style: `width:${Math.max(3, Math.round((t.weight / top) * 100))}%` })),
        h("span", { class: "weight-pct" }, `${Math.round(t.weight * 100)}%`)),
      t.summary ? h("p", {}, t.summary) : null,
      t.prerequisites.length ? h("p", { class: "card-sub" }, S.prerequisites, ": ", t.prerequisites.map((p) => names.get(p)).filter(Boolean).join(", ")) : null,
      t.docs.length ? h("p", { class: "topic-lectures" }, t.docs.map((d) => h("button", { type: "button", class: "btn small", onclick: () => showLecture(courseId, d) }, titles.get(d) || S.lecture))) : null));
    const weak = sorted.filter((t) => mastery.has(t.id) && mastery.get(t.id) < 0.6).sort((a, b) => mastery.get(a.id) - mastery.get(b.id));
    content.replaceChildren(
      weak.length ? h("p", { class: "weak-line" }, h("strong", {}, S.weakTopics, ": "), weak.map((t) => t.name).join(", ")) : null,
      h("ul", { class: "topics" }, topics),
      map.glossary.length ? h("details", {}, h("summary", {}, S.glossary(map.glossary.length)),
        h("dl", {}, map.glossary.flatMap((g) => [h("dt", {}, g.term), h("dd", {}, g.definition)]))) : null,
      map.formulas.length ? h("details", {}, h("summary", {}, S.formulas(map.formulas.length)),
        h("ul", { class: "formulas" }, map.formulas.map((f) => h("li", {}, h("strong", {}, f.name), ": ", h("code", {}, f.latex))))) : null
    );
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
      errorEl.textContent = e.message;
      errorEl.hidden = false;
    }
  };
  input.addEventListener("keydown", (e) => e.key === "Enter" && run());
  root.append(h("h2", {}, S.search), h("div", { class: "search-row" }, input, h("button", { type: "button", class: "btn", onclick: run }, S.search)), errorEl, results);
  return root;
}
