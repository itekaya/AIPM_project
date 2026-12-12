// ⌘K / Ctrl+K command palette (obsidian overlay): jump to any course, tab or topic, run an action, or
// search the course material live. Opened by the keyboard shortcut, the #palette-btn button, or a
// window "lt:palette" event (the shell's command-bar trigger).
import { api } from "./api.js";
import { S } from "./strings.js";
import { h, kbd, launchWhiteboard, setHandoff } from "./ui.js";
import { createSlideViewer } from "./slideViewer.js";

const P = () => S.lt.palette;

// Subsequence fuzzy score: higher is better, -1 means no match.
export function fuzzyScore(query, text) {
  const q = String(query || "").toLowerCase().trim();
  const t = String(text || "").toLowerCase();
  if (!q) return 0;
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct * 2 - (t.length - q.length) * 0.1;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - Math.min(9, found - ti);
    ti = found + 1;
  }
  return score;
}

/**
 * @param {{ go: (hash: string) => void, getContext: () => ({view, courseId, tab}), actions?: object }} opts
 * actions (whiteboard only, optional): toggleReference, openDiagram, setMode(mode), openHit(result), toggleMetrics
 */
export function createCommandPalette({ go, getContext, actions = {} }) {
  let overlay = null;
  let input = null;
  let listEl = null;
  let items = [];
  let index = 0;
  let courses = null;
  const topicCache = new Map();
  const topicInFlight = new Map();
  let rebuildToken = 0;
  let searchTimer = 0;
  let searchToken = 0;
  let hits = [];
  let viewer = null;

  async function loadCourses() {
    if (courses) return courses;
    try {
      courses = (await api("/api/courses")).courses || [];
    } catch {
      courses = [];
    }
    return courses;
  }

  async function loadTopics(courseId) {
    if (!courseId) return [];
    if (topicCache.has(courseId)) return topicCache.get(courseId);
    if (topicInFlight.has(courseId)) return topicInFlight.get(courseId);
    const req = api(`/api/courses/${courseId}/map?optional=1`)
      .then((m) => (Array.isArray(m?.map?.topics) ? m.map.topics : []))
      .catch(() => [])
      .then((topics) => {
        topicCache.set(courseId, topics);
        topicInFlight.delete(courseId);
        return topics;
      });
    topicInFlight.set(courseId, req);
    return req;
  }

  async function openCourseTopic(courseId, topic) {
    setHandoff({
      courseId,
      prompt: S.lt.map.askPrompt(topic.name),
      mode: "ask",
      topicId: topic.id,
      topicName: topic.name,
      from: "palette"
    });
    try {
      const tree = await api(`/api/courses/${courseId}`);
      const firstPageId = tree?.notebooks?.[0]?.pages?.[0]?.id;
      if (firstPageId) {
        go(`#/p/${firstPageId}`);
        return;
      }
    } catch {
      // Fall back to Study Plan if course tree lookup fails.
    }
    go(`#/c/${courseId}/study-plan`);
  }

  function staticItems(ctx) {
    const L = P();
    const G = L.groups;
    const out = [{ group: G.actions, label: L.home, hint: "#/", run: () => go("#/") }];
    const cid = ctx.courseId;
    if (cid) {
      const tab = (t, label) => ({ group: G.actions, label, run: () => go(`#/c/${cid}/${t}`) });
      out.push(tab("study-plan", L.studyPlan), tab("materials", L.materials), tab("map", L.map),
        tab("notebooks", L.notebooks), tab("practice", L.practice), tab("ta", L.faculty),
        { group: G.actions, label: L.review, run: () => { location.href = `review.html#c=${cid}`; } },
        { group: G.actions, label: L.train, run: () => { location.href = `review.html#c=${cid}&mode=train`; } });
    }
    out.push({ group: G.actions, label: L.metrics, hint: "Alt M", run: () => actions.toggleMetrics?.() });
    if (ctx.view === "page") {
      out.push(
        { group: G.whiteboard, label: L.reference, run: () => actions.toggleReference?.() },
        { group: G.whiteboard, label: L.diagram, run: () => actions.openDiagram?.() },
        { group: G.whiteboard, label: L.ask, run: () => actions.setMode?.("ask") },
        { group: G.whiteboard, label: L.explain, run: () => actions.setMode?.("explain") });
    }
    return out;
  }

  async function rebuild() {
    const token = ++rebuildToken;
    const ctx = getContext();
    const q = input.value.trim();
    const G = P().groups;
    let cs = [];
    let topicItems = [];
    if (ctx.courseId) {
      const [loadedCourses, topics] = await Promise.all([loadCourses(), loadTopics(ctx.courseId)]);
      cs = loadedCourses;
      topicItems = topics.map((t) => ({
        group: G.topics,
        label: t.name,
        hint: S.lt.map.ask,
        run: () => launchWhiteboard({ courseId: ctx.courseId, prompt: S.lt.map.askPrompt(t.name), topicId: t.id, topicName: t.name, from: "palette", go })
      }));
    } else {
      cs = await loadCourses();
      const topCourses = cs.slice(0, 6);
      const lists = await Promise.all(topCourses.map((c) => loadTopics(c.id)));
      topCourses.forEach((c, ci) => {
        for (const t of lists[ci] || []) {
          topicItems.push({
            group: G.topics,
            label: t.name,
            hint: c.title,
            run: () => openCourseTopic(c.id, t)
          });
        }
      });
    }
    if (token !== rebuildToken || !overlay) return;
    const pool = [
      ...staticItems(ctx),
      ...cs.map((c) => ({ group: G.courses, label: c.title, run: () => go(`#/c/${c.id}`) })),
      ...topicItems,
      ...hits.map((r) => ({
        group: G.search,
        label: r.ref?.title || r.ref?.documentTitle || r.text.slice(0, 60),
        sub: r.text.slice(0, 120),
        hint: r.ref?.page ? `p.${r.ref.page}` : "",
        run: () => openHit(r, ctx)
      }))
    ];
    const scored = q
      ? pool.map((it) => ({ it, s: it.group === G.search ? 1 : fuzzyScore(q, `${it.label} ${it.sub || ""}`) }))
        .filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.it)
      : pool;
    items = scored.slice(0, 40);
    index = Math.min(index, Math.max(0, items.length - 1));
    render();
  }

  function openHit(r, ctx) {
    if (ctx.view === "page" && actions.openHit) return actions.openHit(r);
    if (r.ref?.documentId) {
      viewer = viewer || createSlideViewer({ getCourseId: () => getContext().courseId });
      viewer.open({ documentId: r.ref.documentId, page: r.ref.page || 1 });
    } else if (ctx.courseId) {
      go(`#/c/${ctx.courseId}/materials`);
    }
  }

  function render() {
    if (!listEl) return;
    if (!items.length) {
      listEl.replaceChildren(h("li", { class: "cmdk-empty" }, P().empty));
      return;
    }
    let lastGroup = null;
    const rows = [];
    items.forEach((it, i) => {
      if (it.group !== lastGroup) {
        rows.push(h("li", { class: "cmdk-group", role: "presentation" }, it.group));
        lastGroup = it.group;
      }
      rows.push(h("li", {
        class: `cmdk-item${i === index ? " active" : ""}`,
        role: "option",
        "aria-selected": String(i === index),
        onmousemove: () => { if (index !== i) { index = i; render(); } },
        onclick: () => pick(i)
      },
      h("span", { class: "cmdk-label" }, it.label, it.sub ? h("span", { class: "cmdk-sub" }, it.sub) : null),
      it.hint ? h("span", { class: "cmdk-hint mono" }, it.hint) : null));
    });
    listEl.replaceChildren(...rows);
    listEl.querySelector(".cmdk-item.active")?.scrollIntoView({ block: "nearest" });
  }

  function pick(i) {
    const it = items[i];
    if (!it) return;
    close();
    try {
      it.run();
    } catch {
      // A failed action must never leave the palette half-open.
    }
  }

  function scheduleSearch() {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    const ctx = getContext();
    const cid = ctx?.courseId && ctx.courseId !== "null" && ctx.courseId !== "undefined" ? ctx.courseId : null;
    if (q.length < 3 || !cid || ctx?.view === "courses") {
      hits = [];
      return;
    }
    const token = ++searchToken;
    searchTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/courses/${cid}/search`, { method: "POST", body: { query: q, k: 5 } });
        if (token !== searchToken || !overlay) return;
        hits = res.results || [];
        rebuild();
      } catch {
        hits = [];
      }
    }, 260);
  }

  function onKey(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      index = Math.min(items.length - 1, index + 1);
      render();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      index = Math.max(0, index - 1);
      render();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(index);
    }
  }

  function open() {
    if (overlay) return;
    hits = [];
    index = 0;
    courses = null; // titles may have changed since last time
    input = h("input", { class: "cmdk-input", type: "text", placeholder: P().placeholder, "aria-label": P().open, autocomplete: "off", spellcheck: "false" });
    listEl = h("ul", { class: "cmdk-list", role: "listbox" });
    input.addEventListener("input", () => { index = 0; rebuild(); scheduleSearch(); });
    input.addEventListener("keydown", onKey);
    overlay = h("div", { class: "cmdk-backdrop", onclick: (e) => e.target === overlay && close() },
      h("div", { class: "cmdk", role: "dialog", "aria-label": P().open },
        h("div", { class: "cmdk-head" }, h("span", { class: "cmdk-glyph", "aria-hidden": "true" }, "⌕"), input, kbd("Esc")),
        listEl,
        h("div", { class: "cmdk-foot mono" }, kbd("↑", "↓"), " navigate ", kbd("↵"), " open ", kbd("Esc"), " close")));
    document.body.append(overlay);
    input.focus();
    rebuild();
  }

  function close() {
    clearTimeout(searchTimer);
    searchToken++;
    overlay?.remove();
    overlay = null;
  }

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (overlay) close();
      else open();
    }
  });
  window.addEventListener("lt:palette", open);
  document.getElementById("palette-btn")?.addEventListener("click", open);
  document.getElementById("wb-palette-btn")?.addEventListener("click", open);
  window.addEventListener("hashchange", () => {
    topicCache.clear();
    topicInFlight.clear();
  });

  return { open, close, isOpen: () => Boolean(overlay) };
}
