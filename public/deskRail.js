// Spatial Desk, left wing: the COURSE SPINE.
// A physical syllabus you can touch: a vertical semester timeline whose spine line is a heat ribbon
// (one glowing node per week, coloured by mastery light), expandable weeks with a scrubbable page sheet,
// draggable pages (drag onto the paper = pin), click = read in the Reader, Alt-click = ask Prof Hoo.
// Linked context: the rail emits `context` (source "rail") and re-centres itself whenever any other
// pane emits one; it lights the weeks Prof Hoo just cited and re-heats when mastery changes.
// Collapsed (pane < 120px, container query) it becomes a slim live heat strip, never nothing.
//
//   mountRail(el, { courseId, pageId?, bus?, api? }) -> { update(ctx), destroy() }
import { h, svg, masteryTone } from "./ui.js";
import { api as apiDefault, uploadBlob } from "./api.js";
import { courseDocuments } from "./courseReader.js";
import { bus as busDefault } from "./deskBus.js";

const L = {
  kicker: "Course spine",
  search: "Search slides, notes, exercises",
  searching: "Searching…",
  noHits: "Nothing in this course matches yet.",
  ready: "ready",
  exam: "Exam",
  days: (n) => `${n} d`,
  noExam: "No exam date",
  next: "Next up",
  pages: "pages",
  empty: "Nothing synced for this week yet.",
  loadFail: "The course spine could not load. Check that the server is running.",
  hintIdle: "Click read · drag onto paper · ⌥ click ask Hoo",
  hintItem: (w, p) => `W${pad(w)}${p ? ` · p.${p}` : ""} · click read · drag pin · ⌥ ask`,
  cited: "Cited",
  open: "Read",
  pin: "Pin to paper",
  ask: "Ask Prof Hoo",
  pinned: "Pinned to the paper",
  dropHere: "Release to pin",
  askPrompt: (title, w, wt) => `Help me understand "${title}"${w ? ` (Week ${w}${wt ? `: ${wt}` : ""})` : ""}. Start by asking me what I already know.`,
  taskPrompt: (t) => `Let's do this together: ${t}. Guide me step by step, don't give me the answer.`,
  explainPrompt: (t) => `I want to explain this back to you: ${t}. Ask me to start and tell me what I miss.`,
  library: "Library",
  results: (n) => `${n} match${n === 1 ? "" : "es"}`
};
const pad = (n) => String(n ?? "").padStart(2, "0");
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- glyphs (stroke icons, currentColor) ----------
const GLYPH = {
  slides: [["rect", { x: 2.5, y: 3.5, width: 11, height: 7.5, rx: 1 }], ["path", { d: "M8 11v2.5M5.5 13.5h5" }]],
  exercises: [["path", { d: "M3.5 2.5h7l2 2v9h-9z" }], ["path", { d: "M5.5 8l1.6 1.6L10.5 6.2" }]],
  notes: [["path", { d: "M3.5 2.5h9v11h-9z" }], ["path", { d: "M5.5 5.5h5M5.5 8h5M5.5 10.5h3" }]],
  exam: [["circle", { cx: 8, cy: 8.5, r: 5 }], ["path", { d: "M8 6v2.7l1.8 1.1M6.5 2h3" }]],
  explain: [["path", { d: "M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0.5a2 2 0 0 1-2-2z" }]],
  reading: [["path", { d: "M2.5 3.5c2 0 4 .4 5.5 1.5 1.5-1.1 3.5-1.5 5.5-1.5v9c-2 0-4 .4-5.5 1.5-1.5-1.1-3.5-1.5-5.5-1.5zM8 5v9" }]],
  exercise: null,
  search: [["circle", { cx: 7, cy: 7, r: 4.2 }], ["path", { d: "M10.2 10.2l3.3 3.3" }]],
  pin: [["path", { d: "M9.5 2.5l4 4-2.2.8-2.6 2.6.3 2.6-1 1-2.4-2.4-3 3M6.6 6.1l2.6-2.6.3-1" }]],
  open: [["path", { d: "M3 3.5h4l1 1h5v8H3z" }], ["path", { d: "M3 6.5h10" }]],
  ask: [["path", { d: "M8 13.5c3 0 5.5-2.2 5.5-5S11 3.5 8 3.5 2.5 5.7 2.5 8.5c0 1.1.4 2.1 1 3l-.5 2 2.2-.6c.8.4 1.8.6 2.8.6z" }], ["path", { d: "M6.6 7.2a1.5 1.5 0 1 1 2 1.4c-.4.2-.6.5-.6.9M8 11v.01" }]],
  lecture: null
};
GLYPH.exercise = GLYPH.exercises;
GLYPH.lecture = GLYPH.notes;
GLYPH.slide = GLYPH.slides;
function glyph(name, cls = "rl-glyph") {
  const parts = GLYPH[name] || GLYPH.notes;
  return svg("svg", { viewBox: "0 0 16 16", width: 16, height: 16, class: cls, "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": 1.3, "stroke-linecap": "round", "stroke-linejoin": "round" },
    parts.map(([t, a]) => svg(t, a)));
}

const TONE_HEX = { strong: "#10D38E", review: "#F2A33A", weak: "#FF5A4E", unassessed: "#566074" };

// ---------- data model ----------
async function loadCourse(api, courseId) {
  const get = (p) => api(p).catch(() => null);
  const [mw, plan, docs, map, mastery, ex] = await Promise.all([
    get(`/api/courses/${courseId}/moodle-weeks`),
    get(`/api/courses/${courseId}/study-plan`),
    courseDocuments(courseId, { fresh: true }).catch(() => []),
    get(`/api/courses/${courseId}/map`),
    get(`/api/courses/${courseId}/mastery`),
    get(`/api/courses/${courseId}/exercises`)
  ]);
  return buildModel({ moodleWeeks: mw?.weeks || [], plan, docs: docs || [], topics: map?.map?.topics || [], mastery: mastery?.topics || [], exercises: ex?.exercises || [] });
}

export function buildModel({ moodleWeeks, plan, docs, topics, mastery, exercises }) {
  const planWeeks = plan?.weeks || [];
  const masteryBy = new Map(mastery.map((m) => [m.topicId, m]));
  // Base list: Moodle weeks -> study-plan weeks -> map topics -> documents.
  let base;
  if (moodleWeeks.length) base = moodleWeeks.map((w) => ({ num: w.weekNum, title: w.title, moodle: w.items || [] }));
  else if (planWeeks.length) base = planWeeks.map((w) => ({ num: w.weekNum, title: w.title, moodle: [] }));
  else if (topics.length) base = topics.map((t, i) => ({ num: i + 1, title: t.name, moodle: [] }));
  else base = docs.map((d, i) => ({ num: i + 1, title: d.title || d.filename, moodle: [] }));
  base.sort((a, b) => a.num - b.num);

  const weeks = base.map((b, i) => ({
    index: i, num: b.num, title: b.title || `Week ${b.num}`, moodle: b.moodle,
    docs: [], topic: null, tasks: [], exercises: [], pct: null, assessed: false, tone: "unassessed", cited: new Set()
  }));
  const byNum = new Map(weeks.map((w) => [w.num, w]));
  const byTitle = new Map(weeks.map((w) => [norm(w.title), w]));

  // Topic <-> week: same name, else same position when counts match.
  topics.forEach((t, i) => {
    const w = byTitle.get(norm(t.name)) || (topics.length === weeks.length ? weeks[i] : null);
    if (w && !w.topic) w.topic = t;
  });
  // Document -> week: "Week N" in the filename, a topic that lists it, or a matching title.
  const docWeek = new Map();
  const loose = [];
  for (const d of docs) {
    const m = /week\s*(\d+)/i.exec(d.filename || "") || /week\s*(\d+)/i.exec(d.title || "");
    let w = m ? byNum.get(Number(m[1])) : null;
    if (!w) w = weeks.find((x) => x.topic?.docs?.includes(d.id)) || byTitle.get(norm(d.title)) || null;
    if (w) { w.docs.push(d); docWeek.set(d.id, w); } else loose.push(d);
  }
  for (const w of weeks) if (w.topic) for (const id of w.topic.docs || []) if (!docWeek.has(id)) docWeek.set(id, w);
  for (const e of exercises) { const w = docWeek.get(e.documentId); if (w) w.exercises.push(e); }

  for (const pw of planWeeks) {
    const w = byNum.get(pw.weekNum) || byTitle.get(norm(pw.title));
    if (!w) continue;
    w.tasks = (pw.items || []).filter((t) => !t.completed);
    w.done = (pw.items || []).filter((t) => t.completed).length;
    w.total = (pw.items || []).length;
    if (pw.hasMastery) { w.pct = pw.readinessPct; w.assessed = true; }
  }
  for (const w of weeks) {
    const m = w.topic && masteryBy.get(w.topic.id);
    if (!w.assessed && m && m.evidence > 0) { w.pct = Math.round(Number(m.score) * 100); w.assessed = true; }
    w.tone = masteryTone(w.pct, { assessed: w.assessed });
    w.pages = pagesOf(w);
  }
  return {
    courseTitle: plan?.courseTitle || "",
    examDate: plan?.examDate || null,
    daysUntilExam: plan?.daysUntilExam ?? null,
    readinessPct: plan?.assessed ? plan.readinessPct : null,
    weeks, docWeek, loose, topics
  };
}

// The pages of a week, in syllabus order. Moodle documents are one page per Moodle item (lecture [pN]).
function pagesOf(w) {
  const out = [];
  for (const d of w.docs) {
    if (d.source === "moodle" || d.hasPages === false) {
      const n = Math.max(1, d.pageCount || w.moodle.length || 1);
      for (let p = 1; p <= n; p++) {
        const it = w.moodle[p - 1];
        out.push({ doc: d, page: p, title: it?.title || d.title, type: it?.type || d.type || "notes", image: false, url: it?.url || null });
      }
    } else {
      const n = Math.max(1, d.pageCount || 1);
      for (let p = 1; p <= n; p++) out.push({ doc: d, page: p, title: d.title, type: d.type === "exercises" ? "exercises" : "slides", image: true });
    }
  }
  if (!out.length) for (const it of w.moodle) out.push({ doc: null, page: null, title: it.title, type: it.type || "notes", image: false, url: it.url });
  return out;
}

// ---------- page images + generated syllabus cards (for pinning Moodle pages that have no image) ----------
const pageCache = new Map();
function pageData(api, docId, page) {
  const key = `${docId}:${page}`;
  if (!pageCache.has(key)) pageCache.set(key, api(`/api/documents/${encodeURIComponent(docId)}/pages/${page}`).catch((e) => { pageCache.delete(key); throw e; }));
  return pageCache.get(key);
}

const cardCache = new Map();
async function syllabusCard({ title, type, weekNum, weekTitle, page, courseTitle, tone }) {
  const key = [title, type, weekNum, page, tone].join("|");
  if (cardCache.has(key)) return cardCache.get(key);
  const p = (async () => {
    try { await Promise.all([document.fonts?.load?.("600 48px Newsreader"), document.fonts?.load?.("500 20px 'JetBrains Mono'"), document.fonts?.load?.("500 24px 'Instrument Sans'")]); } catch { /* fonts optional */ }
    const W = 960, H = 600;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d");
    const grad = g.createRadialGradient(W * 0.45, H * 0.35, 40, W * 0.5, H * 0.5, W * 0.75);
    grad.addColorStop(0, "#FDFCF8"); grad.addColorStop(1, "#ECEAE2");
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    g.fillStyle = TONE_HEX[tone] || "#1B4FFF"; g.fillRect(0, 0, 12, H);
    g.fillStyle = "#7A8291"; g.font = "500 20px 'JetBrains Mono', ui-monospace, monospace";
    const kick = [`WEEK ${pad(weekNum)}`, String(type || "notes").toUpperCase(), page ? `P.${page}` : null].filter(Boolean).join("  ·  ");
    g.fillText(kick, 64, 84);
    g.fillStyle = "#121417"; g.font = "600 50px Newsreader, Georgia, serif";
    const lines = wrap(g, title || "", W - 128, 4);
    lines.forEach((ln, i) => g.fillText(ln, 64, 168 + i * 62));
    g.fillStyle = "#4B5260"; g.font = "500 24px 'Instrument Sans', system-ui, sans-serif";
    wrap(g, weekTitle || "", W - 128, 2).forEach((ln, i) => g.fillText(ln, 64, 168 + lines.length * 62 + 26 + i * 32));
    g.strokeStyle = "rgba(18,20,23,0.12)"; g.lineWidth = 2; g.beginPath(); g.moveTo(64, H - 92); g.lineTo(W - 64, H - 92); g.stroke();
    g.fillStyle = "#7A8291"; g.font = "500 18px 'JetBrains Mono', ui-monospace, monospace";
    g.fillText(`${(courseTitle || "").toUpperCase()}  ·  FROM THE COURSE SPINE`, 64, H - 52);
    const blob = await new Promise((res) => c.toBlob(res, "image/png"));
    const up = await uploadBlob(blob);
    return { imageUrl: up.url, width: W / 2, height: H / 2 };
  })();
  cardCache.set(key, p);
  p.catch(() => cardCache.delete(key));
  return p;
}
function wrap(g, text, maxW, maxLines) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (g.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, "…");
  return lines;
}

// ======================================================================================
export function mountRail(el, ctx = {}) {
  const bus = ctx.bus || busDefault;
  const api = ctx.api || apiDefault;
  let courseId = ctx.courseId || null;
  let model = null;
  let activeWeek = null;      // week object
  let activePage = null;      // { documentId, page }
  let openWeek = null;        // expanded week
  let token = 0;
  let searchToken = 0;
  let searchTimer = 0;
  let refreshTimer = 0;
  let hits = null;            // { query, results } when searching
  const offs = [];
  const weekEls = new Map();  // week.num -> { li, head, body, heat, pct, strip }

  el.classList.add("rail");
  el.setAttribute("data-rail", "");

  // ----- static chrome -----
  const titleEl = h("h2", { class: "rl-title" });
  const readyEl = h("span", { class: "rl-ready num" });
  const examEl = h("span", { class: "rl-exam-chip num" });
  const searchInput = h("input", { type: "search", class: "rl-search-input", placeholder: L.search, "aria-label": L.search, spellcheck: "false", autocomplete: "off" });
  const searchBox = h("label", { class: "rl-search" }, glyph("search", "rl-search-icon"), searchInput, h("kbd", { class: "rl-kbd" }, "/"));
  const head = h("header", { class: "rl-head" },
    h("div", { class: "rl-kicker" }, h("span", { class: "rl-led" }), L.kicker),
    titleEl,
    h("div", { class: "rl-meta" }, readyEl, examEl),
    searchBox);
  const bead = h("div", { class: "rl-bead", "aria-hidden": "true" });
  const list = h("ol", { class: "rl-weeks", role: "tree", "aria-label": L.kicker });
  const timeline = h("div", { class: "rl-timeline" }, bead, list);
  const results = h("div", { class: "rl-results", hidden: true, role: "listbox" });
  const scroll = h("div", { class: "rl-scroll" }, timeline, results);
  const hint = h("footer", { class: "rl-hint num" }, L.hintIdle);
  const stripList = h("ol", { class: "rl-strip-weeks" });
  const stripBead = h("div", { class: "rl-strip-bead", "aria-hidden": "true" });
  const stripExam = h("div", { class: "rl-strip-exam num" });
  const stripExpand = h("button", {
    type: "button", class: "rl-strip-expand", "aria-label": L.search, title: `${L.search} ( [ )`,
    onclick: () => { ctx.desk?.toggle?.("left"); setTimeout(() => searchInput.focus(), 460); }
  }, glyph("search"));
  const strip = h("nav", { class: "rl-strip", "aria-label": L.kicker }, stripExpand, h("div", { class: "rl-strip-track" }, stripBead, stripList), stripExam);
  const body = h("div", { class: "rl-body" }, head, scroll, hint);
  el.replaceChildren(body, strip);

  // ----- helpers -----
  const weekOfDoc = (docId) => (docId && model?.docWeek.get(docId)) || null;
  const weekRef = (w) => ({ topicId: w.topic?.id, topicName: w.topic?.name || w.title, weekIndex: w.index, weekNum: w.num });

  function emitContext(extra) {
    bus.emit("context", { courseId, source: "rail", ...extra });
  }
  function setHint(text) { hint.textContent = text || L.hintIdle; }

  // ===================== rendering =====================
  function renderAll() {
    weekEls.clear();
    titleEl.textContent = model.courseTitle || "";
    readyEl.replaceChildren(
      h("span", { class: `rl-dot tone-${masteryTone(model.readinessPct, { assessed: model.readinessPct != null })}` }),
      model.readinessPct != null ? `${model.readinessPct}% ${L.ready}` : "—");
    examEl.textContent = model.examDate ? `${L.exam} ${fmtShort(model.examDate)} · ${L.days(model.daysUntilExam ?? "?")}` : L.noExam;
    list.replaceChildren();
    stripList.replaceChildren();
    model.weeks.forEach((w, i) => {
      const next = model.weeks[i + 1];
      const li = renderWeek(w, next);
      list.append(li);
      stripList.append(renderStripWeek(w));
    });
    // Exam terminus at the end of the spine.
    list.append(h("li", { class: "rl-terminus", role: "none" },
      h("span", { class: "rl-node rl-node-exam" }),
      h("div", { class: "rl-terminus-text" },
        h("span", { class: "rl-mono" }, model.examDate ? `${L.exam} · ${fmtShort(model.examDate)}` : L.noExam),
        model.daysUntilExam != null ? h("strong", { class: "rl-countdown num" }, `${model.daysUntilExam}`, h("small", {}, " days")) : null)));
    stripExam.textContent = model.daysUntilExam != null ? `${model.daysUntilExam}D` : "—";
    if (model.loose.length) list.append(renderLibrary(model.loose));
    if (activeWeek) activeWeek = model.weeks.find((w) => w.num === activeWeek.num) || null;
    if (openWeek) openWeek = model.weeks.find((w) => w.num === openWeek.num) || null;
    paintActive({ scroll: false });
  }

  function heatCells(w) {
    const n = Math.max(1, w.pages.length || w.moodle.length || 1);
    const cells = h("span", { class: `rl-heat tone-${w.tone}`, "aria-hidden": "true" });
    const lit = w.assessed ? Math.round((w.pct / 100) * n) : 0;
    for (let i = 0; i < Math.min(n, 14); i++) {
      const p = w.pages[i];
      cells.append(h("i", { class: `${i < lit ? "on" : ""} t-${p?.type || "notes"}`, style: `--i:${i}` }));
    }
    return cells;
  }

  function renderWeek(w, next) {
    const pct = h("span", { class: "rl-pct num" }, w.assessed ? `${w.pct}` : "—");
    const heat = heatCells(w);
    const cite = h("span", { class: "rl-cite num", hidden: true }, L.cited);
    const headBtn = h("button", {
      type: "button", class: "rl-week-head", role: "treeitem", "aria-expanded": "false",
      onclick: (e) => { if (e.altKey) return askAbout({ title: w.title, weekNum: w.num, weekTitle: "" }); pickWeek(w, { toggle: true }); },
      onmouseenter: () => setHint(`W${pad(w.num)} · ${w.assessed ? `${w.pct}% ${L.ready}` : "not assessed yet"} · ${w.pages.length} ${L.pages}`),
      onmouseleave: () => setHint()
    },
    h("span", { class: "rl-node", "aria-hidden": "true" }),
    h("span", { class: "rl-wnum num" }, `W${pad(w.num)}`),
    h("span", { class: "rl-wmain" }, h("span", { class: "rl-wtitle" }, w.title), heat),
    h("span", { class: "rl-wside" }, pct, cite));
    const bodyEl = h("div", { class: "rl-week-body", role: "group" });
    const li = h("li", {
      class: `rl-week tone-${w.tone}`, "data-week": w.num, role: "none",
      style: `--tone:${TONE_HEX[w.tone]};--tone-next:${TONE_HEX[next?.tone || w.tone]}`
    }, headBtn, bodyEl);
    weekEls.set(w.num, { li, head: headBtn, body: bodyEl, heat, pct, cite });
    return li;
  }

  function renderStripWeek(w) {
    const b = h("button", {
      type: "button", class: `rl-strip-week tone-${w.tone}`, "data-week": w.num,
      "aria-label": `Week ${w.num}: ${w.title}${w.assessed ? `, ${w.pct}% ready` : ""}`, title: `W${pad(w.num)} · ${w.title}`,
      style: `--pct:${w.assessed ? w.pct : 0};--tone:${TONE_HEX[w.tone]}`,
      onclick: () => pickWeek(w, { toggle: false })
    }, h("span", { class: "rl-strip-num num" }, pad(w.num)), h("span", { class: "rl-strip-bar" }, h("i")), h("span", { class: "rl-strip-cite" }));
    const li = h("li", {}, b);
    return li;
  }

  // ----- expanded week: the scrubbable sheet + page rows + next tasks -----
  function renderWeekBody(w) {
    const parts = [];
    const sheetPages = w.pages.filter((p) => p.doc);
    if (sheetPages.length) parts.push(renderSheet(w, sheetPages));
    if (w.pages.length) {
      parts.push(h("ol", { class: "rl-pages" }, w.pages.map((p) => renderPageRow(w, p))));
    } else parts.push(h("p", { class: "rl-empty" }, L.empty));
    for (const e of w.exercises.slice(0, 6)) parts.push(renderExerciseRow(w, e));
    const tasks = w.tasks.slice(0, 3);
    if (tasks.length) {
      parts.push(h("div", { class: "rl-next" },
        h("div", { class: "rl-sub num" }, L.next),
        tasks.map((t) => h("button", {
          type: "button", class: `rl-task k-${t.kind}`,
          onclick: (e) => runTask(w, t, e),
          onmouseenter: () => setHint(`${String(t.kind).toUpperCase()} · ${t.estMinutes || "?"} MIN · click to start`),
          onmouseleave: () => setHint()
        }, glyph(t.kind), h("span", { class: "rl-task-title" }, cleanTask(t.title)), h("span", { class: "rl-task-min num" }, `${t.estMinutes || "?"}′`)))));
    }
    return parts;
  }

  function cleanTask(t) { return String(t || "").replace(/^(Timed mock exam drill|Practice with Prof Hoo|Explain-it-back session|Review slides):\s*/i, (m) => `${m.split(":")[0]} · `); }

  function renderSheet(w, pages) {
    let idx = Math.max(0, pages.findIndex((p) => activePage && p.doc.id === activePage.documentId && p.page === activePage.page));
    const kicker = h("span", { class: "rl-sheet-kicker num" });
    const ttl = h("span", { class: "rl-sheet-title" });
    const img = h("img", { class: "rl-sheet-img", alt: "", draggable: "false", hidden: true });
    const lines = h("span", { class: "rl-sheet-lines", "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i"));
    const ticks = h("span", { class: "rl-sheet-ticks", "aria-hidden": "true" }, pages.map((_, i) => h("i", { style: `--i:${i}` })));
    const paper = h("div", { class: "rl-sheet-paper" }, img, h("span", { class: "rl-sheet-text" }, kicker, ttl, lines));
    const actions = h("span", { class: "rl-sheet-actions" },
      actBtn("open", L.open, () => openPage(w, pages[idx])),
      actBtn("pin", L.pin, () => pinPage(w, pages[idx], { from: paper })),
      actBtn("ask", L.ask, () => askAbout(pageAskRef(w, pages[idx]))));
    const sheet = h("div", {
      class: "rl-sheet", tabindex: "0", role: "slider", "aria-label": `${w.title}: ${pages.length} ${L.pages}`,
      "aria-valuemin": 1, "aria-valuemax": pages.length,
      onkeydown: (e) => {
        if (e.key === "ArrowRight") { set(idx + 1); e.preventDefault(); e.stopPropagation(); }
        else if (e.key === "ArrowLeft") { set(idx - 1); e.preventDefault(); e.stopPropagation(); }
        else if (e.key === "Enter") { e.altKey ? askAbout(pageAskRef(w, pages[idx])) : openPage(w, pages[idx]); e.preventDefault(); }
      }
    }, paper, ticks, actions);
    if (pages.length < 2) sheet.classList.add("single");
    let imgTok = 0;
    function set(i, quiet = false) {
      idx = Math.max(0, Math.min(pages.length - 1, i));
      const p = pages[idx];
      sheet.setAttribute("aria-valuenow", idx + 1);
      sheet.style.setProperty("--scrub", pages.length > 1 ? idx / (pages.length - 1) : 0);
      [...ticks.children].forEach((t, j) => t.classList.toggle("on", j === idx));
      kicker.textContent = `P.${p.page}/${pages.length} · ${String(p.type).toUpperCase()}`;
      ttl.textContent = p.title;
      paper.classList.remove("flip");
      void paper.offsetWidth;
      paper.classList.add("flip");
      sheet.classList.toggle("is-image", p.image);
      if (p.image) {
        const my = ++imgTok;
        pageData(api, p.doc.id, p.page).then((d) => { if (my === imgTok) { img.src = d.imageUrl; img.hidden = false; } }).catch(() => { if (my === imgTok) { img.hidden = true; sheet.classList.remove("is-image"); } });
      } else img.hidden = true;
      if (!quiet) setHint(L.hintItem(w.num, p.page));
    }
    // Scrub: move across the sheet to flip through the pages.
    paper.addEventListener("pointermove", (e) => {
      if (drag) return;
      const r = paper.getBoundingClientRect();
      const i = Math.floor(((e.clientX - r.left) / r.width) * pages.length);
      if (i !== idx) set(i);
    });
    paper.addEventListener("pointerleave", () => setHint());
    attachGesture(paper, {
      click: (e) => (e.altKey ? askAbout(pageAskRef(w, pages[idx])) : openPage(w, pages[idx])),
      dragItem: () => ({ w, p: pages[idx] })
    });
    sheet.setPage = (docId, page) => { const j = pages.findIndex((p) => p.doc.id === docId && p.page === page); if (j >= 0) set(j, true); };
    set(idx, true);
    return sheet;
  }

  function actBtn(kind, label, fn) {
    return h("button", { type: "button", class: `rl-act a-${kind}`, "aria-label": label, title: label, onclick: (e) => { e.stopPropagation(); fn(e); } }, glyph(kind));
  }

  function renderPageRow(w, p) {
    const row = h("li", {
      class: `rl-page t-${p.type}`, tabindex: "0", role: "treeitem",
      "data-doc": p.doc?.id || "", "data-page": p.page || "",
      onmouseenter: () => { setHint(L.hintItem(w.num, p.page)); weekEls.get(w.num)?.body.querySelector(".rl-sheet")?.setPage?.(p.doc?.id, p.page); },
      onmouseleave: () => setHint(),
      onkeydown: (e) => {
        if (e.key === "Enter") { e.altKey ? askAbout(pageAskRef(w, p)) : openPage(w, p); e.preventDefault(); }
        else if (e.key.toLowerCase() === "p") { pinPage(w, p, { from: row }); e.preventDefault(); }
      }
    },
    h("span", { class: "rl-thumb", "aria-hidden": "true" }, glyph(p.type)),
    h("span", { class: "rl-page-title" }, p.title),
    h("span", { class: "rl-page-no num" }, p.page ? `p.${p.page}` : ""),
    h("span", { class: "rl-page-cite", "aria-hidden": "true" }));
    attachGesture(row, {
      click: (e) => (e.altKey ? askAbout(pageAskRef(w, p)) : openPage(w, p)),
      dragItem: () => ({ w, p })
    });
    return row;
  }

  function renderExerciseRow(w, e) {
    const p = { doc: { id: e.documentId }, page: e.pages?.[0] || 1, title: e.label || "Exercise", type: "exercises", image: false, exercise: e };
    return h("ol", { class: "rl-pages" }, renderPageRow(w, p));
  }

  function renderLibrary(docs) {
    const w = { num: 0, index: -1, title: L.library, pages: [], moodle: [], tone: "unassessed", docs };
    w.pages = pagesOf(w);
    return h("li", { class: "rl-library", role: "none" },
      h("div", { class: "rl-sub num" }, L.library),
      h("ol", { class: "rl-pages" }, docs.map((d) => renderPageRow(w, { doc: d, page: 1, title: d.title || d.filename, type: d.type === "exercises" ? "exercises" : "slides", image: d.source !== "moodle" && d.hasPages !== false }))));
  }

  // ===================== active state / linked context =====================
  function paintActive({ scroll: doScroll = true, arrive = false } = {}) {
    for (const [num, refs] of weekEls) {
      const w = model.weeks.find((x) => x.num === num);
      const isOpen = openWeek?.num === num;
      const isActive = activeWeek?.num === num;
      refs.li.classList.toggle("is-open", isOpen);
      refs.li.classList.toggle("is-active", isActive);
      refs.head.setAttribute("aria-expanded", String(isOpen));
      refs.head.toggleAttribute("data-ctx-anchor", isActive && !activePage);
      if (isOpen && !refs.body.childElementCount) refs.body.append(...renderWeekBody(w));
      if (!isOpen && refs.body.childElementCount) refs.body.replaceChildren();
    }
    for (const b of stripList.querySelectorAll(".rl-strip-week")) {
      const on = Number(b.dataset.week) === activeWeek?.num;
      b.classList.toggle("is-active", on);
      b.toggleAttribute("data-ctx-anchor", on && isCollapsed());
    }
    // Page-level highlight.
    let anchorRow = null;
    for (const r of list.querySelectorAll(".rl-page")) {
      const on = Boolean(activePage && r.dataset.doc === activePage.documentId && Number(r.dataset.page) === Number(activePage.page));
      r.classList.toggle("is-active", on);
      r.removeAttribute("data-ctx-anchor");
      if (on && !anchorRow) anchorRow = r;
    }
    if (anchorRow && !isCollapsed()) anchorRow.setAttribute("data-ctx-anchor", "");
    if (activePage && openWeek) weekEls.get(openWeek.num)?.body.querySelector(".rl-sheet")?.setPage?.(activePage.documentId, activePage.page);
    if (!activeWeek) { bead.classList.remove("on"); stripBead.classList.remove("on"); return; }
    requestAnimationFrame(() => {
      const refs = weekEls.get(activeWeek.num);
      if (!refs) return;
      const node = refs.head.querySelector(".rl-node");
      const tr = timeline.getBoundingClientRect();
      const nr = node.getBoundingClientRect();
      bead.style.transform = `translate(${nr.left - tr.left + nr.width / 2}px, ${nr.top - tr.top + nr.height / 2}px)`;
      bead.classList.add("on");
      const sb = stripList.querySelector(`.rl-strip-week[data-week="${activeWeek.num}"]`);
      if (sb) {
        const st = stripList.getBoundingClientRect();
        const sr = sb.getBoundingClientRect();
        stripBead.style.transform = `translateY(${sr.top - st.top + sr.height / 2}px)`;
        stripBead.classList.add("on");
      }
      if (arrive) {
        pulse(bead, "ping");
        refs.li.classList.remove("arrive");
        void refs.li.offsetWidth;
        refs.li.classList.add("arrive");
      }
      if (doScroll && !hits) scrollToEl(anchorRow || refs.head);
    });
  }

  function scrollToEl(target) {
    const sr = scroll.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const pad2 = 56;
    let delta = 0;
    if (tr.top < sr.top + pad2) delta = tr.top - sr.top - pad2;
    else if (tr.bottom > sr.bottom - pad2) delta = tr.bottom - sr.bottom + pad2 + Math.min(160, Math.max(0, sr.height / 3));
    if (delta) scroll.scrollBy({ top: delta, behavior: reduced() ? "auto" : "smooth" });
  }

  const isCollapsed = () => el.hasAttribute("data-collapsed") || el.getBoundingClientRect().width < 120;

  function pickWeek(w, { toggle }) {
    const wasOpen = openWeek?.num === w.num;
    const wasActive = activeWeek?.num === w.num;
    activeWeek = w;
    activePage = null;
    openWeek = toggle && wasOpen && wasActive ? null : w;
    paintActive({ arrive: true });
    if (!wasActive || !toggle) emitContext({ ...weekRef(w), documentId: w.docs[0]?.id });
  }

  function openPage(w, p) {
    if (!p) return;
    if (w.num) activeWeek = w;
    if (w.num && openWeek?.num !== w.num) openWeek = w;
    activePage = p.doc ? { documentId: p.doc.id, page: p.page } : null;
    paintActive({ arrive: false });
    const ref = w.num ? weekRef(w) : {};
    emitContext({ ...ref, documentId: p.doc?.id, page: p.page || undefined });
    if (p.exercise) {
      bus.emit("surface", { name: "practice", source: "rail", exerciseId: p.exercise.id });
      return;
    }
    if (p.doc) {
      bus.emit("open-doc", { documentId: p.doc.id, page: p.page || 1, title: p.title, source: "rail" });
      bus.emit("surface", { name: "reader", source: "rail" });
    } else if (p.url) window.open(p.url, "_blank", "noopener");
  }

  function pageAskRef(w, p) {
    return { title: p?.title || w.title, weekNum: w.num, weekTitle: w.title, documentId: p?.doc?.id, page: p?.page };
  }
  function askAbout({ title, weekNum, weekTitle, documentId, page }) {
    bus.emit("ask", {
      prompt: L.askPrompt(title, weekNum, weekTitle && weekTitle !== title ? weekTitle : ""),
      ref: documentId ? { documentId, page: page || 1, title } : undefined,
      send: false, source: "rail"
    });
    pulse(hint, "flash");
  }

  function runTask(w, t, e) {
    activeWeek = w;
    paintActive({ scroll: false });
    emitContext(weekRef(w));
    const title = cleanTask(t.title).split(" · ").slice(1).join(" · ") || t.title;
    if (t.kind === "exam") bus.emit("surface", { name: "practice", source: "rail", taskId: t.id });
    else if (t.kind === "reading" && w.docs[0]) openPage(w, w.pages[0]);
    else if (t.kind === "explain") bus.emit("ask", { prompt: L.explainPrompt(title), send: false, mode: "explain", topicId: w.topic?.id, source: "rail" });
    else bus.emit("ask", { prompt: L.taskPrompt(title), send: false, topicId: w.topic?.id, source: "rail" });
    if (e?.currentTarget) pulse(e.currentTarget, "fired");
  }

  // Context from another pane (or a late mount reading bus.last).
  function onContext(d) {
    if (!d || !model) return;
    if (d.courseId && courseId && d.courseId !== courseId) return;
    if (d.source === "rail") return;
    const w = resolveWeek(d);
    if (!w) return;
    const changed = activeWeek?.num !== w.num;
    activeWeek = w;
    openWeek = w;
    activePage = d.documentId && d.page ? { documentId: d.documentId, page: Number(d.page) } : (changed ? null : activePage);
    paintActive({ arrive: true });
  }
  function resolveWeek(d) {
    const weeks = model.weeks;
    if (d.documentId && model.docWeek.has(d.documentId)) return model.docWeek.get(d.documentId);
    if (d.topicId) { const w = weeks.find((x) => x.topic?.id === d.topicId); if (w) return w; }
    if (d.weekNum != null) { const w = weeks.find((x) => x.num === Number(d.weekNum)); if (w) return w; }
    if (d.weekIndex != null && weeks[Number(d.weekIndex)]) return weeks[Number(d.weekIndex)];
    if (d.topicName) { const n = norm(d.topicName); return weeks.find((x) => norm(x.title) === n || norm(x.topic?.name) === n) || null; }
    return null;
  }

  function onOpenDoc(d) {
    if (!d?.documentId || d.source === "rail" || !model) return;
    const w = weekOfDoc(d.documentId);
    activePage = { documentId: d.documentId, page: Number(d.page) || 1 };
    if (w) { activeWeek = w; openWeek = w; }
    paintActive({ arrive: Boolean(w) });
  }

  // Prof Hoo cited sources: light the weeks + pages he used, then re-heat from fresh mastery.
  function onTurn(t) {
    if (!model) return;
    for (const w of model.weeks) w.cited.clear();
    const srcs = Array.isArray(t?.sources) ? t.sources : [];
    for (const s of srcs) {
      const ref = s.ref || s;
      const w = weekOfDoc(ref.documentId);
      if (w) w.cited.add(`${ref.documentId}:${ref.page || ""}`);
    }
    paintCited();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(reheat, 1400);
  }
  function paintCited() {
    for (const w of model.weeks) {
      const refs = weekEls.get(w.num);
      if (!refs) continue;
      const on = w.cited.size > 0;
      refs.cite.hidden = !on;
      refs.li.classList.toggle("is-cited", on);
      if (on) pulse(refs.li, "cite-flash");
      const sb = stripList.querySelector(`.rl-strip-week[data-week="${w.num}"]`);
      sb?.classList.toggle("is-cited", on);
    }
    for (const r of list.querySelectorAll(".rl-page")) {
      const w = weekOfDoc(r.dataset.doc);
      r.classList.toggle("is-cited", Boolean(w && (w.cited.has(`${r.dataset.doc}:${r.dataset.page}`) || w.cited.has(`${r.dataset.doc}:`))));
    }
  }

  // Re-fetch mastery + plan and animate weeks whose heat changed.
  async function reheat() {
    const my = token;
    let fresh;
    try { fresh = await loadCourse(api, courseId); } catch { return; }
    if (my !== token || !model) return;
    const changed = fresh.weeks.filter((w) => {
      const old = model.weeks.find((o) => o.num === w.num);
      return old && (old.pct !== w.pct || old.tone !== w.tone || old.tasks.length !== w.tasks.length);
    });
    if (!changed.length && fresh.readinessPct === model.readinessPct) return;
    const cited = new Map(model.weeks.map((w) => [w.num, w.cited]));
    model = fresh;
    for (const w of model.weeks) w.cited = cited.get(w.num) || new Set();
    renderAll();
    paintCited();
    for (const w of changed) pulse(weekEls.get(w.num)?.li, "reheat");
  }

  function pulse(node, cls) {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
    setTimeout(() => node.classList.remove(cls), 1400);
  }

  // ===================== drag to pin (pointer-driven, with a flying paper ghost) =====================
  let drag = null;
  function attachGesture(node, { click, dragItem }) {
    node.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest(".rl-act")) return;
      const sx = e.clientX, sy = e.clientY;
      let started = false;
      const move = (ev) => {
        if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
          started = true;
          startDrag(node, dragItem(), ev);
        }
        if (started) moveDrag(ev);
      };
      const up = (ev) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        if (started) endDrag(ev, ev.type === "pointercancel");
        else if (ev.type === "pointerup") click(ev);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
    // Suppress native text/image drag.
    node.addEventListener("dragstart", (e) => e.preventDefault());
  }

  function pinInfo(w, p) {
    const base = { documentId: p.doc?.id || null, page: p.page || 1, title: p.title, source: "rail" };
    if (p.image && p.doc) return pageData(api, p.doc.id, p.page).then((d) => ({ ...base, imageUrl: d.imageUrl, width: d.width, height: d.height }));
    return syllabusCard({ title: p.title, type: p.type, weekNum: w.num, weekTitle: w.title, page: p.page, courseTitle: model?.courseTitle, tone: w.tone }).then((c) => ({ ...base, ...c }));
  }

  function ghostFor(w, p, rect) {
    const g = h("div", { class: `rl-ghost tone-${w.tone}`, "aria-hidden": "true" },
      h("span", { class: "rl-ghost-kicker num" }, `W${pad(w.num)}${p.page ? ` · P.${p.page}` : ""} · ${String(p.type).toUpperCase()}`),
      h("span", { class: "rl-ghost-title" }, p.title),
      h("span", { class: "rl-ghost-drop num" }, L.dropHere));
    if (rect) g.style.cssText = `left:${rect.left}px;top:${rect.top}px`;
    document.body.append(g);
    return g;
  }

  function startDrag(node, item, ev) {
    if (!item?.p) return;
    const r = node.getBoundingClientRect();
    const ghost = ghostFor(item.w, item.p);
    drag = { item, ghost, node, origin: r, lastX: ev.clientX, promise: pinInfo(item.w, item.p) };
    drag.promise.catch(() => {});
    node.classList.add("is-dragging");
    document.body.classList.add("rl-dragging");
    moveDrag(ev);
  }
  function dropTarget(x, y) {
    const t = document.elementFromPoint(x, y);
    if (!t || el.contains(t) || t.closest("#desk-right, .desk-right, .composer, #composer, .composer-wrap")) return null;
    return t.closest("#desk-paper, #scroller, #desk-stage, #board") || null;
  }
  function moveDrag(ev) {
    if (!drag) return;
    const vx = ev.clientX - drag.lastX;
    drag.lastX = ev.clientX;
    const tilt = Math.max(-8, Math.min(8, vx * 0.6));
    drag.ghost.style.transform = `translate(${ev.clientX - 90}px, ${ev.clientY - 30}px) rotate(${tilt}deg)`;
    const ok = Boolean(dropTarget(ev.clientX, ev.clientY));
    drag.ghost.classList.toggle("can-drop", ok);
    document.body.classList.toggle("rl-over-paper", ok);
    setHint(ok ? L.dropHere : L.hintItem(drag.item.w.num, drag.item.p.page));
  }
  async function endDrag(ev, cancelled) {
    const d = drag;
    drag = null;
    if (!d) return;
    d.node.classList.remove("is-dragging");
    document.body.classList.remove("rl-dragging", "rl-over-paper");
    const target = cancelled ? null : dropTarget(ev.clientX, ev.clientY);
    if (!target) {
      d.ghost.style.transition = "transform 420ms var(--ease, cubic-bezier(.16,1,.3,1)), opacity 420ms";
      d.ghost.style.transform = `translate(${d.origin.left}px, ${d.origin.top}px) scale(.6)`;
      d.ghost.style.opacity = "0";
      setTimeout(() => d.ghost.remove(), 440);
      setHint();
      return;
    }
    d.ghost.classList.add("landing");
    try {
      const info = await d.promise;
      const gr = d.ghost.getBoundingClientRect();
      d.ghost.remove();
      bus.emit("pin", { ...info, clientX: ev.clientX, clientY: ev.clientY, fromRect: { x: gr.left, y: gr.top, w: gr.width, h: gr.height } });
      markPinned(d.item);
    } catch {
      d.ghost.remove();
      setHint("Could not pin that page. Try again.");
    }
  }

  // Button / keyboard pin: the desk FLIP-flies the page from its rail position onto the paper.
  async function pinPage(w, p, { from } = {}) {
    if (!p) return;
    const node = from || el;
    node.classList.add("is-pinning");
    setHint(`${L.pin}…`);
    try {
      const info = await pinInfo(w, p);
      const r = node.getBoundingClientRect();
      bus.emit("pin", { ...info, fromRect: { x: r.left, y: r.top, w: r.width, h: r.height } });
      markPinned({ w, p });
    } catch {
      setHint("Could not pin that page. Try again.");
    }
    node.classList.remove("is-pinning");
  }
  function markPinned({ w, p }) {
    setHint(`${L.pinned} · W${pad(w.num)}${p.page ? ` p.${p.page}` : ""}`);
    if (w.num) {
      activeWeek = w;
      activePage = p.doc ? { documentId: p.doc.id, page: p.page } : activePage;
      paintActive({ scroll: false });
      emitContext({ ...weekRef(w), documentId: p.doc?.id, page: p.page || undefined });
    }
  }

  // ===================== hybrid search =====================
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q.length < 3) { if (!q) clearSearch(); return; }
    searchTimer = setTimeout(() => runSearch(q), 380);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { clearTimeout(searchTimer); const q = searchInput.value.trim(); if (q) runSearch(q); e.preventDefault(); }
    else if (e.key === "Escape") { searchInput.value = ""; clearSearch(); searchInput.blur(); e.stopPropagation(); }
    else if (e.key === "ArrowDown") { results.querySelector(".rl-hit")?.focus(); e.preventDefault(); }
  });

  async function runSearch(q) {
    const my = ++searchToken;
    el.classList.add("is-searching");
    setHint();
    results.hidden = false;
    timeline.hidden = true;
    results.replaceChildren(h("p", { class: "rl-empty num" }, L.searching));
    let res = [];
    try { res = (await api(`/api/courses/${courseId}/search`, { method: "POST", body: { query: q, k: 12 } })).results || []; } catch { res = []; }
    if (my !== searchToken) return;
    hits = { query: q, results: res };
    // Light the semester positions where the matches live.
    const count = new Map();
    for (const r of res) { const w = weekOfDoc(r.ref?.documentId); if (w) count.set(w.num, (count.get(w.num) || 0) + 1); }
    for (const b of stripList.querySelectorAll(".rl-strip-week")) b.dataset.hits = count.get(Number(b.dataset.week)) || "";
    const spark = h("div", { class: "rl-hit-spine", "aria-hidden": "true" }, model.weeks.map((w) => h("button", {
      type: "button", tabindex: "-1", class: `tone-${w.tone} ${count.get(w.num) ? "lit" : ""}`, title: `W${pad(w.num)} · ${count.get(w.num) || 0}`,
      style: `--n:${Math.min(4, count.get(w.num) || 0)}`, onclick: () => { clearSearch(); pickWeek(w, { toggle: false }); }
    }, h("i"), h("span", { class: "num" }, pad(w.num)))));
    results.replaceChildren(
      h("div", { class: "rl-results-head" }, h("span", { class: "num" }, L.results(res.length)), spark),
      res.length ? h("ol", { class: "rl-hits" }, res.map((r) => renderHit(r))) : h("p", { class: "rl-empty" }, L.noHits));
  }

  function renderHit(r) {
    const ref = r.ref || {};
    const w = weekOfDoc(ref.documentId);
    const kind = r.level === "slide" ? "slides" : r.level === "exercise" ? "exercises" : "notes";
    const p = { doc: ref.documentId ? { id: ref.documentId } : null, page: ref.page || 1, title: ref.title || ref.documentTitle || "", type: kind, image: r.level === "slide", exercise: ref.exerciseId ? { id: ref.exerciseId } : null };
    const ww = w || { num: 0, index: -1, title: ref.documentTitle || "", tone: "unassessed" };
    const row = h("li", {
      class: `rl-hit t-${kind}`, tabindex: "0",
      onkeydown: (e) => {
        if (e.key === "Enter") { e.altKey ? askAbout(pageAskRef(ww, p)) : openPage(ww, p); e.preventDefault(); }
        else if (e.key === "ArrowDown") { row.nextElementSibling?.focus(); e.preventDefault(); }
        else if (e.key === "ArrowUp") { (row.previousElementSibling || searchInput).focus(); e.preventDefault(); }
      },
      onmouseenter: () => setHint(w ? L.hintItem(w.num, ref.page) : L.hintIdle), onmouseleave: () => setHint()
    },
    h("span", { class: "rl-hit-where num" }, glyph(kind), w ? `W${pad(w.num)}` : "", ref.page ? ` · p.${ref.page}` : ""),
    h("span", { class: "rl-hit-title" }, ref.title || ref.documentTitle || ""),
    h("span", { class: "rl-hit-text" }, highlight(String(r.text || "").replace(/\s+/g, " ").slice(0, 160), hits?.query)));
    attachGesture(row, { click: (e) => (e.altKey ? askAbout(pageAskRef(ww, p)) : openPage(ww, p)), dragItem: () => ({ w: ww, p }) });
    return row;
  }
  function highlight(text, q) {
    const terms = norm(q).split(" ").filter((t) => t.length > 2);
    if (!terms.length) return text;
    const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
    return text.split(re).map((part, i) => (i % 2 ? h("mark", {}, part) : part));
  }
  function clearSearch() {
    searchToken++;
    hits = null;
    el.classList.remove("is-searching");
    results.hidden = true;
    results.replaceChildren();
    timeline.hidden = false;
    for (const b of stripList.querySelectorAll(".rl-strip-week")) b.dataset.hits = "";
    paintActive({ scroll: false });
  }

  // ===================== keyboard =====================
  function onKey(e) {
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && el.isConnected && !isCollapsed() && el.offsetParent) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  }
  list.addEventListener("keydown", (e) => {
    if (!model || !e.target.classList.contains("rl-week-head")) return;
    const i = model.weeks.findIndex((w) => w.num === activeWeek?.num);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const n = model.weeks[Math.max(0, Math.min(model.weeks.length - 1, (i < 0 ? 0 : i) + (e.key === "ArrowDown" ? 1 : -1)))];
      pickWeek(n, { toggle: false });
      weekEls.get(n.num)?.head.focus();
      e.preventDefault();
    }
  });
  document.addEventListener("keydown", onKey);

  // Re-place the bead when the pane is resized / collapsed.
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => model && paintActive({ scroll: false })) : null;
  ro?.observe(el);

  // ===================== lifecycle =====================
  async function load() {
    const my = ++token;
    el.classList.add("is-loading");
    list.replaceChildren(...[1, 2, 3, 4, 5].map((i) => h("li", { class: "rl-skel", style: `--i:${i}` }, h("span", { class: "rl-node" }), h("i"), h("b"))));
    try {
      const m = await loadCourse(api, courseId);
      if (my !== token) return;
      model = m;
      activeWeek = null; openWeek = null; activePage = null;
      renderAll();
      el.classList.remove("is-loading");
      // Late mount: honour whatever context is already on the bus, else open the first unfinished week.
      const last = bus.last("context");
      if (last && (!last.courseId || last.courseId === courseId) && resolveWeek(last)) onContext({ ...last, source: last.source === "rail" ? "rail-replay" : last.source });
      else {
        const first = model.weeks.find((w) => w.tasks.length && w.tone !== "strong") || model.weeks.find((w) => w.tasks.length) || model.weeks[0];
        if (first) { openWeek = first; paintActive({ scroll: true }); }
      }
    } catch {
      if (my !== token) return;
      el.classList.remove("is-loading");
      list.replaceChildren(h("li", { class: "rl-empty" }, L.loadFail));
    }
  }

  offs.push(bus.on("context", onContext), bus.on("open-doc", onOpenDoc), bus.on("tutor:turn", onTurn));
  if (courseId) load();

  return {
    update(next = {}) {
      if (next.courseId && next.courseId !== courseId) {
        courseId = next.courseId;
        searchInput.value = "";
        clearSearch();
        load();
      }
      Object.assign(ctx, next);
    },
    destroy() {
      token++; searchToken++;
      clearTimeout(searchTimer); clearTimeout(refreshTimer);
      for (const off of offs) off();
      document.removeEventListener("keydown", onKey);
      ro?.disconnect();
      drag?.ghost.remove();
      drag = null;
      document.body.classList.remove("rl-dragging", "rl-over-paper");
      el.replaceChildren();
      el.classList.remove("rail", "is-loading", "is-searching");
      el.removeAttribute("data-rail");
    }
  };
}

function fmtShort(iso) {
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short" }).toUpperCase() : "";
}

export default mountRail;
