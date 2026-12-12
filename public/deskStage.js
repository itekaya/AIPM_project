// Spatial Desk — the CENTER STAGE. The whiteboard paper stays the hero; everything else the center can
// become lives here, as sheets with real depth around that paper, never as tabs or modals:
//
//   Atlas     zoom out (pinch / ctrl+wheel / 2 / "-") and the paper recedes INTO the course: a night-sky
//             constellation of topics (mastery = emitted light, flashcards = satellites lit by recall,
//             the route to the exam traced in context light). Pinch in on a topic (or ↵) and you dive
//             back into the page, growing out of that node, with the topic as the desk's context.
//   Reader    slides in as a second sheet beside the live canvas (the paper narrows, it is never covered).
//             Slides or Moodle notes; outline ruler; select text -> Ask Prof Hoo / Pin quote to canvas.
//   Practice  rises from below while the paper sinks back: a 3D deck of the due cards for the context
//             topic (Space flips, A/H/G/E grades with FSRS), mock exams and the full deck underneath.
//
// mountStage(el, ctx) -> { update(ctx), destroy() }. Talks to the other panes only through deskBus.
import { bus as defaultBus } from "./deskBus.js";
import { api as defaultApi, uploadBlob, blobUrl } from "./api.js";
import { h, svg, masteryTone, retrievability, daysUntil, fmtDate } from "./ui.js";
import { renderMarkdown } from "./markdown.js";
import { createCourseReader, courseDocuments } from "./courseReader.js";
import { renderCardsPanel } from "./cardsPanel.js";
import { renderExamsPanel } from "./exams.js";

const SURFACES = ["canvas", "atlas", "reader", "practice"];
const DAY = 86400000;
const T = {
  canvas: "Page", atlas: "Atlas", reader: "Reader", practice: "Practice",
  canvasTip: "Your page, the live whiteboard",
  atlasTip: "Zoom out into the course atlas",
  readerTip: "Slides and notes beside the page",
  practiceTip: "Due cards and mock exams",
  atlasEyebrow: "COURSE ATLAS",
  atlasHint: "PINCH IN ON A TOPIC TO DIVE · ← → MOVE · ↵ DIVE · ESC BACK TO PAGE",
  zoomHint: "PINCH OUT TO SEE THE WHOLE COURSE",
  thisPage: "THIS PAGE",
  dive: "Dive in",
  read: "Read",
  drill: "Drill",
  askHoo: "Ask Prof Hoo",
  noTopics: "The course atlas appears once your course material has been processed.",
  loading: "Charting the course…",
  readerEmpty: "Pick a topic in the Atlas or a week in the course spine to open its slides or notes here.",
  pinQuote: "Pin quote",
  pinSection: "Pin to canvas",
  pinned: "Pinned to your page",
  askAbout: "Ask about this",
  close: "Close",
  practiceEyebrow: "PRACTICE",
  allTopics: "ALL TOPICS",
  flip: "Space to flip",
  noneDue: "Nothing is due right now. Your memory is ahead of schedule.",
  noneForTopic: (t) => `NOTHING DUE FOR ${t} · SHOWING ALL DUE`,
  mockExams: "MOCK EXAMS",
  fullDeck: "FULL DECK",
  ratings: [["again", "Again", "A"], ["hard", "Hard", "H"], ["good", "Good", "G"], ["easy", "Easy", "E"]],
  examIn: (d) => (d > 0 ? `EXAM IN ${d} D` : d === 0 ? "EXAM TODAY" : "EXAM PASSED"),
};

// ---------- small helpers ----------
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
const toks = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const typing = (t) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t?.isContentEditable;

function nameScore(a, b) {
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  if (na.includes(nb) || nb.includes(na)) return 60;
  const ta = new Set(toks(a)), tb = toks(b);
  if (!ta.size || !tb.length) return 0;
  const hit = tb.filter((w) => ta.has(w)).length;
  return Math.round((hit / Math.max(ta.size, tb.length)) * 50);
}

// "Module 2: AI Product Discovery" -> { tag: "M2", label: "AI Product Discovery" }
function splitName(name) {
  const m = String(name || "").match(/^\s*(module|week|chapter|lecture|unit|part)\s*(\d+)\s*[:\-–·.]\s*(.+)$/i);
  if (m) return { tag: `${m[1][0].toUpperCase()}${m[2]}`, label: m[3].trim() };
  return { tag: "", label: String(name || "").trim() };
}

function wrapWords(text, max, lines = 2) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const out = [""];
  for (const w of words) {
    const cur = out[out.length - 1];
    if (cur && (cur + " " + w).length > max) {
      if (out.length === lines) { out[lines - 1] = `${cur.slice(0, Math.max(1, max - 1))}…`; return out; }
      out.push(w);
    } else out[out.length - 1] = cur ? `${cur} ${w}` : w;
  }
  return out.map((l) => (l.length > max + 1 ? `${l.slice(0, max)}…` : l));
}

const ICON = {
  canvas: "M5 4h10l4 4v12H5z M15 4v4h4 M8.5 15.5c1.5-2 3-3 4.5-1.5s2.5 0 3-1",
  atlas: "M6 7a2 2 0 1 0 0 .01 M17 6a2 2 0 1 0 0 .01 M12 17a2.5 2.5 0 1 0 0 .01 M7.6 8.3l3.2 6.6 M15.6 7.6l-2.6 7.2 M8 6.8l7-.6",
  reader: "M3 6c3-1.3 6-1.3 9 .6 3-1.9 6-1.9 9-.6v12c-3-1.3-6-1.3-9 .6-3-1.9-6-1.9-9-.6z M12 6.6v12",
  practice: "M7 8h12v11H7z M5 6h12 M5 6v11",
};
const icon = (name) => svg("svg", { viewBox: "0 0 24 24", class: "ds-ico", "aria-hidden": "true" }, svg("path", { d: ICON[name] }));

// ---------- the stage ----------
export function mountStage(el, ctx = {}) {
  const bus = ctx.bus || defaultBus;
  const api = ctx.api || defaultApi;
  const viewPage = document.getElementById("view-page");
  const paperEl = () => document.getElementById("desk-paper");
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  const offs = [];

  let courseId = ctx.courseId || bus.last("context")?.courseId || null;
  let courseTitle = ctx.courseTitle || "";
  let surface = "canvas";
  let data = null;          // see buildData()
  let loading = null;
  let loadToken = 0;
  let focusId = null;       // topic of the desk's current context
  let selectedId = null;    // atlas selection (lens)
  let lastCtx = null;
  let pendingDoc = null;    // doc to show when the Reader opens
  let readerReady = false;
  let practiceBuilt = false;
  let geom = null;          // atlas layout for the current size

  el.classList.add("desk-stage");
  el.dataset.surface = "canvas";

  // ===== DIAL: compact surface switcher + top-right live context chip =====
  const dialBtns = new Map();
  const ctxChip = h("button", { type: "button", class: "ds-ctxchip", "aria-label": "Current topic, open in the Atlas", onclick: () => go("atlas") });
  const ctxDots = h("span", { class: "ds-ctxdots", "aria-hidden": "true" });
  const ctxText = h("span", { class: "ds-ctxtext" });
  ctxChip.append(ctxDots, ctxText);
  const dial = h("nav", { class: "ds-dial", "aria-label": "Desk surfaces" },
    SURFACES.map((name, i) => {
      const b = h("button", {
        type: "button", class: "ds-dial-btn", "data-s": name, "aria-pressed": "false",
        "aria-label": `${T[name]} (${i + 1})`, onclick: () => go(name === surface && name !== "canvas" ? "canvas" : name)
      }, icon(name), h("span", { class: "ds-dial-label" }, h("strong", {}, T[name]), h("span", {}, T[`${name}Tip`])), h("kbd", {}, String(i + 1)));
      dialBtns.set(name, b);
      return b;
    }));
  const dialWrap = h("div", { class: "ds-dialwrap" }, dial);
  const zoomHint = h("div", { class: "ds-zoomhint", "aria-hidden": "true" }, T.zoomHint);

  // ===== ATLAS =====
  const atlasSvg = svg("svg", { class: "ds-atlas-svg", role: "img", "aria-label": "Course atlas" });
  const atlasHead = h("header", { class: "ds-atlas-head" });
  const atlasFoot = h("footer", { class: "ds-atlas-foot" }, T.atlasHint);
  const lens = h("div", { class: "ds-lens", hidden: true, role: "dialog", "aria-label": "Topic" });
  const tileHit = h("button", { type: "button", class: "ds-tilehit", "aria-label": "Back to this page", onclick: () => go("canvas") });
  const tileLabel = h("span", { class: "ds-tilelabel" }, T.thisPage, h("kbd", {}, "ESC"));
  const atlasMsg = h("p", { class: "ds-atlas-msg", hidden: true });
  const atlas = h("section", { class: "ds-sheet ds-atlas", "aria-label": T.atlas }, atlasSvg, atlasHead, atlasFoot, tileHit, tileLabel, lens, atlasMsg);

  // ===== READER =====
  const reader = createCourseReader({
    getCourseId: () => courseId,
    onAsk: (ref) => askAboutDoc(ref),
    onPin: (img) => {
      const cur = reader.current();
      bus.emit("pin", {
        imageUrl: img.url, documentId: img.source?.documentId, page: img.source?.page,
        width: img.naturalW, height: img.naturalH, title: cur?.title || cur?.documentTitle || "",
        fromRect: rectOf(readerEl.querySelector(".rd-img") || readerEl)
      });
      toast(T.pinned);
    },
  });
  const rdEyebrow = h("span", { class: "ds-eyebrow" });
  const rdDocIdx = h("span", { class: "ds-mono ds-rd-idx" });
  const rdPrevDoc = h("button", { type: "button", class: "ds-ghostbtn", "aria-label": "Previous document", onclick: () => stepDoc(-1) }, "‹");
  const rdNextDoc = h("button", { type: "button", class: "ds-ghostbtn", "aria-label": "Next document", onclick: () => stepDoc(1) }, "›");
  const rdClose = h("button", { type: "button", class: "ds-ghostbtn", "aria-label": T.close, onclick: () => go("canvas") }, "×");
  const rdRuler = h("div", { class: "ds-ruler", "aria-label": "Outline" });
  const rdPinSection = h("button", { type: "button", class: "ds-btn", onclick: () => pinExcerpt(null, rdPinSection) }, T.pinSection);
  const rdAsk = h("button", { type: "button", class: "ds-btn primary", onclick: () => { const r = reader.current(); if (r) askAboutDoc(r); } }, T.askHoo);
  const rdEmpty = h("p", { class: "ds-rd-empty" }, T.readerEmpty);
  const selCap = h("div", { class: "ds-selcap", hidden: true },
    h("button", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: () => askAboutSelection() }, T.askAbout),
    h("button", { type: "button", onmousedown: (e) => e.preventDefault(), onclick: (e) => pinExcerpt(selectionText(), e.currentTarget) }, T.pinQuote));
  const rdHead = h("header", { class: "ds-rd-head" },
    h("div", { class: "ds-rd-where" }, rdEyebrow, rdDocIdx), h("div", { class: "ds-rd-nav" }, rdPrevDoc, rdNextDoc, rdClose));
  const rdSplitter = h("div", { class: "ds-splitter", role: "separator", "aria-orientation": "vertical", "aria-label": "Drag to resize" });
  const readerEl = h("section", { class: "ds-sheet ds-reader", "aria-label": T.reader },
    rdSplitter, rdHead, rdRuler, h("div", { class: "ds-rd-body" }, rdEmpty, reader.el), h("footer", { class: "ds-rd-foot" }, rdAsk, rdPinSection), selCap);

  // ===== PRACTICE =====
  const prEyebrow = h("span", { class: "ds-eyebrow" });
  const prStats = h("span", { class: "ds-mono ds-pr-stats" });
  const prScopeBtn = h("button", { type: "button", class: "ds-scope-btn ds-mono", onclick: () => { practiceScope = practiceScope === "topic" ? "all" : "topic"; refreshDeck(); } });
  const prTrail = h("div", { class: "ds-trail", "aria-label": "Session history" });
  const deck = h("div", { class: "ds-deck", tabindex: "0", "aria-label": "Flashcards" });
  const deckNote = h("p", { class: "ds-mono ds-deck-note" });
  const grade = h("div", { class: "ds-grade", hidden: true });
  const prExams = h("div", { class: "ds-pr-col" });
  const prCards = h("div", { class: "ds-pr-col" });
  const practice = h("section", { class: "ds-sheet ds-practice", "aria-label": T.practice },
    h("header", { class: "ds-pr-head" },
      h("div", { class: "ds-pr-titlewrap" }, prEyebrow, h("div", { class: "ds-pr-sub" }, prStats, prScopeBtn, prTrail)),
      h("button", { type: "button", class: "ds-ghostbtn", "aria-label": T.close, onclick: () => go("canvas") }, "×")),
    h("div", { class: "ds-pr-scroll" },
      h("div", { class: "ds-pr-hero" }, deck, grade, deckNote),
      h("div", { class: "ds-pr-more" }, prExams, prCards)));

  const toastEl = h("div", { class: "ds-toast", role: "status", "aria-live": "polite" });
  el.append(atlas, readerEl, practice, zoomHint, ctxChip, dialWrap, toastEl);

  // ======================================================================
  // DATA
  // ======================================================================
  function buildData(raw) {
    const topics = (raw.map?.map?.topics || []).filter((t) => t && t.id);
    const byId = new Map(topics.map((t) => [t.id, t]));
    const plan = raw.plan || null;
    const weeks = Array.isArray(plan?.weeks) ? plan.weeks : [];
    const docs = raw.docs || [];
    const docById = new Map(docs.map((d) => [d.id, d]));
    const resolveTopic = (id, name) => {
      if (id && byId.has(id)) return id;
      let best = null, bs = 39;
      for (const t of topics) { const s = nameScore(t.name, name); if (s > bs) { bs = s; best = t.id; } }
      return best;
    };
    const mastery = new Map();
    for (const m of raw.mastery?.topics || []) {
      const id = resolveTopic(m.topicId, m.topicName);
      if (id) mastery.set(id, { score: m.score, evidence: m.evidence ?? 1 });
    }
    const cardsByTopic = new Map();
    const now = Date.now();
    for (const c of raw.cards || []) {
      if (!c || c.suspended) continue;
      const id = resolveTopic(c.topicId, c.topicName);
      if (!id) continue;
      const r = c.stability > 0 && c.lastReviewAt ? retrievability(c.stability, (now - c.lastReviewAt) / DAY) : null;
      const due = !c.dueAt || c.dueAt <= now;
      if (!cardsByTopic.has(id)) cardsByTopic.set(id, []);
      cardsByTopic.get(id).push({ id: c.id, r, due, isNew: c.state === "new" });
    }
    // Week of each topic (study plan), then prerequisite depth.
    const weekOf = new Map();
    weeks.forEach((w, wi) => {
      for (const t of topics) {
        if (weekOf.has(t.id)) continue;
        if (Number.isFinite(t.weekNum) && t.weekNum === w.weekNum) { weekOf.set(t.id, wi); continue; }
      }
    });
    for (const t of topics) {
      if (weekOf.has(t.id)) continue;
      let best = -1, bs = 39;
      weeks.forEach((w, wi) => {
        const s = Math.max(nameScore(w.title, t.name), ...(w.topics || []).map((x) => nameScore(x, t.name) - 5));
        if (s > bs) { bs = s; best = wi; }
      });
      if (best >= 0) weekOf.set(t.id, best);
    }
    const prereqs = new Map(topics.map((t) => [t.id, (t.prerequisites || []).filter((p) => byId.has(p) && p !== t.id)]));
    const dependents = new Map(topics.map((t) => [t.id, []]));
    for (const [id, ps] of prereqs) for (const p of ps) dependents.get(p).push(id);
    const depth = new Map();
    const seen = new Set();
    const depthOf = (id) => {
      if (depth.has(id)) return depth.get(id);
      if (seen.has(id)) return 0;
      seen.add(id);
      const ps = prereqs.get(id) || [];
      const d = ps.length ? 1 + Math.max(...ps.map(depthOf)) : 0;
      depth.set(id, d);
      return d;
    };
    topics.forEach((t) => depthOf(t.id));
    const slides = raw.map?.stats?.byTopic || {};
    // When 3+ topics share the same leading 2-word course prefix (e.g. "AI Product "), trim it for compact Atlas node labels.
    const prefixCounts = new Map();
    for (const t of topics) {
      const ws = splitName(t.name).label.split(/\s+/);
      if (ws.length >= 3) {
        const pre = `${ws[0]} ${ws[1]}`.toLowerCase();
        prefixCounts.set(pre, (prefixCounts.get(pre) || 0) + 1);
      }
    }
    let commonPrefix = "";
    for (const [pre, cnt] of prefixCounts) if (cnt >= 3 && cnt >= topics.length * 0.45) commonPrefix = pre;
    const shortLabel = (name) => {
      const lbl = splitName(name).label;
      if (commonPrefix && lbl.toLowerCase().startsWith(commonPrefix + " ")) {
        const rest = lbl.slice(commonPrefix.length + 1).trim();
        if (rest.length >= 4) return rest;
      }
      return lbl;
    };
    return { topics, byId, plan, weeks, docs, docById, mastery, cardsByTopic, weekOf, prereqs, dependents, depth, slides, resolveTopic, shortLabel, version: raw.map?.version };
  }

  function load(force = false) {
    if (!courseId) return Promise.resolve(null);
    if (loading && !force) return loading;
    const my = ++loadToken;
    const cid = courseId;
    loading = Promise.all([
      api(`/api/courses/${cid}/map?optional=1`).catch(() => null),
      api(`/api/courses/${cid}/mastery`).catch(() => ({ topics: [] })),
      api(`/api/courses/${cid}/study-plan`).catch(() => null),
      api(`/api/courses/${cid}/cards`).catch(() => ({ cards: [] })),
      courseDocuments(cid).catch(() => []),
    ]).then(([map, mastery, plan, cards, docs]) => {
      if (my !== loadToken) return data;
      data = buildData({ map, mastery, plan, cards: cards?.cards || [], docs });
      if (!courseTitle) courseTitle = plan?.courseTitle || "";
      if (lastCtx) applyContext(lastCtx, { silent: true });
      renderAtlas();
      paintCtxChip();
      if (surface === "practice") refreshDeck();
      return data;
    });
    return loading;
  }

  // ======================================================================
  // SURFACES + PAPER DEPTH
  // ======================================================================
  const stageRect = () => el.getBoundingClientRect();
  const rectOf = (node) => { const r = node?.getBoundingClientRect?.(); return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };

  function setPaperVars({ tx = 0, ty = 0, s = 1 } = {}) {
    if (!viewPage) return;
    viewPage.style.setProperty("--ds-tx", `${tx}px`);
    viewPage.style.setProperty("--ds-ty", `${ty}px`);
    viewPage.style.setProperty("--ds-s", String(s));
  }

  // Where the receded paper sits in the Atlas: a live miniature tethered above the context node.
  // Untransformed layout box of the paper (offset* ignore CSS transforms).
  function paperBox() {
    const p = paperEl();
    if (!p || !p.offsetWidth) { const S = stageRect(); return { left: S.left, top: S.top, width: S.width, height: S.height }; }
    let left = 0, top = 0;
    for (let n = p; n; n = n.offsetParent) { left += n.offsetLeft; top += n.offsetTop; }
    return { left, top, width: p.offsetWidth, height: p.offsetHeight };
  }

  // #desk-paper is a full-viewport wrapper; the visible sheet (.scroller) is the stage rect when unsplit.
  // translate(tx,ty) scale(s) with origin 0 0 on the wrapper maps the sheet's top-left to the target.
  function sheetTransform(x, y, s) {
    const S = stageRect(), P = paperBox();
    return { tx: x - P.left - s * (S.left - P.left), ty: y - P.top - s * (S.top - P.top), s };
  }

  function tileGeom(topicId) {
    const S = stageRect();
    const pw = S.width || 1, ph = S.height || 1;
    // On dense multi-row courses (12+ topics), tuck the miniature paper into the open top-right sky so it covers zero nodes.
    if (geom?.dense) {
      const tileW = clamp(S.width * 0.125, 76, 108);
      const s = tileW / pw;
      const tileH = ph * s;
      const x = S.width - tileW - 18, y = 14;
      return { ...sheetTransform(S.left + x, S.top + y, s), x, y, w: tileW, h: tileH };
    }
    const tileW = clamp(S.width * 0.14, 92, 146);
    const s = tileW / pw;
    const tileH = ph * s;
    const n = geom?.pos.get(topicId || homeTopic());
    let cx, bottom;
    if (n) {
      cx = n.x;
      bottom = n.y - n.r - 36;
      if (bottom - tileH < 86) {
        const altBottom = n.y + n.r + tileH + 74;
        if (altBottom < S.height - 178) bottom = altBottom;
        else bottom = 86 + tileH;
      }
    } else {
      cx = clamp(geom?.left ?? 90, tileW / 2 + 16, S.width) - 6;
      bottom = S.height - 180;
    }
    cx = clamp(cx, tileW / 2 + 14, S.width - tileW / 2 - 72);
    const x = cx - tileW / 2, y = bottom - tileH;
    return { ...sheetTransform(S.left + x, S.top + y, s), x, y, w: tileW, h: tileH };
  }

  function placeTile(topicId) {
    const g = tileGeom(topicId);
    setPaperVars(g);
    Object.assign(tileHit.style, { left: `${g.x}px`, top: `${g.y}px`, width: `${g.w}px`, height: `${g.h}px` });
    Object.assign(tileLabel.style, { left: `${g.x}px`, top: `${g.y + g.h + 6}px`, width: `${g.w}px` });
    return g;
  }

  function practiceDepth() {
    const S = stageRect();
    const s = 0.9;
    setPaperVars(sheetTransform(S.left + (S.width * (1 - s)) / 2, S.top - S.height * 0.03, s));
  }

  // The Reader slides in from the rail side (left); #desk-paper shifts right by --ds-split.
  function setSplit(px) {
    const v = `${Math.round(px)}px`;
    viewPage?.style.setProperty("--ds-split", v);
    el.style.setProperty("--ds-reader-w", v);
    if (px > 0) el.style.setProperty("--ds-rw", v);
  }
  let readerW = Number(localStorage.getItem("lt-ds-reader-w")) || 0;
  const readerWidth = () => {
    const W = stageRect().width;
    const want = readerW || W * 0.43;
    return clamp(want, Math.min(272, W * 0.48), Math.max(280, W - 290));
  };

  function go(name, opts = {}) { setSurface(name, { ...opts, emit: true }); }

  function setSurface(name, { source = "stage", emit = true, diveFrom = null } = {}) {
    if (!SURFACES.includes(name)) return;
    const prev = surface;
    if (name === prev && !diveFrom) return;
    surface = name;
    el.dataset.surface = name;
    zoomHint.classList.remove("on");
    toastEl.classList.remove("on");
    hideSel();
    const noAnim = reducedMotion();

    if (name === "atlas") {
      if (prev === "reader") setSplit(0);
      if (!data) load();
      renderAtlas();
      // From canvas: paper recedes into the node of the current context.
      viewPage && (viewPage.dataset.dsSurface = "atlas");
      placeTile(focusId);
      selectedId = selectedId || focusId;
      paintSelection();
      setTimeout(() => atlas.focus?.(), 50);
    } else if (name === "canvas") {
      if (prev === "reader") setSplit(0);
      if (diveFrom && geom && !noAnim) {
        // Dive: snap the paper to the picked node's miniature, then let it grow to full size.
        viewPage?.classList.add("ds-live");
        viewPage && (viewPage.dataset.dsSurface = "atlas");
        placeTile(diveFrom);
        void paperEl()?.offsetWidth;
        viewPage?.classList.remove("ds-live");
      }
      requestAnimationFrame(() => {
        viewPage && (viewPage.dataset.dsSurface = "canvas");
        setPaperVars();
      });
      lens.hidden = true;
      atlas.classList.remove("has-lens");
    } else if (name === "reader") {
      viewPage && (viewPage.dataset.dsSurface = "reader");
      setPaperVars();
      setSplit(readerWidth());
      openPendingDoc();
    } else if (name === "practice") {
      if (prev === "reader") setSplit(0);
      viewPage && (viewPage.dataset.dsSurface = "practice");
      practiceDepth();
      buildPractice();
      refreshDeck();
      setTimeout(() => deck.focus({ preventScroll: true }), 60);
    }
    paintDial();
    markAnchor();
    if (emit) bus.emit("surface", { name, source });
  }

  function paintDial() {
    for (const [name, b] of dialBtns) b.setAttribute("aria-pressed", String(name === surface));
  }

  // ======================================================================
  // CONTEXT (linked across panes)
  // ======================================================================
  function topicForCtx(c) {
    if (!data || !c) return null;
    if (c.topicId && data.byId.has(c.topicId)) return c.topicId;
    if (c.topicId || c.topicName) { const r = data.resolveTopic(c.topicId, c.topicName); if (r) return r; }
    if (Number.isFinite(c.weekIndex) && data.weeks.length) {
      // Accept 0-based index; fall back to 1-based weekNum.
      const w = data.weeks[c.weekIndex] && c.weekIndex < data.weeks.length ? data.weeks[c.weekIndex] : data.weeks.find((x) => x.weekNum === c.weekIndex);
      const wi = data.weeks.indexOf(w);
      const hit = data.topics.find((t) => data.weekOf.get(t.id) === wi);
      if (hit) return hit.id;
    }
    if (c.documentId) {
      const hit = data.topics.find((t) => (t.docs || []).includes(c.documentId) || (t.slideRefs || []).some((r) => r.documentId === c.documentId));
      if (hit) return hit.id;
    }
    return null;
  }

  function firstRef(topicId) {
    const t = data?.byId.get(topicId);
    if (!t) return null;
    const r = (t.slideRefs || [])[0];
    if (r?.documentId) return { documentId: r.documentId, page: r.pageFrom || 1 };
    if ((t.docs || [])[0]) return { documentId: t.docs[0], page: 1 };
    return null;
  }

  // Where "this page" lives in the Atlas before any topic is picked: today's focus, else the first gap.
  function homeTopic() {
    if (!data?.topics.length) return null;
    const f = (data.plan?.todayFocus || [])[0];
    if (f) {
      const wi = data.weeks.findIndex((w) => w.weekNum === f.weekNum);
      const byWeek = wi >= 0 && data.topics.find((t) => data.weekOf.get(t.id) === wi);
      if (byWeek) return byWeek.id;
      const byName = data.resolveTopic(null, f.title);
      if (byName) return byName;
    }
    return (data.topics.find((t) => toneOf(t.id) !== "strong") || data.topics[0]).id;
  }

  function weekIndexOf(topicId) {
    const wi = data?.weekOf.get(topicId);
    return Number.isFinite(wi) ? wi : undefined;
  }

  function applyContext(c, { silent = false } = {}) {
    lastCtx = c;
    const prevFocus = focusId;
    const tid = topicForCtx(c);
    if (tid) focusId = tid;
    // Reader follows the context's document (or the topic's first slide).
    const ref = c.documentId ? { documentId: c.documentId, page: c.page || 1 } : tid && tid !== prevFocus ? firstRef(tid) : null;
    if (ref) {
      pendingDoc = ref;
      if (surface === "reader") openPendingDoc();
    }
    if (silent) return;
    paintCtxChip(true);
    paintFocus(true);
    if (surface === "atlas") { selectedId = focusId; paintSelection(); placeTile(focusId); }
    if (surface === "practice") refreshDeck();
    markAnchor();
  }

  function emitContext(topicId, source, extra = {}) {
    const t = data?.byId.get(topicId);
    if (!t) return;
    focusId = topicId;
    const ref = firstRef(topicId);
    const detail = {
      courseId, topicId, topicName: t.name, weekIndex: weekIndexOf(topicId),
      documentId: ref?.documentId, page: ref?.page, source, ...extra
    };
    Object.keys(detail).forEach((k) => detail[k] === undefined && delete detail[k]);
    lastCtx = detail;
    if (ref) pendingDoc = ref;
    paintFocus(true);
    paintCtxChip(true);
    markAnchor();
    bus.emit("context", detail);
  }

  // Exactly one element in the stage carries data-ctx-anchor: what represents the context right now.
  function markAnchor() {
    el.querySelectorAll("[data-ctx-anchor]").forEach((n) => n.removeAttribute("data-ctx-anchor"));
    let a = null;
    if (surface === "atlas") a = atlasSvg.querySelector(`.ds-node[data-id="${CSS.escape(focusId || "")}"] .ds-core`) || atlasHead;
    else if (surface === "reader") a = rdHead;
    else if (surface === "practice") a = deck.querySelector(".ds-card.top") || deck;
    else a = ctxChip;
    a?.setAttribute("data-ctx-anchor", "");
  }

  function paintCtxChip(ripple = false) {
    const t = focusId && data?.byId.get(focusId);
    const nm = t ? splitName(t.name) : null;
    const wi = t ? weekIndexOf(t.id) : undefined;
    const tag = t ? (Number.isFinite(wi) ? `W${data.weeks[wi]?.weekNum ?? wi + 1}` : nm.tag || "TOPIC") : "COURSE";
    ctxText.replaceChildren(h("b", { class: "ds-mono" }, tag), h("span", {}, t ? nm.label : (courseTitle || "Atlas")));
    // Mini constellation: one dot per topic, the context topic lit.
    ctxDots.replaceChildren(...(data?.topics || []).slice(0, 14).map((x) => {
      const tone = toneOf(x.id);
      return h("i", { class: `t-${tone}${x.id === focusId ? " on" : ""}` });
    }));
    ctxChip.hidden = !data?.topics?.length;
    if (ripple) {
      pulse(ctxChip);
      ctxChip.classList.add("open");
      clearTimeout(chipTimer);
      chipTimer = setTimeout(() => ctxChip.classList.remove("open"), 2600);
    }
  }
  let chipTimer = null;

  function pulse(node) {
    if (!node || reducedMotion()) return;
    node.classList.remove("ds-pulse");
    void node.offsetWidth;
    node.classList.add("ds-pulse");
    setTimeout(() => node.classList.remove("ds-pulse"), 700);
  }

  function toneOf(id) {
    const m = data?.mastery.get(id);
    return masteryTone(m?.score, { assessed: Boolean(m && m.evidence) });
  }

  // ======================================================================
  // ATLAS RENDERING
  // ======================================================================
  function layout(W, H) {
    const topics = data.topics;
    const n = topics.length;
    const left = clamp(W * 0.065, 42, 76), right = clamp(W * 0.21, 134, 184);
    const top = 124, bottom = 166;
    const usableW = Math.max(120, W - left - right), usableH = Math.max(120, H - top - bottom);
    // Columns: study-plan weeks if they separate topics, else prerequisite depth, else balanced chunks.
    let colOf = new Map();
    const weeksUsed = new Set(topics.map((t) => data.weekOf.get(t.id)).filter(Number.isFinite));
    if (weeksUsed.size >= 2) {
      const order = [...weeksUsed].sort((a, b) => a - b);
      const spill = order.length;
      for (const t of topics) { const w = data.weekOf.get(t.id); colOf.set(t.id, Number.isFinite(w) ? order.indexOf(w) : spill); }
    } else if (Math.max(0, ...data.depth.values()) > 0) {
      for (const t of topics) colOf.set(t.id, data.depth.get(t.id) || 0);
    } else {
      const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n * 1.6))));
      const per = Math.ceil(n / cols);
      topics.forEach((t, i) => colOf.set(t.id, Math.floor(i / per)));
    }
    const colIds = [...new Set(colOf.values())].sort((a, b) => a - b);
    const nCols = colIds.length || 1;
    const colW = usableW / nCols;
    const maxPerCol = Math.max(1, ...colIds.map((cid) => topics.filter((t) => colOf.get(t.id) === cid).length));
    const dense = maxPerCol >= 3;
    const amp = dense ? Math.min(28, usableH * 0.08) : Math.min(64, usableH * 0.21);
    const midY = top + usableH * 0.54;
    // Higher stagger when single-row so neighbouring labels never sit on the same baseline.
    const riverY = (x) => {
      const u = (x - left) / usableW;
      return midY + amp * Math.sin(u * Math.PI * 2.15 + 0.55);
    };
    const maxW = Math.max(0.0001, ...topics.map((t) => t.weight || 0));
    const k = clamp(W / 980, 0.62, 1.12) * (dense ? 0.78 : 1);
    const pos = new Map();
    const columns = colIds.map((cid, ci) => {
      const x = left + colW * (ci + 0.5);
      const ids = topics.filter((t) => colOf.get(t.id) === cid).map((t) => t.id);
      const spacing = Math.min(136, usableH / Math.max(1, ids.length));
      // When single-row and columns are tight, nudge alternate columns slightly to keep labels apart.
      const alt = !dense && colW < 96 ? (ci % 2 === 0 ? 18 : -18) : 0;
      ids.forEach((id, j) => {
        const t = data.byId.get(id);
        const r = (11 + 14 * Math.sqrt((t.weight || maxW * 0.4) / maxW)) * k;
        const y = clamp(riverY(x) + alt + (j - (ids.length - 1) / 2) * spacing, top + r, H - bottom - r);
        pos.set(id, { x, y, r, col: ci });
      });
      const wis = ids.map((id) => data.weekOf.get(id)).filter(Number.isFinite);
      const label = wis.length ? `W${data.weeks[wis[0]]?.weekNum ?? wis[0] + 1}` : "";
      return { x, label, ids };
    });
    const exam = data.plan?.examDate ? (() => { const x = Math.min(W - right * 0.52, W - 118); return { x, y: clamp(riverY(x), top + 20, H - bottom - 30) }; })() : null;
    const pts = columns.map((c) => {
      const ys = c.ids.map((id) => pos.get(id)?.y).filter(Number.isFinite);
      return [c.x, ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : riverY(c.x)];
    });
    pts.unshift([left * 0.35, pts[0]?.[1] ?? midY]);
    if (exam) pts.push([exam.x, exam.y]);
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const mx = (x0 + x1) / 2;
      d += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`;
    }
    return { W, H, left, right, top, bottom, colW, pos, columns, exam, river: d, riverY, dense, labelMax: clamp(Math.floor((colW - 2) / 6.1), 11, 22) };
  }

  function edgePath(a, b) {
    const mx = (a.x + b.x) / 2;
    if (Math.abs(a.x - b.x) < 4) return `M${a.x},${a.y} C${a.x + 40},${a.y} ${b.x + 40},${b.y} ${b.x},${b.y}`;
    return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`;
  }

  function renderAtlas() {
    const S = stageRect();
    const W = Math.max(320, Math.round(S.width)), H = Math.max(320, Math.round(S.height));
    atlasSvg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    atlasSvg.setAttribute("width", W);
    atlasSvg.setAttribute("height", H);
    paintAtlasHead();
    if (!data) {
      atlasSvg.replaceChildren();
      atlasMsg.hidden = false;
      atlasMsg.textContent = T.loading;
      geom = null;
      return;
    }
    if (!data.topics.length) {
      atlasSvg.replaceChildren();
      atlasMsg.hidden = false;
      atlasMsg.textContent = T.noTopics;
      geom = null;
      return;
    }
    atlasMsg.hidden = true;
    geom = layout(W, H);
    const defs = svg("defs", {},
      ...["strong", "review", "weak", "unassessed", "ctx"].map((tone) => svg("radialGradient", { id: `ds-glow-${tone}` },
        svg("stop", { offset: "0%", class: `ds-glow-stop g-${tone}`, "stop-opacity": "0.55" }),
        svg("stop", { offset: "55%", class: `ds-glow-stop g-${tone}`, "stop-opacity": "0.12" }),
        svg("stop", { offset: "100%", class: `ds-glow-stop g-${tone}`, "stop-opacity": "0" }))));
    const cols = svg("g", { class: "ds-cols" }, geom.columns.map((c, ci) => c.label ? svg("g", { class: "ds-col", "data-col": ci },
      svg("line", { x1: c.x, x2: c.x, y1: 112, y2: H - geom.bottom + 30 }),
      svg("text", { x: c.x, y: 104, class: "ds-col-label" }, document.createTextNode(c.label))) : null));
    const river = svg("path", { d: geom.river, class: "ds-river" });
    const route = svg("path", { d: geom.river, class: "ds-route" });
    const edges = svg("g", { class: "ds-edges" });
    for (const t of data.topics) for (const p of data.prereqs.get(t.id) || []) {
      const a = geom.pos.get(p), b = geom.pos.get(t.id);
      if (a && b) edges.append(svg("path", { d: edgePath(a, b), class: "ds-edge", "data-from": p, "data-to": t.id }));
    }
    const nodes = svg("g", { class: "ds-nodes" }, data.topics.map((t) => nodeEl(t)));
    const exam = geom.exam ? examEl(geom.exam) : null;
    atlasSvg.classList.toggle("is-dense", Boolean(geom.dense));
    atlasSvg.replaceChildren(defs, cols, river, route, edges, nodes, exam);
    paintFocus(false);
    paintSelection();
    if (surface === "atlas") placeTile(focusId);
    markAnchor();
  }

  function nodeEl(t) {
    const p = geom.pos.get(t.id);
    const m = data.mastery.get(t.id);
    const tone = toneOf(t.id);
    const pct = m && m.evidence ? Math.round((m.score <= 1 ? m.score * 100 : m.score)) : null;
    const nm = splitName(t.name);
    const lines = wrapWords(data.shortLabel(t.name), geom.labelMax, 2);
    const cards = data.cardsByTopic.get(t.id) || [];
    const due = cards.filter((c) => c.due).length;
    const R = p.r + 5;
    const circ = 2 * Math.PI * R;
    const arc = pct == null ? null : svg("circle", {
      r: R, class: "ds-arc", "stroke-dasharray": `${(circ * pct) / 100} ${circ}`, transform: "rotate(-90)"
    });
    // Satellites: one per card, lit by current recall (emerald strong / ochre fading / vermilion due).
    const sats = cards.slice(0, 28).map((c, i, arr) => {
      const a = (i / arr.length) * Math.PI * 2 - Math.PI / 2;
      const rr = p.r + 12;
      const cls = c.due && !c.isNew ? "weak" : c.r == null ? "new" : c.r > 0.85 ? "strong" : c.r > 0.6 ? "review" : "weak";
      return svg("circle", { cx: (Math.cos(a) * rr).toFixed(1), cy: (Math.sin(a) * rr).toFixed(1), r: 1.7, class: `ds-sat s-${cls}` });
    });
    const meta = [pct == null ? "—" : `${pct}%`, due ? `${due} DUE` : cards.length ? `${cards.length}C` : ""].filter(Boolean).join(" · ");
    const ly = p.r + 22;
    const g = svg("g", { class: `ds-node tone-${tone}`, "data-id": t.id, transform: `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`, tabindex: "-1" },
      svg("circle", { r: p.r + 30, class: "ds-halo", fill: `url(#ds-glow-${tone})` }),
      svg("g", { class: "ds-node-body" },
        svg("circle", { r: p.r + 10, class: "ds-ctxring" }),
        svg("circle", { r: R, class: "ds-track" }),
        arc,
        svg("circle", { r: p.r, class: "ds-core" }),
        svg("text", { class: "ds-node-num", y: 4 }, document.createTextNode(pct == null ? "·" : String(pct))),
        ...sats),
      svg("text", { class: "ds-label", y: ly }, lines.map((l, i) => svg("tspan", { x: 0, dy: i ? 15 : 0 }, document.createTextNode(l)))),
      svg("text", { class: "ds-meta", y: ly + lines.length * 15 + 2 }, document.createTextNode(meta)),
      svg("circle", { r: p.r + 18, class: "ds-hit" }));
    g.addEventListener("click", (e) => { e.stopPropagation(); selectNode(t.id, { emit: true }); });
    g.addEventListener("dblclick", (e) => { e.stopPropagation(); dive(t.id); });
    g.addEventListener("pointerenter", () => g.classList.add("hover"));
    g.addEventListener("pointerleave", () => g.classList.remove("hover"));
    return g;
  }

  function examEl(e) {
    const days = daysUntil(data.plan.examDate);
    const star = "M0,-13 L3.2,-3.2 L13,0 L3.2,3.2 L0,13 L-3.2,3.2 L-13,0 L-3.2,-3.2 Z";
    const g = svg("g", { class: "ds-exam", transform: `translate(${e.x.toFixed(1)},${e.y.toFixed(1)})`, role: "button", tabindex: "-1" },
      svg("circle", { r: 34, class: "ds-halo", fill: "url(#ds-glow-ctx)" }),
      svg("path", { d: star, class: "ds-star" }),
      svg("text", { y: 30, class: "ds-label" }, document.createTextNode("Exam")),
      svg("text", { y: 44, class: "ds-meta" }, document.createTextNode(`${fmtDate(data.plan.examDate, { day: "numeric", month: "short" }).toUpperCase()}${Number.isFinite(days) ? ` · ${Math.max(0, days)}D` : ""}`)),
      svg("circle", { r: 28, class: "ds-hit" }));
    g.addEventListener("click", (ev) => { ev.stopPropagation(); go("practice"); });
    return g;
  }

  function paintAtlasHead() {
    const plan = data?.plan;
    const slides = data ? Object.values(data.slides).reduce((a, s) => a + (s?.slidePages || 0), 0) : 0;
    const due = data ? [...data.cardsByTopic.values()].flat().filter((c) => c.due).length : 0;
    const bits = data ? [
      `${data.topics.length} TOPICS`,
      slides ? `${slides} SLIDES` : null,
      due ? `${due} CARDS DUE` : null,
      Number.isFinite(plan?.readinessPct) ? `READINESS ${plan.readinessPct}%` : null,
      plan?.examDate ? T.examIn(daysUntil(plan.examDate)) : null,
    ].filter(Boolean) : [];
    atlasHead.replaceChildren(
      h("span", { class: "ds-eyebrow" }, T.atlasEyebrow),
      h("strong", { class: "ds-atlas-title" }, courseTitle || plan?.courseTitle || ""),
      h("span", { class: "ds-mono ds-atlas-stats" }, bits.join(" · ")));
  }

  // Context topic lit; its prerequisites as foundations; the route from it to the exam traced in light.
  function paintFocus(animate) {
    if (!geom) return;
    const prereqSet = new Set(), depSet = new Set();
    if (focusId) {
      const walk = (id, adj, set) => { for (const n of adj.get(id) || []) if (!set.has(n)) { set.add(n); walk(n, adj, set); } };
      walk(focusId, data.prereqs, prereqSet);
      walk(focusId, data.dependents, depSet);
    }
    const focusCol = focusId ? geom.pos.get(focusId)?.col : null;
    atlasSvg.classList.toggle("has-focus", Boolean(focusId));
    atlasSvg.querySelectorAll(".ds-node").forEach((g) => {
      const id = g.dataset.id;
      g.classList.toggle("is-focus", id === focusId);
      g.classList.toggle("is-pre", prereqSet.has(id));
      g.classList.toggle("is-dep", depSet.has(id));
    });
    atlasSvg.querySelectorAll(".ds-edge").forEach((p) => {
      const on = (p.dataset.to === focusId || depSet.has(p.dataset.to)) && (p.dataset.from === focusId || depSet.has(p.dataset.from));
      const pre = prereqSet.has(p.dataset.from) && (prereqSet.has(p.dataset.to) || p.dataset.to === focusId);
      p.classList.toggle("on", on);
      p.classList.toggle("pre", pre);
    });
    atlasSvg.querySelectorAll(".ds-col").forEach((c) => c.classList.toggle("on", Number(c.dataset.col) === focusCol));
    // Route: the stretch of river from the context column to the exam.
    const route = atlasSvg.querySelector(".ds-route");
    if (route) {
      const len = route.getTotalLength?.() || 0;
      const fp = focusId && geom.pos.get(focusId);
      if (!fp || !len) { route.style.strokeDasharray = `0 ${len || 1}`; return; }
      // Find the length along the river at the focus x (binary search).
      let lo = 0, hi = len;
      for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (route.getPointAtLength(mid).x < fp.x) lo = mid; else hi = mid; }
      const start = lo;
      route.style.transition = "none";
      route.style.strokeDasharray = `0 ${start} ${len - start} ${len}`;
      if (animate && !reducedMotion()) {
        route.style.strokeDasharray = `0 ${start} 0 ${len}`;
        void route.getBoundingClientRect();
        route.style.transition = "stroke-dasharray 650ms var(--ease-desk, cubic-bezier(.16,1,.3,1))";
        route.style.strokeDasharray = `0 ${start} ${len - start} ${len}`;
      }
    }
    if (animate) pulse(atlasSvg.querySelector(`.ds-node[data-id="${CSS.escape(focusId || "")}"]`));
  }

  function selectNode(id, { emit = false } = {}) {
    selectedId = id;
    if (emit) emitContext(id, "atlas");
    paintSelection();
    if (surface === "atlas") placeTile(id);
  }

  function paintSelection() {
    atlasSvg.querySelectorAll(".ds-node").forEach((g) => g.classList.toggle("is-sel", g.dataset.id === selectedId));
    const t = selectedId && data?.byId.get(selectedId);
    const p = t && geom?.pos.get(t.id);
    if (!t || !p || surface !== "atlas") { lens.hidden = true; atlas.classList.remove("has-lens"); atlasSvg.querySelector(".ds-leader")?.setAttribute("d", ""); return; }
    const nm = splitName(t.name);
    const m = data.mastery.get(t.id);
    const tone = toneOf(t.id);
    const pct = m && m.evidence ? Math.round(m.score <= 1 ? m.score * 100 : m.score) : null;
    const cards = data.cardsByTopic.get(t.id) || [];
    const due = cards.filter((c) => c.due).length;
    const ref = firstRef(t.id);
    const st = data.slides[t.id] || {};
    const wi = weekIndexOf(t.id);
    const eyebrow = [Number.isFinite(wi) ? `WEEK ${data.weeks[wi]?.weekNum ?? wi + 1}` : nm.tag, `TOPIC ${data.topics.indexOf(t) + 1}/${data.topics.length}`].filter(Boolean).join(" · ");
    const summary = String(t.summary || "").replace(/^Week\s+\d+\s*\([^)]*\):\s*/i, "");
    lens.replaceChildren(
      h("div", { class: "ds-lens-main" },
        h("span", { class: "ds-eyebrow" }, eyebrow),
        h("strong", { class: "ds-lens-title" }, nm.label),
        summary ? h("p", { class: "ds-lens-sum" }, summary) : null),
      h("div", { class: "ds-lens-side" },
      h("div", { class: "ds-lens-stats ds-mono" },
        h("span", {}, h("i", { class: `ds-led t-${tone}` }), pct == null ? "NOT ASSESSED" : `MASTERY ${pct}%`),
        st.slidePages ? h("span", {}, `${st.slidePages} P`) : null,
        cards.length ? h("span", {}, `${cards.length} CARDS${due ? ` · ${due} DUE` : ""}`) : null),
      h("div", { class: "ds-lens-actions" },
        h("button", { type: "button", class: "ds-btn primary", onclick: () => dive(t.id) }, T.dive, h("kbd", {}, "↵")),
        ref ? h("button", { type: "button", class: "ds-btn", onclick: () => { emitContext(t.id, "atlas"); pendingDoc = ref; go("reader"); } }, T.read) : null,
        h("button", { type: "button", class: "ds-btn", onclick: () => { emitContext(t.id, "atlas"); go("practice"); } }, T.drill),
        h("button", { type: "button", class: "ds-btn quiet", onclick: () => { emitContext(t.id, "atlas"); go("canvas"); askTopic(t); } }, T.askHoo))));
    lens.hidden = false;
    atlas.classList.add("has-lens");
    // Inspector docks along the bottom of the Atlas; a hairline leader ties it to the node.
    const lensTop = lens.offsetTop || (geom.H - 150);
    const y0 = p.y + p.r + 44;
    let leader = atlasSvg.querySelector(".ds-leader");
    if (!leader) { leader = svg("path", { class: "ds-leader" }); atlasSvg.append(leader); }
    leader.setAttribute("d", y0 < lensTop - 6 ? `M${p.x},${y0} L${p.x},${lensTop - 4}` : "");
  }

  function dive(id) {
    emitContext(id, "atlas");
    setSurface("canvas", { diveFrom: id });
  }

  function askTopic(t) {
    const nm = splitName(t.name);
    bus.emit("ask", { prompt: `Help me understand the key ideas of "${nm.label}" step by step, starting from what I already know.`, send: false, ref: firstRef(t.id) || undefined });
  }

  function moveSelection(dir) {
    if (!data?.topics.length || !geom) return;
    const order = [...data.topics].sort((a, b) => { const pa = geom.pos.get(a.id), pb = geom.pos.get(b.id); return pa.x - pb.x || pa.y - pb.y; });
    const i = order.findIndex((t) => t.id === selectedId);
    const next = order[(i + dir + order.length) % order.length] || order[0];
    selectNode(next.id, { emit: true });
  }

  atlas.addEventListener("click", (e) => { if (e.target === atlas || e.target === atlasSvg) { selectedId = null; paintSelection(); } });

  // ======================================================================
  // SEMANTIC ZOOM (pinch / ctrl+wheel)
  // ======================================================================
  let zoomP = 0, zoomTimer = null, zoomTarget = null, zoomMode = null;
  function nearestNode(clientX, clientY) {
    if (!geom) return null;
    const S = stageRect();
    const x = clientX - S.left, y = clientY - S.top;
    let best = null, bd = Infinity;
    for (const [id, p] of geom.pos) { const d = Math.hypot(p.x - x, p.y - y) - p.r; if (d < bd) { bd = d; best = id; } }
    return bd < 90 ? best : null;
  }
  function onWheel(e) {
    if (!e.ctrlKey || viewPage?.hidden) return;
    if (!el.contains(e.target) && !paperEl()?.contains(e.target)) return;
    e.preventDefault();
    const d = clamp(e.deltaY, -40, 40) * 0.0085;
    if (surface === "canvas" || zoomMode === "out") {
      if (d <= 0 && zoomMode !== "out") return;
      if (!zoomMode) {
        zoomMode = "out"; zoomP = 0;
        if (!data) load();
        if (!geom) renderAtlas();
        el.dataset.surface = "zoom";
        viewPage.dataset.dsSurface = "zoom";
        viewPage.classList.add("ds-live");
      }
      zoomP = clamp(zoomP + d, 0, 1);
      const g = tileGeom(focusId);
      setPaperVars({ tx: lerp(0, g.tx, zoomP), ty: lerp(0, g.ty, zoomP), s: lerp(1, g.s, zoomP) });
      el.style.setProperty("--ds-p", zoomP.toFixed(3));
    } else if (surface === "atlas" || zoomMode === "in") {
      if (d >= 0 && zoomMode !== "in") return;
      if (!zoomMode) {
        zoomTarget = nearestNode(e.clientX, e.clientY) || selectedId || focusId;
        if (!zoomTarget) return;
        zoomMode = "in"; zoomP = 1;
        el.dataset.surface = "zoom";
        viewPage.dataset.dsSurface = "zoom";
        viewPage.classList.add("ds-live");
        lens.hidden = true;
      }
      zoomP = clamp(zoomP + d, 0, 1);
      const g = tileGeom(zoomTarget);
      setPaperVars({ tx: lerp(0, g.tx, zoomP), ty: lerp(0, g.ty, zoomP), s: lerp(1, g.s, zoomP) });
      el.style.setProperty("--ds-p", zoomP.toFixed(3));
    }
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(endZoom, 170);
  }
  function endZoom() {
    const mode = zoomMode, p = zoomP, target = zoomTarget;
    zoomMode = null; zoomTarget = null;
    viewPage?.classList.remove("ds-live");
    el.style.removeProperty("--ds-p");
    if (mode === "out") {
      surface = "canvas";
      if (p > 0.3) setSurface("atlas");
      else { el.dataset.surface = "canvas"; viewPage.dataset.dsSurface = "canvas"; setPaperVars(); }
    } else if (mode === "in") {
      surface = "atlas";
      if (p < 0.7) { emitContext(target, "atlas"); surface = "atlas"; setSurface("canvas"); }
      else { el.dataset.surface = "atlas"; viewPage.dataset.dsSurface = "atlas"; placeTile(focusId); paintSelection(); }
    }
  }
  window.addEventListener("wheel", onWheel, { passive: false, capture: true, ...sig });

  // ======================================================================
  // READER
  // ======================================================================
  async function openPendingDoc() {
    const ref = pendingDoc || (focusId && firstRef(focusId)) || (data?.docs[0] ? { documentId: data.docs[0].id, page: 1 } : null);
    if (!ref) { rdEmpty.hidden = false; reader.el.hidden = true; paintReaderHead(); return; }
    pendingDoc = null;
    const cur = reader.current();
    rdEmpty.hidden = true;
    reader.el.hidden = false;
    if (cur && cur.documentId === ref.documentId && (cur.page || 1) === (ref.page || 1) && readerReady) { paintReaderHead(); return; }
    readerReady = true;
    const doc = data?.docById.get(ref.documentId);
    await reader.open({ documentId: ref.documentId, page: ref.page || 1, documentTitle: doc?.title || ref.title || "" });
    paintReaderHead();
    buildRuler();
    pulse(rdHead);
  }

  function paintReaderHead() {
    const cur = reader.current();
    const docs = data?.docs || [];
    const i = cur ? docs.findIndex((d) => d.id === cur.documentId) : -1;
    const tid = cur && data ? data.topics.find((t) => (t.docs || []).includes(cur.documentId) || (t.slideRefs || []).some((r) => r.documentId === cur.documentId))?.id : null;
    const wi = tid ? weekIndexOf(tid) : undefined;
    const kind = cur?.kind === "slide" ? "SLIDES" : cur?.kind === "lecture" ? "NOTES" : "READER";
    rdEyebrow.textContent = [Number.isFinite(wi) ? `W${data.weeks[wi]?.weekNum ?? wi + 1}` : null, kind].filter(Boolean).join(" · ");
    rdDocIdx.textContent = i >= 0 ? `DOC ${i + 1}/${docs.length}` : "";
    rdPrevDoc.disabled = i <= 0;
    rdNextDoc.disabled = i < 0 || i >= docs.length - 1;
    rdPinSection.hidden = !cur || cur.kind === "slide";
    readerEl.dataset.kind = cur?.kind || "";
    rdAsk.hidden = !cur;
    // The reader's own ask/pin row duplicates ours for non-slide docs.
    const own = reader.el.querySelector(".rd-actions");
    if (own) own.hidden = !cur || cur.kind !== "slide";
    rdAsk.hidden = !cur || cur.kind === "slide";
  }

  function stepDoc(dir) {
    const docs = data?.docs || [];
    const cur = reader.current();
    const i = cur ? docs.findIndex((d) => d.id === cur.documentId) : -1;
    const next = docs[i + dir];
    if (!next) return;
    pendingDoc = { documentId: next.id, page: 1 };
    openPendingDoc().then(() => {
      const tid = data.topics.find((t) => (t.docs || []).includes(next.id) || (t.slideRefs || []).some((r) => r.documentId === next.id))?.id;
      if (tid) emitContext(tid, "reader", { documentId: next.id, page: 1 });
    });
  }

  const rdScroller = () => reader.el.querySelector(".rd-body");
  function buildRuler() {
    const body = rdScroller();
    const cur = reader.current();
    rdRuler.replaceChildren();
    if (!body || !cur) return;
    if (cur.kind === "slide") {
      const doc = data?.docById.get(cur.documentId);
      const count = doc?.pageCount || 0;
      for (let p = 1; p <= Math.min(count, 60); p++) {
        rdRuler.append(h("button", { type: "button", class: `ds-tick${p === cur.page ? " on" : ""}`, title: `p. ${p}`, "aria-label": `Page ${p}`,
          onclick: () => { pendingDoc = { documentId: cur.documentId, page: p }; openPendingDoc(); } }));
      }
      return;
    }
    const heads = [...body.querySelectorAll("h2, h3, h4")].slice(1, 24);
    heads.forEach((hd) => rdRuler.append(h("button", { type: "button", class: `ds-tick lvl-${hd.tagName[1]}`, title: hd.textContent,
      onclick: () => body.scrollTo({ top: hd.offsetTop - 12, behavior: reducedMotion() ? "auto" : "smooth" }) },
      h("span", {}, hd.textContent))));
    syncRuler();
  }
  function syncRuler() {
    const body = rdScroller();
    if (!body || reader.current()?.kind === "slide") return;
    const heads = [...body.querySelectorAll("h2, h3, h4")].slice(1, 24);
    let on = 0;
    heads.forEach((hd, i) => { if (hd.offsetTop - 40 <= body.scrollTop) on = i; });
    [...rdRuler.children].forEach((b, i) => b.classList.toggle("on", i === on));
  }
  readerEl.addEventListener("scroll", () => { syncRuler(); hideSel(); }, { capture: true, ...sig });

  function askAboutDoc(ref) {
    const where = ref.kind === "slide" ? `${ref.documentTitle || "this slide"} (p. ${ref.page})` : (ref.documentTitle || "these lecture notes");
    bus.emit("ask", { prompt: `Help me understand the key ideas in ${where} step by step.`, ref: { documentId: ref.documentId, page: ref.page, title: ref.documentTitle }, send: false });
    toast("Prompt ready in the composer");
  }

  // Text selection inside the Reader -> floating Ask / Pin capsule.
  function selectionText() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return "";
    const r = sel.getRangeAt(0);
    if (!reader.el.contains(r.commonAncestorContainer)) return "";
    return sel.toString().replace(/\s+/g, " ").trim().slice(0, 700);
  }
  function hideSel() { selCap.hidden = true; }
  document.addEventListener("mouseup", (e) => {
    if (surface !== "reader" || selCap.contains(e.target)) return;
    setTimeout(() => {
      const text = selectionText();
      if (text.length < 3) { hideSel(); return; }
      const r = window.getSelection().getRangeAt(0).getBoundingClientRect();
      const R = readerEl.getBoundingClientRect();
      selCap.hidden = false;
      selCap.style.left = `${clamp(r.left - R.left + r.width / 2 - selCap.offsetWidth / 2, 8, R.width - selCap.offsetWidth - 8)}px`;
      selCap.style.top = `${Math.max(8, r.top - R.top - selCap.offsetHeight - 8)}px`;
    }, 0);
  }, sig);
  document.addEventListener("selectionchange", () => { if (!selectionText()) hideSel(); }, sig);

  function askAboutSelection() {
    const text = selectionText();
    const cur = reader.current();
    if (!text || !cur) return;
    bus.emit("ask", { prompt: `In ${cur.documentTitle || "my course notes"} it says: "${text}". Help me understand what this means and why it matters, step by step.`, ref: { documentId: cur.documentId, page: cur.page, title: cur.documentTitle }, send: false });
    window.getSelection()?.removeAllRanges();
    hideSel();
    toast("Prompt ready in the composer");
  }

  // The section the reader is looking at: heading in view + its text.
  function currentSectionText() {
    const body = rdScroller();
    if (!body) return { title: "", text: "" };
    const md = body.querySelector(".md") || body;
    const heads = [...md.querySelectorAll("h2, h3, h4")];
    let head = null;
    for (const hd of heads) if (hd.offsetTop - 40 <= body.scrollTop) head = hd;
    head = head || heads[0] || null;
    const parts = [];
    let n = head ? head.nextElementSibling : md.firstElementChild;
    while (n && !/^H[1-4]$/.test(n.tagName) && parts.join(" ").length < 700) { parts.push(n.innerText || n.textContent || ""); n = n.nextElementSibling; }
    return { title: head?.textContent || "", text: parts.join("\n").trim() };
  }

  async function excerptBlob({ eyebrow, title, text }) {
    try { await document.fonts?.ready; } catch { /* fine */ }
    const W = 560, pad = 30, scale = 2;
    const c = document.createElement("canvas");
    const g = c.getContext("2d");
    const lineWrap = (str, font, max, maxLines) => {
      g.font = font;
      const out = [];
      for (const para of String(str || "").split(/\n+/)) {
        let line = "";
        for (const w of para.split(/\s+/).filter(Boolean)) {
          const test = line ? `${line} ${w}` : w;
          if (g.measureText(test).width > max && line) { out.push(line); line = w; } else line = test;
        }
        if (line) out.push(line);
      }
      if (out.length > maxLines) { out.length = maxLines; out[maxLines - 1] = `${out[maxLines - 1].replace(/\s+\S*$/, "")} …`; }
      return out;
    };
    const fTitle = `600 18px "Instrument Sans", system-ui, sans-serif`;
    const fBody = `15px "Instrument Sans", system-ui, sans-serif`;
    const tl = title ? lineWrap(title, fTitle, W - pad * 2, 2) : [];
    const bl = lineWrap(text, fBody, W - pad * 2, 14);
    const H = pad + 16 + (tl.length ? 10 + tl.length * 24 : 0) + 12 + bl.length * 22 + pad - 4;
    c.width = W * scale; c.height = H * scale;
    g.scale(scale, scale);
    g.fillStyle = "#FFFDF8";
    g.beginPath(); g.roundRect ? g.roundRect(0.5, 0.5, W - 1, H - 1, 12) : g.rect(0.5, 0.5, W - 1, H - 1); g.fill();
    g.strokeStyle = "rgba(18,20,23,0.14)"; g.lineWidth = 1; g.stroke();
    g.fillStyle = "#1B4FFF"; g.fillRect(pad - 16, pad + 2, 3, H - pad * 2 - 2);
    g.textBaseline = "top";
    g.font = `500 10.5px "JetBrains Mono", ui-monospace, monospace`;
    if ("letterSpacing" in g) g.letterSpacing = "0.9px";
    g.fillStyle = "#7A8291"; g.fillText(String(eyebrow || "").toUpperCase().slice(0, 64), pad, pad);
    if ("letterSpacing" in g) g.letterSpacing = "0px";
    let y = pad + 16;
    if (tl.length) { y += 10; g.font = fTitle; g.fillStyle = "#121417"; for (const l of tl) { g.fillText(l, pad, y); y += 24; } }
    y += 12; g.font = fBody; g.fillStyle = "#3B4250";
    for (const l of bl) { g.fillText(l, pad, y); y += 22; }
    const blob = await new Promise((res) => c.toBlob(res, "image/png"));
    return { blob, width: W, height: H };
  }

  async function pinExcerpt(quote, srcBtn) {
    const cur = reader.current();
    if (!cur) return;
    const sec = quote ? { title: "", text: `“${quote}”` } : currentSectionText();
    if (!sec.text && !sec.title) return;
    const from = rectOf(quote ? window.getSelection()?.rangeCount && window.getSelection().getRangeAt(0) : rdScroller()) || rectOf(srcBtn);
    srcBtn && (srcBtn.disabled = true);
    try {
      const { blob, width, height } = await excerptBlob({ eyebrow: cur.documentTitle || "Course notes", title: sec.title, text: sec.text });
      const up = await uploadBlob(blob);
      const imageUrl = up.url || blobUrl(up.sha);
      bus.emit("pin", { imageUrl, documentId: cur.documentId, page: cur.page || 1, width, height, title: sec.title || cur.documentTitle || "", fromRect: from || undefined });
      window.getSelection()?.removeAllRanges();
      hideSel();
      toast(T.pinned);
    } catch (e) {
      toast(e?.message || "Could not pin this excerpt");
    } finally {
      srcBtn && (srcBtn.disabled = false);
    }
  }

  // Splitter on the Reader's right edge: drag right to widen the Reader; the paper follows live.
  rdSplitter.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    rdSplitter.setPointerCapture(e.pointerId);
    const startX = e.clientX, startW = readerWidth();
    const total = stageRect().width;
    viewPage?.classList.add("ds-live");
    el.classList.add("ds-dragging");
    const move = (ev) => { readerW = clamp(startW + (ev.clientX - startX), 270, total - 280); setSplit(readerW); };
    const up = () => {
      rdSplitter.removeEventListener("pointermove", move);
      viewPage?.classList.remove("ds-live");
      el.classList.remove("ds-dragging");
      localStorage.setItem("lt-ds-reader-w", String(Math.round(readerW)));
    };
    rdSplitter.addEventListener("pointermove", move);
    rdSplitter.addEventListener("pointerup", up, { once: true });
    rdSplitter.addEventListener("pointercancel", up, { once: true });
  }, sig);

  // ======================================================================
  // PRACTICE
  // ======================================================================
  let queue = [];
  let flipped = false;
  let outcomes = null;
  let deckToken = 0;
  let practiceScope = "topic"; // "topic" | "all"
  const trail = [];

  function buildPractice() {
    if (practiceBuilt || !courseId) return;
    practiceBuilt = true;
    try { prExams.append(renderExamsPanel(courseId)); } catch (e) { console.error("[deskStage] exams panel", e); }
    try { prCards.append(renderCardsPanel(courseId)); } catch (e) { console.error("[deskStage] cards panel", e); }
  }

  async function refreshDeck() {
    if (!courseId) return;
    const my = ++deckToken;
    let due = [];
    try { due = (await api(`/api/courses/${courseId}/cards/due`)).cards || []; } catch { due = []; }
    if (!data) await load();
    if (my !== deckToken) return;
    const t = focusId && data?.byId.get(focusId);
    const label = t ? splitName(t.name).label : "";
    const mine = t ? due.filter((c) => data.resolveTopic(c.topicId, c.topicName) === t.id) : due;
    const useTopic = Boolean(t && practiceScope === "topic" && mine.length);
    queue = useTopic ? mine : due;
    prEyebrow.textContent = `${T.practiceEyebrow} · ${useTopic ? label.toUpperCase() : T.allTopics}`;
    prStats.textContent = `${queue.length} DUE`;
    prScopeBtn.hidden = !t || !due.length || mine.length === due.length || !mine.length;
    prScopeBtn.textContent = practiceScope === "topic" ? `SHOW ALL (${due.length})` : `THIS TOPIC (${mine.length})`;
    deckNote.textContent = t && practiceScope === "topic" && !mine.length && due.length
      ? T.noneForTopic(label.toUpperCase())
      : queue.length ? T.flip.toUpperCase() : "";
    flipped = false;
    paintDeck();
  }

  function paintTrail() {
    prTrail.replaceChildren(...trail.slice(-16).map((k) => h("i", { class: `ds-led t-${k}` })));
  }

  function paintDeck() {
    const vis = queue.slice(0, 4);
    deck.replaceChildren();
    grade.hidden = true;
    if (!vis.length) {
      deck.append(h("div", { class: "ds-card top empty" }, h("div", { class: "ds-face front" }, h("p", { class: "ds-hoo" }, T.noneDue))));
      markAnchor();
      return;
    }
    vis.forEach((c, i) => {
      const card = h("div", { class: `ds-card${i === 0 ? " top" : ""}${i === 0 && flipped ? " flipped" : ""}`, style: `--i:${i}`, "data-id": c.id },
        h("div", { class: "ds-face front" },
          h("span", { class: "ds-eyebrow" }, [c.topicName, c.kind].filter(Boolean).join(" · ").toUpperCase()),
          h("div", { class: "ds-card-q md", html: renderMarkdown(c.front || "") })),
        h("div", { class: "ds-face back" },
          h("div", { class: "ds-face-head" },
            h("span", { class: "ds-eyebrow" }, "ANSWER"),
            h("button", {
              type: "button", class: "ds-card-ask",
              onclick: (ev) => {
                ev.stopPropagation();
                go("canvas");
                bus.emit("ask", { prompt: `I'm reviewing this flashcard and want to understand it deeply, step by step: "${c.front}"`, send: false });
              }
            }, T.askHoo)),
          h("div", { class: "ds-card-a md", html: renderMarkdown(c.back || "") })));
      if (i === 0) card.addEventListener("click", () => flip());
      deck.prepend(card);
    });
    if (flipped) paintGrade();
    markAnchor();
  }

  function flip() {
    if (!queue.length) return;
    flipped = !flipped;
    deck.querySelector(".ds-card.top")?.classList.toggle("flipped", flipped);
    if (flipped) {
      outcomes = null;
      paintGrade();
      api(`/api/cards/${queue[0].id}/review?preview=1`, { method: "POST", body: {} }).then((r) => { outcomes = r.outcomes; paintGrade(); }).catch(() => {});
    } else grade.hidden = true;
  }

  function fmtIvl(o) {
    const due = o?.dueAt || o?.card?.dueAt;
    const days = Number.isFinite(o?.intervalDays) ? o.intervalDays : due ? (due - Date.now()) / DAY : null;
    if (days == null) return "";
    if (days < 1 / 24) return `${Math.max(1, Math.round(days * 1440))}M`;
    if (days < 1) return `${Math.round(days * 24)}H`;
    return `${Math.round(days)}D`;
  }

  function paintGrade() {
    grade.hidden = false;
    grade.replaceChildren(...T.ratings.map(([key, label, k], i) => {
      const o = Array.isArray(outcomes) ? outcomes[i] : outcomes?.[i + 1] || outcomes?.[key];
      return h("button", { type: "button", class: `ds-rate r-${key}`, onclick: () => rate(i + 1) },
        h("span", {}, label), h("small", { class: "ds-mono" }, fmtIvl(o) || " "), h("kbd", {}, k));
    }));
  }

  async function rate(rating) {
    const c = queue[0];
    if (!c || !flipped) return;
    const top = deck.querySelector(".ds-card.top");
    top?.classList.add(rating <= 1 ? "fly-left" : "fly-right");
    grade.hidden = true;
    try {
      await api(`/api/cards/${c.id}/review`, { method: "POST", body: { rating, mode: "cards" } });
    } catch (e) {
      top?.classList.remove("fly-left", "fly-right");
      toast(e?.message || "Could not save this review");
      return;
    }
    await new Promise((r) => setTimeout(r, reducedMotion() ? 0 : 320));
    trail.push(["", "weak", "review", "strong", "ctx"][rating] || "strong");
    paintTrail();
    queue.shift();
    if (rating <= 1) queue.push(c); // relearn later in this session
    flipped = false;
    prStats.textContent = `${queue.length} DUE`;
    paintDeck();
    load(true); // satellites in the Atlas re-light with the new recall
  }

  // ======================================================================
  // KEYBOARD
  // ======================================================================
  function onKey(e) {
    if (viewPage?.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    if (typing(e.target)) return;
    if (document.querySelector(".modal-backdrop, dialog[open]")) return;
    const k = e.key;
    let handled = true;
    if (surface === "practice" && (k === " " || k === "Spacebar") && queue.length) flip();
    else if (surface === "practice" && flipped && /^[ahge]$/i.test(k)) rate({ a: 1, h: 2, g: 3, e: 4 }[k.toLowerCase()]);
    else if (/^[1-4]$/.test(k)) go(SURFACES[Number(k) - 1] === surface && surface !== "canvas" ? "canvas" : SURFACES[Number(k) - 1]);
    else if (k === "Escape" && surface !== "canvas") go("canvas");
    else if ((k === "-" || k === "_") && surface === "canvas") go("atlas");
    else if (surface === "atlas" && (k === "ArrowRight" || k === "ArrowDown")) moveSelection(1);
    else if (surface === "atlas" && (k === "ArrowLeft" || k === "ArrowUp")) moveSelection(-1);
    else if (surface === "atlas" && (k === "Enter" || k === "=" || k === "+") && (selectedId || focusId)) dive(selectedId || focusId);
    else if (surface === "reader" && k === "ArrowRight" && reader.current()?.kind === "slide") reader.next();
    else if (surface === "reader" && k === "ArrowLeft" && reader.current()?.kind === "slide") reader.prev();
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }
  window.addEventListener("keydown", onKey, { capture: true, ...sig });

  // ======================================================================
  // MISC
  // ======================================================================
  let toastTimer = null;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("on"), 1800);
  }

  // A one-time hint that the paper can be zoomed out of.
  if (!localStorage.getItem("lt-ds-zoomhint")) {
    setTimeout(() => { zoomHint.classList.add("on"); setTimeout(() => zoomHint.classList.remove("on"), 3600); }, 1400);
    localStorage.setItem("lt-ds-zoomhint", "1");
  }

  const ro = new ResizeObserver(() => {
    renderAtlas();
    if (surface === "atlas") placeTile(focusId);
    if (surface === "practice") practiceDepth();
  });
  ro.observe(el);

  // ---------- bus ----------
  offs.push(bus.on("context", (c) => {
    if (!c) return;
    if (c.courseId && courseId && c.courseId !== courseId) return;
    if (c.source === "atlas" || c.source === "stage" || (c.source === "reader" && surface === "reader")) { lastCtx = c; return; }
    if (!data) { lastCtx = c; load(); return; }
    applyContext(c);
  }));
  offs.push(bus.on("open-doc", (d) => {
    if (!d?.documentId) return;
    pendingDoc = { documentId: d.documentId, page: d.page || 1, title: d.title };
    if (surface === "reader") openPendingDoc(); else go("reader");
  }));
  offs.push(bus.on("surface", (d) => {
    if (!d || d.source === "stage") return;
    if (SURFACES.includes(d.name) && d.name !== surface) setSurface(d.name, { emit: false });
  }));
  let turnTimer = null;
  offs.push(bus.on("tutor:turn", () => { clearTimeout(turnTimer); turnTimer = setTimeout(() => load(true), 1500); }));

  // ---------- boot ----------
  setPaperVars();
  if (viewPage) viewPage.dataset.dsSurface = "canvas";
  if (bus.last("context")) lastCtx = bus.last("context");
  paintDial();
  paintReaderHead();
  load();
  markAnchor();

  return {
    update(next = {}) {
      Object.assign(ctx, next);
      if (next.courseTitle) courseTitle = next.courseTitle;
      if (next.courseId && next.courseId !== courseId) {
        courseId = next.courseId;
        data = null; focusId = null; selectedId = null; practiceBuilt = false;
        prExams.replaceChildren(); prCards.replaceChildren();
        load(true);
      }
    },
    destroy() {
      ac.abort();
      offs.forEach((off) => off());
      ro.disconnect();
      clearTimeout(zoomTimer); clearTimeout(toastTimer); clearTimeout(turnTimer); clearTimeout(chipTimer);
      loadToken++; deckToken++;
      if (viewPage) {
        delete viewPage.dataset.dsSurface;
        viewPage.classList.remove("ds-live");
        ["--ds-tx", "--ds-ty", "--ds-s", "--ds-split", "--desk-split"].forEach((v) => viewPage.style.removeProperty(v));
      }
      el.replaceChildren();
      el.classList.remove("desk-stage", "ds-dragging");
      delete el.dataset.surface;
    },
    // Exposed for QA / devtools.
    get surface() { return surface; },
    go,
  };
}

export default mountStage;
