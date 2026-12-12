// Spatial Desk frame: one living 3-pane study desk per course.
//   left  = course spine (deskRail.js)   centre = lit paper + stage surfaces (deskStage.js)   right = Prof Hoo (deskCoach.js)
// This module owns geometry (wing widths, gutters, collapse), the context beam that links the panes,
// the focus-session chrome and the slide drop target. Panes are loaded defensively so a missing or
// broken pane never takes the whiteboard down.
import { bus } from "./deskBus.js";
import { S } from "./strings.js";

const LAYOUT_KEY = "lt-desk-layout";
const NARROW_AT = 1000;
const LIMITS = { l: [208, 380], r: [272, 440] };
const DEFAULTS = { lw: 264, rw: 320, lc: false, rc: false };
const SLIM = { l: 56, r: 64 };
const PIN_MIME = "application/x-lt-pin";
const PANES = {
  rail: { id: "desk-left", path: "./deskRail.js", fn: "mountRail" },
  stage: { id: "desk-stage", path: "./deskStage.js", fn: "mountStage" },
  coach: { id: "desk-right", path: "./deskCoach.js", fn: "mountCoach" }
};
// context.source -> the pane the beam starts from
const SOURCE_PANE = { rail: "desk-left", coach: "desk-right", atlas: "desk-stage", reader: "desk-stage", practice: "desk-stage", stage: "desk-stage", canvas: "desk-paper", desk: null };

const $ = (id) => document.getElementById(id);
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const clamp = (v, [a, b]) => Math.max(a, Math.min(b, v));

function readLayout() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "null");
    if (raw && typeof raw === "object") {
      return {
        lw: clamp(Number(raw.lw) || DEFAULTS.lw, LIMITS.l),
        rw: clamp(Number(raw.rw) || DEFAULTS.rw, LIMITS.r),
        lc: Boolean(raw.lc),
        rc: Boolean(raw.rc)
      };
    }
  } catch { /* storage blocked */ }
  return { ...DEFAULTS };
}

function saveLayout(l) {
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(l)); } catch { /* storage blocked */ }
}

async function loadPane(key) {
  const p = PANES[key];
  try {
    const mod = await import(p.path);
    const fn = mod[p.fn] || mod.default;
    return typeof fn === "function" ? fn : null;
  } catch (err) {
    console.warn(`[desk] ${p.path} unavailable`, err);
    return null;
  }
}

// ---------------------------------------------------------------------------

export function createDesk({ go, api, onOpenDocFallback = null } = {}) {
  const viewEl = $("view-page");
  const leftEl = $("desk-left");
  const rightEl = $("desk-right");
  const stageEl = $("desk-stage");
  const paperEl = $("desk-paper");
  const beamEl = $("desk-beam");
  const frameEl = $("desk-frame");
  const canvasesEl = $("desk-canvases");
  const root = document.documentElement;
  const isCanvasOnly = () => document.body.classList.contains("canvas-only");

  let layout = readLayout();
  const sessionOpen = { l: false, r: false };   // narrow screens: wings the student opened by hand
  let mounted = null;                            // { courseId, pageId, panes: {rail, stage, coach} }
  let mountToken = 0;
  let active = false;
  let offs = [];
  let pendingEnter = null;                       // { fromRect, at } from lobby sheet click (FLIP into desk)
  const courseDataCache = new Map();             // courseId -> Promise<{ weeks, docs }>
  let canvasesState = { courseId: null, notebooks: [], items: [], token: 0 };

  bus.on("desk:enter", (d) => {
    if (d?.fromRect) pendingEnter = { ...d, at: Date.now() };
  });

  const narrow = () => window.innerWidth < NARROW_AT;
  const isCollapsed = (side) => {
    const s = side === "left" || side === "l" ? "l" : "r";
    return narrow() ? !sessionOpen[s] : layout[`${s}c`];
  };

  // ---------- geometry ----------
  function applyLayout({ announce = true } = {}) {
    if (isCanvasOnly()) {
      root.style.setProperty("--desk-l", "0px");
      root.style.setProperty("--desk-r", "0px");
      return;
    }
    const lc = isCollapsed("l");
    const rc = isCollapsed("r");
    const lw = lc ? SLIM.l : layout.lw;
    const rw = rc ? SLIM.r : layout.rw;
    root.style.setProperty("--desk-l", `${lw}px`);
    root.style.setProperty("--desk-r", `${rw}px`);
    leftEl.toggleAttribute("data-collapsed", lc);
    rightEl.toggleAttribute("data-collapsed", rc);
    document.body.classList.toggle("desk-l-collapsed", lc);
    document.body.classList.toggle("desk-r-collapsed", rc);
    gutters.l?.setAttribute("aria-valuenow", String(lw));
    gutters.r?.setAttribute("aria-valuenow", String(rw));
    gutters.l?.setAttribute("aria-expanded", String(!lc));
    gutters.r?.setAttribute("aria-expanded", String(!rc));
    if (announce && active) bus.emit("desk", { state: "layout", left: lc ? "collapsed" : "open", right: rc ? "collapsed" : "open", lw, rw });
  }

  function toggle(side) {
    const s = side === "left" || side === "l" ? "l" : "r";
    if (narrow()) sessionOpen[s] = !sessionOpen[s];
    else {
      layout[`${s}c`] = !layout[`${s}c`];
      saveLayout(layout);
    }
    document.body.classList.add("desk-animating");
    clearTimeout(toggle.t);
    toggle.t = setTimeout(() => document.body.classList.remove("desk-animating"), 480);
    applyLayout();
  }

  // ---------- gutters (drag to resize, click / double-click to collapse) ----------
  const gutters = {};
  function makeGutter(s) {
    const g = document.createElement("div");
    g.className = `desk-gutter desk-gutter-${s}`;
    g.setAttribute("role", "separator");
    g.setAttribute("aria-orientation", "vertical");
    g.setAttribute("tabindex", "0");
    g.setAttribute("aria-label", s === "l" ? S.lt.desk.resizeSpine : S.lt.desk.resizeCoach);
    g.setAttribute("aria-valuemin", String(SLIM[s]));
    g.setAttribute("aria-valuemax", String(LIMITS[s][1]));
    g.title = s === "l" ? S.lt.desk.gutterTipL : S.lt.desk.gutterTipR;
    const grip = document.createElement("span");
    grip.className = "desk-grip";
    grip.setAttribute("aria-hidden", "true");
    g.append(grip);

    let drag = null;
    g.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, start: isCollapsed(s) ? SLIM[s] : layout[`${s}w`], moved: false };
      document.body.classList.add("desk-resizing");
    });
    g.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (!drag.moved) return;
      const raw = drag.start + (s === "l" ? dx : -dx);
      if (raw < LIMITS[s][0] - 60) {
        // Dragged well past the minimum: snap to the slim strip.
        if (!isCollapsed(s)) toggle(s);
        return;
      }
      if (isCollapsed(s)) toggle(s);
      layout[`${s}w`] = clamp(raw, LIMITS[s]);
      applyLayout({ announce: false });
    });
    const end = () => {
      if (!drag) return;
      const wasClick = !drag.moved;
      drag = null;
      document.body.classList.remove("desk-resizing");
      if (wasClick) toggle(s);
      else {
        saveLayout(layout);
        applyLayout();
      }
    };
    g.addEventListener("pointerup", end);
    g.addEventListener("pointercancel", end);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(s);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        if (isCollapsed(s)) toggle(s);
        const grow = (e.key === "ArrowRight") === (s === "l");
        layout[`${s}w`] = clamp(layout[`${s}w`] + (grow ? 16 : -16), LIMITS[s]);
        saveLayout(layout);
        applyLayout();
      }
    });
    viewEl.append(g);
    gutters[s] = g;
  }
  makeGutter("l");
  makeGutter("r");

  // ---------- keyboard: [ ] \ ----------
  function onKey(e) {
    if (!active || isCanvasOnly() || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t?.isContentEditable) return;
    if (e.key === "[") { e.preventDefault(); toggle("l"); }
    else if (e.key === "]") { e.preventDefault(); toggle("r"); }
    else if (e.key === "\\") {
      e.preventDefault();
      const zen = !(isCollapsed("l") && isCollapsed("r"));
      for (const s of ["l", "r"]) if (isCollapsed(s) !== zen) toggle(s);
    }
  }
  window.addEventListener("keydown", onKey);
  let lastNarrow = narrow();
  window.addEventListener("resize", () => {
    if (narrow() !== lastNarrow) {
      lastNarrow = narrow();
      sessionOpen.l = sessionOpen.r = false;
      applyLayout();
    }
  });

  // ---------- slide drop target (rail thumbnails dragged onto the paper) ----------
  const hasPin = (e) => [...(e.dataTransfer?.types || [])].includes(PIN_MIME);
  let dropDepth = 0;
  paperEl.addEventListener("dragenter", (e) => {
    if (!hasPin(e)) return;
    e.preventDefault();
    dropDepth++;
    document.body.classList.add("desk-drop");
  });
  paperEl.addEventListener("dragover", (e) => {
    if (!hasPin(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  paperEl.addEventListener("dragleave", (e) => {
    if (!hasPin(e)) return;
    dropDepth = Math.max(0, dropDepth - 1);
    if (!dropDepth) document.body.classList.remove("desk-drop");
  });
  paperEl.addEventListener("drop", (e) => {
    if (!hasPin(e)) return;
    e.preventDefault();
    dropDepth = 0;
    document.body.classList.remove("desk-drop");
    try {
      const d = JSON.parse(e.dataTransfer.getData(PIN_MIME) || "{}");
      if (d?.imageUrl) bus.emit("pin", { ...d, clientX: e.clientX, clientY: e.clientY });
    } catch { /* malformed drag payload */ }
  });
  window.addEventListener("dragend", () => {
    dropDepth = 0;
    document.body.classList.remove("desk-drop");
  });
  const dropHint = document.createElement("div");
  dropHint.className = "drop-hint";
  dropHint.setAttribute("aria-hidden", "true");
  dropHint.textContent = S.lt.desk.dropHere;
  paperEl.append(dropHint);

  // ---------- living paper context: Newsreader watermark + Caveat ink starter notes + crumb topic ----------
  const sizerEl = $("sizer");
  const crumbTitleEl = $("crumb-title");
  const paperCtxEl = document.createElement("div");
  paperCtxEl.id = "desk-paper-ctx";
  paperCtxEl.className = "desk-paper-ctx";
  paperCtxEl.dataset.empty = "1";
  const paperCtxStage = document.createElement("div");
  paperCtxStage.className = "desk-paper-ctx-stage";
  paperCtxEl.append(paperCtxStage);
  sizerEl?.append(paperCtxEl);

  let paperEmpty = true;
  let paperCtxKey = "";
  let paperCtxToken = 0;

  function setPaperEmpty(empty) {
    const next = Boolean(empty);
    if (next === paperEmpty) return;
    paperEmpty = next;
    paperCtxEl.dataset.empty = next ? "1" : "0";
  }

  function loadCourseData(courseId) {
    if (!courseId) return Promise.resolve({ weeks: [], docs: [] });
    if (courseDataCache.has(courseId)) return courseDataCache.get(courseId);
    const p = Promise.all([
      api(`/api/courses/${courseId}/moodle-weeks`).catch(() => ({ weeks: [] })),
      api(`/api/courses/${courseId}/slides`).catch(() => ({ documents: [] }))
    ]).then(([mw, sl]) => {
      const weeks = [...(mw?.weeks || [])].sort((a, b) => (Number(a.weekNum) || 0) - (Number(b.weekNum) || 0));
      const docs = Array.isArray(sl?.documents) ? sl.documents : [];
      return { weeks, docs };
    }).catch(() => ({ weeks: [], docs: [] }));
    courseDataCache.set(courseId, p);
    return p;
  }

  const cleanTopic = (raw) => String(raw || "")
    .replace(/^Module\s+\d+\s*[:–—-]\s*/i, "")
    .replace(/^Week\s+\d+\s*[:–—-]\s*/i, "")
    .trim() || String(raw || "").trim();

  const cleanItem = (raw) => String(raw || "")
    .replace(/^(?:Week|W)\s*\d+\s*[:–—-]\s*/i, "")
    .replace(/^Assignment\s+\d+\s*[:–—-]\s*/i, "")
    .replace(/\s*\(Step[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const clip = (str, n) => {
    if (str.length <= n) return str;
    const cut = str.slice(0, n - 1);
    const sp = cut.lastIndexOf(" ");
    const base = (sp > n * 0.55 ? cut.slice(0, sp) : cut)
      .replace(/[,;:–—-]+\s*$/, "")
      .replace(/\s+(?:the|a|an|of|to|in|on|for|and|&|with|from)$/i, "")
      .trim();
    return `${base}…`;
  };

  function resolvePaperContext(d, data, courseTitle) {
    const weeks = data?.weeks || [];
    const docs = data?.docs || [];
    let week = null;
    if (d?.weekNum != null) week = weeks.find((w) => Number(w.weekNum) === Number(d.weekNum)) || null;
    if (!week && d?.weekIndex != null && weeks[d.weekIndex]) week = weeks[d.weekIndex];
    if (!week && d?.documentId) {
      const docIdx = docs.findIndex((doc) => doc.id === d.documentId);
      const doc = docIdx >= 0 ? docs[docIdx] : null;
      if (doc) week = weeks.find((w) => w.title === doc.title) || weeks[docIdx] || null;
    }
    if (!week && d?.topicId) {
      const m = String(d.topicId).match(/(\d+)/);
      if (m && weeks[Number(m[1]) - 1]) week = weeks[Number(m[1]) - 1];
    }
    if (!week && d?.topicName) {
      const q = cleanTopic(d.topicName).toLowerCase();
      if (q) week = weeks.find((w) => String(w.title || "").toLowerCase().includes(q) || q.includes(cleanTopic(w.title).toLowerCase())) || null;
    }
    if (!week && (!d?.topicName || d?.source === "desk")) week = weeks[0] || null;

    const weekNum = week?.weekNum ?? (d?.weekNum != null ? Number(d.weekNum) : (d?.weekIndex != null ? Number(d.weekIndex) + 1 : null));
    const doc = (d?.documentId && docs.find((x) => x.id === d.documentId))
      || (week && (docs.find((x) => x.title === week.title) || docs[weeks.indexOf(week)]))
      || null;

    const rawTopic = d?.topicName && !week ? d.topicName : (week?.title || d?.topicName || courseTitle || S.lt.desk.studyNotes);
    const shortTopic = cleanTopic(rawTopic) || courseTitle || S.lt.desk.studyNotes;
    const heading = weekNum != null ? `W${weekNum} · ${shortTopic}` : shortTopic;

    const rawItems = week
      ? ((Array.isArray(week.items) && week.items.length) ? week.items.map((it) => it.title) : (Array.isArray(week.topics) ? week.topics : []))
      : [];
    const seen = new Set();
    const titles = [];
    for (const raw of rawItems) {
      const c = cleanItem(raw);
      const k = c.toLowerCase();
      if (c && !seen.has(k)) {
        seen.add(k);
        titles.push({ raw: String(raw), clean: c });
      }
    }
    // If a specific page is focused, rotate its item to the top so starters follow the student's slide.
    const pageIdx = d?.page ? Math.max(0, Number(d.page) - 1) : 0;
    const picked = titles.length > 3 && pageIdx > 0
      ? [...titles.slice(pageIdx), ...titles.slice(0, pageIdx)].slice(0, 3)
      : titles.slice(0, 3);

    const refBase = doc ? { documentId: doc.id, title: doc.title } : null;
    const frames = [
      (t) => ({ label: `Walk me through ${clip(t, 52)}`, prompt: `Walk me through "${t}" step by step, starting from the core intuition.` }),
      (t) => ({ label: `Test my grasp of ${clip(t, 50)}`, prompt: `Give me a quick Socratic question to test my understanding of "${t}".` }),
      (t) => ({ label: `Where do students trip up on ${clip(t, 44)}?`, prompt: `What is the most common pitfall in "${t}", and how should I check my own work?` })
    ];
    let starters = picked.map((it, i) => {
      const f = frames[i % frames.length](it.clean);
      const origPage = Math.max(1, rawItems.findIndex((x) => x === it.raw) + 1);
      return {
        label: f.label,
        prompt: f.prompt,
        ref: refBase ? { ...refBase, page: origPage } : null
      };
    });
    if (starters.length < 2) {
      const topicRef = shortTopic && shortTopic !== S.lt.desk.studyNotes ? `"${shortTopic}"` : "this course";
      const fallbacks = [
        { label: `Walk me through ${clip(shortTopic, 48)} step by step`, prompt: `Walk me through ${topicRef} step by step, starting from what matters most for the exam.` },
        { label: `Quiz me on ${clip(shortTopic, 52)}`, prompt: `Ask me one focused diagnostic question on ${topicRef} — don't give away the answer.` },
        { label: "Sketch a worked example I can try first", prompt: `Give me a short worked problem on ${topicRef} and let me attempt the first step.` }
      ];
      while (starters.length < 3) starters.push({ ...fallbacks[starters.length], ref: refBase ? { ...refBase, page: 1 } : null });
    }

    const metaParts = [];
    if (weekNum != null) metaParts.push(`WEEK ${String(weekNum).padStart(2, "0")}`);
    else metaParts.push("COURSE CONTEXT");
    const count = doc?.pageCount || rawItems.length;
    if (count > 0) metaParts.push(`${count} ${count === 1 ? "PAGE" : "PAGES"}`);
    if (d?.page && count > 0) metaParts.push(`P.${d.page}`);
    return {
      key: `${weekNum ?? ""}|${shortTopic}|${d?.documentId || ""}|${d?.page || ""}`,
      eyebrow: metaParts.join(" · "),
      heading,
      shortTopic,
      starters: starters.slice(0, 3)
    };
  }

  function buildPaperCtxNode(vm) {
    const wrap = document.createElement("div");
    wrap.className = "desk-paper-ctx-inner";

    const head = document.createElement("div");
    head.className = "desk-paper-head";
    head.setAttribute("data-ctx-anchor", "");
    const eye = document.createElement("span");
    eye.className = "desk-paper-eyebrow";
    eye.textContent = vm.eyebrow;
    const title = document.createElement("h2");
    title.className = "desk-paper-watermark";
    title.textContent = vm.heading;
    const rule = document.createElement("span");
    rule.className = "desk-paper-rule";
    rule.setAttribute("aria-hidden", "true");
    head.append(eye, title, rule);

    const list = document.createElement("div");
    list.className = "desk-paper-starters";
    vm.starters.forEach((st, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `desk-starter desk-starter-${idx}`;
      const num = document.createElement("span");
      num.className = "desk-starter-idx";
      num.setAttribute("aria-hidden", "true");
      num.textContent = String(idx + 1).padStart(2, "0");
      const ink = document.createElement("span");
      ink.className = "desk-starter-ink";
      ink.textContent = st.label;
      const arrow = document.createElement("span");
      arrow.className = "desk-starter-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      btn.append(num, ink, arrow);
      btn.addEventListener("click", () => {
        hit(btn, "picked", 450);
        bus.emit("ask", { prompt: st.prompt, ref: st.ref || undefined, send: false });
      });
      list.append(btn);
    });

    wrap.append(head, list);
    return wrap;
  }

  function renderPaperContext(d, { animate = true } = {}) {
    if (!active || !mounted?.courseId) return;
    const cid = mounted.courseId;
    const cTitle = mounted.courseTitle || "";
    const tok = ++paperCtxToken;
    loadCourseData(cid).then((data) => {
      if (!active || tok !== paperCtxToken || mounted?.courseId !== cid) return;
      const vm = resolvePaperContext(d, data, cTitle);
      if (crumbTitleEl) {
        crumbTitleEl.dataset.placeholder = vm.shortTopic && vm.shortTopic !== S.lt.desk.studyNotes
          ? S.lt.desk.studyNotesOf(vm.shortTopic)
          : S.lt.desk.studyNotes;
      }
      if (vm.key === paperCtxKey && paperCtxStage.children.length) return;
      paperCtxKey = vm.key;
      const nextEl = buildPaperCtxNode(vm);
      const prevEl = paperCtxStage.querySelector(".desk-paper-ctx-inner:not(.out)");
      if (!prevEl || !animate || reducedMotion()) {
        paperCtxStage.replaceChildren(nextEl);
        return;
      }
      prevEl.classList.add("out");
      nextEl.classList.add("in");
      paperCtxStage.append(nextEl);
      requestAnimationFrame(() => nextEl.classList.remove("in"));
      setTimeout(() => prevEl.remove(), 420);
    });
  }

  // ---------- context beam ----------
  let beamToken = 0;
  function anchorPoint(paneId) {
    const pane = $(paneId);
    if (!pane) return null;
    const pr = pane.getBoundingClientRect();
    if (pr.width < 2 || pr.height < 2) return null;
    let a = null;
    for (const el of pane.querySelectorAll("[data-ctx-anchor]")) {
      const r = el.getBoundingClientRect();
      if (r.width > 1 && r.height > 1 && r.bottom > pr.top && r.top < pr.bottom && !el.closest("[hidden]")) { a = { el, r }; break; }
    }
    if (paneId === "desk-stage" && !a) return anchorPoint("desk-paper");
    if (paneId === "desk-paper" && !a) {
      const comp = document.querySelector(".composer");
      const cr = comp?.getBoundingClientRect();
      if (cr && cr.width > 1) return { x: cr.left + cr.width / 2, y: cr.top, el: null, pane };
      return { x: pr.left + pr.width / 2, y: pr.top + pr.height * 0.42, el: null, pane };
    }
    if (!a) return { x: pr.left + pr.width / 2, y: pr.top + Math.min(pr.height * 0.3, 220), el: null, pane };
    const r = a.r;
    // Leave the anchor from the edge that faces the paper.
    const x = paneId === "desk-left" ? Math.min(r.right, pr.right - 4) : paneId === "desk-right" ? Math.max(r.left, pr.left + 4) : r.left + r.width / 2;
    return { x, y: r.top + r.height / 2, el: a.el, pane };
  }

  const SVGNS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs) => {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };

  function hit(el, cls, ms) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;   // restart the animation
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), ms);
  }

  function drawBeam(sourceId) {
    const token = ++beamToken;
    const from = sourceId ? anchorPoint(sourceId) : null;
    const targets = ["desk-left", "desk-stage", "desk-right"].filter((id) => id !== sourceId && !(sourceId === "desk-paper" && id === "desk-stage"));
    const tos = targets.map((id) => ({ id, p: anchorPoint(id) })).filter((t) => t.p);
    if (from?.el) hit(from.el, "desk-anchor-src", 700);
    for (const t of tos) {
      hit(t.p.pane, "desk-ripple", 700);
      if (t.p.el) setTimeout(() => token === beamToken && hit(t.p.el, "desk-anchor-hit", 900), reducedMotion() ? 0 : 420);
    }
    if (!from || reducedMotion() || !beamEl) return;

    beamEl.replaceChildren();
    const defs = mk("defs", {});
    const grad = mk("linearGradient", { id: "desk-beam-grad", gradientUnits: "userSpaceOnUse" });
    const blur = mk("filter", { id: "desk-beam-blur", x: "-20%", y: "-20%", width: "140%", height: "140%" });
    blur.append(mk("feGaussianBlur", { stdDeviation: "5" }));
    defs.append(grad, blur);
    beamEl.append(defs);

    const runs = tos.map((t, i) => {
      const a = from;
      const b = t.p;
      const dx = b.x - a.x;
      const lift = Math.min(120, Math.abs(dx) * 0.22 + 30);
      const d = `M${a.x},${a.y} C${a.x + dx * 0.35},${a.y - lift} ${b.x - dx * 0.35},${b.y - lift} ${b.x},${b.y}`;
      const g = mk("g", { class: "desk-beam-run" });
      const glow = mk("path", { d, class: "desk-beam-glow", filter: "url(#desk-beam-blur)" });
      const core = mk("path", { d, class: "desk-beam-core" });
      const spark = mk("circle", { r: "3.2", class: "desk-beam-spark", cx: a.x, cy: a.y });
      const halo = mk("circle", { r: "11", class: "desk-beam-halo", cx: a.x, cy: a.y });
      const flare = mk("circle", { r: "4", class: "desk-beam-flare", cx: b.x, cy: b.y, opacity: "0" });
      g.append(glow, core, halo, spark, flare);
      beamEl.append(g);
      const len = core.getTotalLength();
      for (const p of [glow, core]) {
        p.style.strokeDasharray = `${len}`;
        p.style.strokeDashoffset = `${len}`;
      }
      return { core, glow, spark, halo, flare, len, delay: i * 70 };
    });
    beamEl.classList.add("live");
    const DUR = 650;
    const t0 = performance.now();
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    const step = (now) => {
      if (token !== beamToken) return;
      let done = true;
      for (const r of runs) {
        const t = Math.max(0, Math.min(1, (now - t0 - r.delay) / DUR));
        if (t < 1) done = false;
        const k = ease(t);
        const off = r.len * (1 - k);
        r.core.style.strokeDashoffset = `${off}`;
        r.glow.style.strokeDashoffset = `${off}`;
        const pt = r.core.getPointAtLength(r.len * k);
        for (const c of [r.spark, r.halo]) {
          c.setAttribute("cx", pt.x);
          c.setAttribute("cy", pt.y);
        }
        if (t >= 1 && !r.landed) {
          r.landed = true;
          r.flare.classList.add("go");
        }
      }
      if (!done) requestAnimationFrame(step);
      else {
        beamEl.classList.add("fading");
        setTimeout(() => {
          if (token !== beamToken) return;
          beamEl.classList.remove("live", "fading");
          beamEl.replaceChildren();
        }, 520);
      }
    };
    beamEl.classList.remove("fading");
    requestAnimationFrame(step);
  }

  function onContext(d) {
    if (!active || !d) return;
    renderPaperContext(d, { animate: true });
    const src = SOURCE_PANE[d.source] ?? null;
    if (!src) return;
    document.body.dataset.deskTopic = d.topicName ? "1" : "";
    // Let the receiving panes move their data-ctx-anchor first.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => drawBeam(src), 90)));
  }

  // ---------- focus session chrome ----------
  let focusTimer = 0;
  const focusLine = document.createElement("div");
  focusLine.className = "desk-focus-line";
  focusLine.setAttribute("aria-hidden", "true");
  const focusFill = document.createElement("span");
  focusFill.className = "desk-focus-fill";
  const focusLabel = document.createElement("span");
  focusLabel.className = "desk-focus-label";
  focusLine.append(focusFill, focusLabel);
  viewEl.append(focusLine);

  function stopFocusChrome() {
    clearInterval(focusTimer);
    focusTimer = 0;
    document.body.classList.remove("desk-focus");
    focusLabel.textContent = "";
  }
  function onFocus(d) {
    if (!d) return;
    if (d.state !== "start") return stopFocusChrome();
    const minutes = Math.max(1, Number(d.minutes) || 25);
    const endsAt = Number(d.endsAt) || Date.now() + minutes * 60000;
    const total = endsAt - Date.now();
    document.body.classList.add("desk-focus");
    const tick = () => {
      const left = Math.max(0, endsAt - Date.now());
      focusFill.style.transform = `scaleX(${total > 0 ? left / total : 0})`;
      const m = Math.floor(left / 60000);
      const s = Math.floor((left % 60000) / 1000);
      focusLabel.textContent = `${S.lt.desk.focus}${d.task ? ` · ${String(d.task).slice(0, 48)}` : ""} · ${m}:${String(s).padStart(2, "0")}`;
      if (left <= 0) stopFocusChrome();
    };
    clearInterval(focusTimer);
    tick();
    focusTimer = setInterval(tick, 1000);
  }

  // ---------- surface mirror ----------
  function onSurface(d) {
    const name = d?.name || "canvas";
    document.body.dataset.deskSurface = name;
  }

  // ---------- open-doc fallback when no stage pane is mounted ----------
  function onOpenDoc(d) {
    if (!active || !d?.documentId) return;
    renderPaperContext({ ...(bus.last("context") || {}), documentId: d.documentId, page: d.page || 1, source: "reader" }, { animate: true });
    if (!mounted?.panes?.stage) onOpenDocFallback?.(d);
  }

  // ---------- multi-canvas switcher per subject (#desk-canvases) ----------
  function flattenCourseTree(tree) {
    const notebooks = Array.isArray(tree?.notebooks) ? tree.notebooks : [];
    const items = [];
    for (const nb of notebooks) {
      const pages = Array.isArray(nb.pages) ? nb.pages : [];
      for (const p of pages) {
        items.push({
          id: p.id,
          title: String(p.title || "").trim(),
          kind: p.kind || "free",
          notebookId: nb.id,
          notebookTitle: String(nb.title || "").trim(),
          notebookPageCount: pages.length
        });
      }
    }
    return { notebooks, items };
  }

  function canvasLabel(item, index) {
    if (item.title) return item.title;
    return `${S.lt.desk.canvasDefault} ${index + 1}`;
  }

  function renderCanvases() {
    if (!canvasesEl) return;
    if (!active || isCanvasOnly() || !mounted?.courseId) {
      canvasesEl.hidden = true;
      return;
    }
    const activePageId = mounted.pageId;
    const { items, notebooks } = canvasesState;
    const total = items.length;
    canvasesEl.hidden = false;

    const track = document.createElement("div");
    track.className = "desk-canvases-track";

    items.forEach((item, idx) => {
      const isActive = item.id === activePageId;
      const labelText = canvasLabel(item, idx);
      const tab = document.createElement("div");
      tab.className = `desk-canvas-tab${isActive ? " is-active" : ""}${item.kind === "exam" ? " is-exam" : ""}`;
      tab.dataset.pageId = item.id;

      const startRename = () => {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "desk-canvas-rename-input";
        input.maxLength = 120;
        input.value = item.title || "";
        input.placeholder = canvasLabel({ ...item, title: "" }, idx);
        input.setAttribute("aria-label", S.lt.desk.renameCanvas);
        let done = false;
        const finish = async (commit) => {
          if (done) return;
          done = true;
          const nextTitle = input.value.trim().slice(0, 120);
          if (commit && nextTitle !== item.title) {
            try {
              await api(`/api/pages/${encodeURIComponent(item.id)}`, { method: "PATCH", body: { title: nextTitle } });
              item.title = nextTitle;
              if (item.id === mounted?.pageId && crumbTitleEl) crumbTitleEl.textContent = nextTitle;
            } catch {
              // Keep existing title on error.
            }
          }
          renderCanvases();
        };
        input.addEventListener("keydown", (e) => {
          e.stopPropagation();
          if (e.key === "Enter") { e.preventDefault(); finish(true); }
          else if (e.key === "Escape") { e.preventDefault(); finish(false); }
        });
        input.addEventListener("blur", () => finish(true));
        tab.classList.add("is-editing");
        tab.replaceChildren(input);
        input.focus();
        input.select();
      };

      const startDeleteConfirm = () => {
        if (total <= 1) return;
        const confirmEl = document.createElement("span");
        confirmEl.className = "desk-canvas-confirm";
        const ask = document.createElement("span");
        ask.className = "desk-canvas-confirm-text";
        ask.textContent = S.lt.desk.confirmDeleteCanvas;
        const yes = document.createElement("button");
        yes.type = "button";
        yes.className = "desk-canvas-confirm-btn danger";
        yes.textContent = S.delete;
        yes.addEventListener("click", async (e) => {
          e.stopPropagation();
          yes.disabled = true;
          try {
            if (item.notebookPageCount > 1) {
              await api(`/api/pages/${encodeURIComponent(item.id)}`, { method: "DELETE" });
            } else if (notebooks.length > 1) {
              await api(`/api/notebooks/${encodeURIComponent(item.notebookId)}`, { method: "DELETE" });
            } else {
              renderCanvases();
              return;
            }
            const remaining = canvasesState.items.filter((x) => x.id !== item.id);
            const fallback = remaining[Math.max(0, Math.min(idx, remaining.length - 1))] || remaining[0] || null;
            bus.emit("desk:canvases-changed", { courseId: mounted?.courseId, firstPageId: remaining[0]?.id || null });
            if (item.id === mounted?.pageId && fallback) {
              go?.(`#/p/${fallback.id}`);
            } else if (mounted?.courseId) {
              loadCanvases(mounted.courseId, mounted.pageId);
            }
          } catch {
            renderCanvases();
          }
        });
        const no = document.createElement("button");
        no.type = "button";
        no.className = "desk-canvas-confirm-btn";
        no.textContent = S.cancel;
        no.addEventListener("click", (e) => { e.stopPropagation(); renderCanvases(); });
        confirmEl.append(ask, yes, no);
        tab.classList.add("is-confirming");
        tab.replaceChildren(confirmEl);
      };

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "desk-canvas-btn";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(isActive));
      btn.title = item.notebookTitle ? `${item.notebookTitle} · ${labelText}` : labelText;
      const lbl = document.createElement("span");
      lbl.className = "desk-canvas-label";
      lbl.textContent = labelText;
      btn.append(lbl);
      btn.addEventListener("click", () => {
        if (item.id !== mounted?.pageId) go?.(`#/p/${item.id}`);
      });
      btn.addEventListener("dblclick", (e) => {
        e.preventDefault();
        e.stopPropagation();
        startRename();
      });

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "desk-canvas-edit";
      editBtn.setAttribute("aria-label", S.lt.desk.renameCanvas);
      editBtn.title = S.lt.desk.renameCanvas;
      editBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        startRename();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "desk-canvas-del";
      delBtn.textContent = "×";
      delBtn.disabled = total <= 1;
      delBtn.setAttribute("aria-label", S.lt.desk.deleteCanvas);
      delBtn.title = total <= 1 ? S.lt.desk.lastCanvasTip : S.lt.desk.deleteCanvas;
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        startDeleteConfirm();
      });

      tab.append(btn, editBtn, delBtn);
      track.append(tab);
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "desk-canvas-add";
    const addPlus = document.createElement("span");
    addPlus.className = "desk-canvas-add-plus";
    addPlus.setAttribute("aria-hidden", "true");
    addPlus.textContent = "+";
    const addLabel = document.createElement("span");
    addLabel.textContent = S.lt.desk.newCanvas;
    addBtn.append(addPlus, addLabel);
    addBtn.addEventListener("click", async () => {
      if (!mounted?.courseId) return;
      addBtn.disabled = true;
      try {
        const activeItem = canvasesState.items.find((x) => x.id === mounted.pageId);
        let nbId = activeItem?.notebookId || canvasesState.notebooks[0]?.id || null;
        let newPageId = null;
        if (nbId) {
          const body = activeItem?.notebookId === nbId ? { after: activeItem.id } : {};
          const res = await api(`/api/notebooks/${encodeURIComponent(nbId)}/pages`, { method: "POST", body });
          newPageId = res?.page?.id || null;
        } else {
          const created = await api(`/api/courses/${encodeURIComponent(mounted.courseId)}/notebooks`, {
            method: "POST",
            body: { title: S.lt.desk.canvasDefault }
          });
          newPageId = created?.page?.id || null;
        }
        if (newPageId) {
          bus.emit("desk:canvases-changed", { courseId: mounted.courseId });
          go?.(`#/p/${newPageId}`);
        }
      } catch {
        // Re-enable if creation failed.
      } finally {
        addBtn.disabled = false;
      }
    });

    canvasesEl.replaceChildren(track, addBtn);
    track.querySelector(".desk-canvas-tab.is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function loadCanvases(courseId, pageId) {
    if (!canvasesEl || !courseId || isCanvasOnly()) return;
    const tok = ++canvasesState.token;
    try {
      const tree = await api(`/api/courses/${encodeURIComponent(courseId)}`);
      if (tok !== canvasesState.token || !active || mounted?.courseId !== courseId) return;
      const { notebooks, items } = flattenCourseTree(tree);
      canvasesState = { courseId, notebooks, items, token: tok };
      renderCanvases();
    } catch {
      if (tok === canvasesState.token && canvasesEl) canvasesEl.hidden = true;
    }
  }

  // Keep active canvas tab title synced when the user edits #crumb-title in the topbar.
  crumbTitleEl?.addEventListener("blur", () => {
    if (!active || !mounted?.pageId || !canvasesState.items.length) return;
    const cur = canvasesState.items.find((x) => x.id === mounted.pageId);
    const nextTitle = crumbTitleEl.textContent.trim().slice(0, 120);
    if (cur && cur.title !== nextTitle) {
      cur.title = nextTitle;
      renderCanvases();
    }
  });

  function applyPendingSurface(courseId) {
    const wanted = bus.last("desk:want-surface");
    if (!wanted || wanted.courseId !== courseId || !wanted.name) return;
    bus.reset(["desk:want-surface"]);
    if (wanted.name !== (bus.last("surface")?.name || "canvas")) {
      bus.emit("surface", { name: wanted.name, source: "shell" });
    }
  }

  // ---------- mount / unmount ----------
  function ctxFor(m) {
    return {
      courseId: m.courseId,
      courseTitle: m.courseTitle,
      pageId: m.pageId,
      bus,
      go,
      api,
      desk: { toggle, isCollapsed }
    };
  }

  async function mount({ courseId, courseTitle = "", pageId, canvasOnly = false }) {
    if (canvasOnly || isCanvasOnly()) {
      unmount();
      root.style.setProperty("--desk-l", "0px");
      root.style.setProperty("--desk-r", "0px");
      if (canvasesEl) canvasesEl.hidden = true;
      return;
    }
    if (!courseId) return;
    const token = ++mountToken;
    if (!active) {
      active = true;
      prime();
      document.body.classList.add("desk-on");
      document.body.dataset.deskSurface = bus.last("surface")?.name || "canvas";
      offs = [bus.on("context", onContext), bus.on("focus", onFocus), bus.on("surface", onSurface), bus.on("open-doc", onOpenDoc)];
      applyLayout({ announce: false });
      frameEl?.classList.add("lit");
    }
    if (mounted && mounted.courseId === courseId) {
      mounted.pageId = pageId;
      mounted.courseTitle = courseTitle || mounted.courseTitle;
      const ctx = ctxFor(mounted);
      for (const p of Object.values(mounted.panes)) {
        try { p?.update?.(ctx); } catch (err) { console.error("[desk] pane update failed", err); }
      }
      loadCanvases(courseId, pageId);
      applyPendingSurface(courseId);
      return;
    }
    destroyPanes();
    bus.reset();
    bus.emit("surface", { name: "canvas", source: "desk" });
    const m = { courseId, courseTitle, pageId, panes: {} };
    mounted = m;
    loadCanvases(courseId, pageId);
    const ctx = ctxFor(m);
    const fns = await Promise.all(Object.keys(PANES).map(async (k) => [k, await loadPane(k)]));
    if (token !== mountToken || mounted !== m) return;
    for (const [k, fn] of fns) {
      if (!fn) continue;
      const el = $(PANES[k].id);
      try {
        m.panes[k] = (await fn(el, ctx)) || null;
      } catch (err) {
        console.error(`[desk] ${k} failed to mount`, err);
      }
      if (token !== mountToken || mounted !== m) {
        try { m.panes[k]?.destroy?.(); } catch { /* ignore */ }
        return;
      }
    }
    const lc = isCollapsed("l");
    const rc = isCollapsed("r");
    document.body.classList.toggle("desk-has-coach", Boolean(m.panes.coach));
    document.body.classList.toggle("desk-has-stage", Boolean(m.panes.stage));
    document.body.classList.toggle("desk-has-rail", Boolean(m.panes.rail));
    bus.emit("desk", { state: "mounted", courseId, pageId, left: lc ? "collapsed" : "open", right: rc ? "collapsed" : "open", lw: lc ? SLIM.l : layout.lw, rw: rc ? SLIM.r : layout.rw });
    const initialCtx = bus.last("context") || { courseId, source: "desk" };
    renderPaperContext(initialCtx, { animate: false });
    if (!bus.last("context")) bus.emit("context", initialCtx);
    applyPendingSurface(courseId);
  }

  function destroyPanes() {
    if (!mounted) return;
    for (const [k, p] of Object.entries(mounted.panes)) {
      try { p?.destroy?.(); } catch (err) { console.error(`[desk] ${k} destroy failed`, err); }
      const el = $(PANES[k].id);
      if (el) {
        el.replaceChildren();
        el.className = k === "stage" ? "desk-stage-mount" : `desk-pane ${k === "rail" ? "desk-left" : "desk-right"}`;
      }
    }
    mounted = null;
  }

  function unmount() {
    mountToken++;
    canvasesState.token++;
    if (canvasesEl) {
      canvasesEl.hidden = true;
      canvasesEl.replaceChildren();
    }
    if (!active) return;
    active = false;
    destroyPanes();
    stopFocusChrome();
    for (const off of offs) off();
    offs = [];
    beamToken++;
    beamEl?.replaceChildren();
    paperCtxToken++;
    paperCtxKey = "";
    paperCtxStage.replaceChildren();
    if (crumbTitleEl) crumbTitleEl.dataset.placeholder = S.ui.untitledPage;
    document.body.classList.remove("desk-on", "desk-drop", "desk-l-collapsed", "desk-r-collapsed", "desk-has-coach", "desk-has-stage", "desk-has-rail");
    delete document.body.dataset.deskSurface;
    viewEl.removeAttribute("data-ds-surface");
    viewEl.style.removeProperty("--desk-split");
    paperEl.style.removeProperty("transform");
    bus.emit("desk", { state: "unmounted" });
  }

  // FLIP-zoom from the clicked Lobby sheet into the Desk's paper rect while the wings slide in.
  function playEnterFlip() {
    const enter = pendingEnter;
    pendingEnter = null;
    if (!enter || Date.now() - enter.at > 2600 || reducedMotion()) return;
    const r = enter.fromRect;
    if (!r || r.w < 24 || r.h < 24) return;
    const scroller = $("scroller");
    if (!scroller) return;
    requestAnimationFrame(() => {
      const to = scroller.getBoundingClientRect();
      if (to.width < 24 || to.height < 24) return;
      const sx = Math.max(0.18, r.w / to.width);
      const sy = Math.max(0.18, r.h / to.height);
      const tx = r.x - to.left * sx;
      const ty = r.y - to.top * sy;
      const ease = "cubic-bezier(0.16, 1, 0.3, 1)";
      paperEl.style.transformOrigin = "0 0";
      const pa = paperEl.animate([
        { transform: `translate(${tx}px, ${ty}px) scale(${sx}, ${sy})`, opacity: 0.94 },
        { transform: "translate(0, 0) scale(1, 1)", opacity: 1 }
      ], { duration: 480, easing: ease });
      pa.onfinish = pa.oncancel = () => { paperEl.style.removeProperty("transform-origin"); };
      leftEl.animate([
        { transform: "translateX(-100%)", opacity: 0 },
        { transform: "translateX(0)", opacity: 1 }
      ], { duration: 480, delay: 80, easing: ease, fill: "backwards" });
      rightEl.animate([
        { transform: "translateX(100%)", opacity: 0 },
        { transform: "translateX(0)", opacity: 1 }
      ], { duration: 480, delay: 100, easing: ease, fill: "backwards" });
      for (const sel of [".topbar", ".composer-wrap"]) {
        const el = viewEl.querySelector(sel);
        if (!el) continue;
        el.animate([
          { opacity: 0, transform: sel === ".composer-wrap" ? "translate(-50%, 10px)" : "translateY(-8px)" },
          { opacity: 1, transform: sel === ".composer-wrap" ? "translate(-50%, 0)" : "translateY(0)" }
        ], { duration: 280, delay: 220, easing: ease, fill: "backwards" });
      }
    });
  }

  // Called before a page opens so the canvas measures the paper (not the full window) on first layout.
  function prime({ canvasOnly = false } = {}) {
    if (canvasOnly || isCanvasOnly()) {
      root.style.setProperty("--desk-l", "0px");
      root.style.setProperty("--desk-r", "0px");
      if (canvasesEl) canvasesEl.hidden = true;
      return;
    }
    document.body.classList.add("desk-on");
    applyLayout({ announce: false });
    playEnterFlip();
  }

  applyLayout({ announce: false });
  return {
    mount,
    unmount,
    prime,
    toggle,
    isCollapsed,
    setPaperEmpty,
    refreshCanvases: () => mounted?.courseId && loadCanvases(mounted.courseId, mounted.pageId),
    isActive: () => active,
    hasStage: () => Boolean(mounted?.panes?.stage)
  };
}
