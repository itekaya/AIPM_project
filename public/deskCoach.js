// Spatial Desk, right wing: Prof Hoo, a living coach beside the student's paper.
// Everything here reacts to the desk bus: Hoo's face follows the turn (idle / listening / thinking / hinting /
// celebrating / guarding), the Socratic staircase climbs with each hint, cited slides become mini sheets that open
// in the Reader, the FSRS memory curve redraws for the context topic (stop-now vs follow-the-plan, exam day marked),
// and the next focus block runs as a timer ring around Hoo himself.
import { h, svg, masteryTone, daysUntil, fmtDate } from "./ui.js";
import { api as defaultApi } from "./api.js";
import { bus as defaultBus } from "./deskBus.js";

const DAY = 86400000;
// FSRS-5 default weights (same as lib/fsrs.js).
const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
  1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const FACTOR = 19 / 81;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const Rf = (t, S) => Math.pow(1 + (FACTOR * Math.max(0, t)) / S, -0.5);
const intervalAt = (S, r) => (S / FACTOR) * (Math.pow(r, -2) - 1);
const D0 = (G) => clamp(W[4] - Math.exp(W[5] * (G - 1)) + 1, 1, 10);
const nextD = (D, G) => clamp(W[7] * D0(4) + (1 - W[7]) * (D + ((-W[6] * (G - 3)) * (10 - D)) / 9), 1, 10);
const recallS = (D, S, r) => S * (Math.exp(W[8]) * (11 - D) * Math.pow(S, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) + 1);

const RUNGS = [
  { stage: "concept", label: "IDEA", say: "the idea behind it" },
  { stage: "hint_1", label: "HINT 1", say: "a nudge" },
  { stage: "hint_2", label: "HINT 2", say: "a narrower step" },
  { stage: "hint_3", label: "HINT 3", say: "the step, not the answer" },
  { stage: "analogous_solo_check", label: "SOLO", say: "a twin problem, solo" },
  { stage: "completed", label: "SOLVED", say: "yours" }
];
const KIND = { exam: "MOCK EXAM", exercise: "PRACTICE", explain: "EXPLAIN-BACK", reading: "SLIDES", cards: "CARDS", flashcards: "CARDS", review: "REVIEW" };
const SOURCE_SIDE = { rail: -1, atlas: -0.6, reader: -0.6, practice: -0.6, stage: -0.6, canvas: -0.5, desk: 0, coach: 0 };

const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const shortTopic = (name = "") => String(name).replace(/^(module|week|chapter|unit)\s*\d+\s*[:.\-–]\s*/i, "").trim() || String(name);
const pct = (v) => (v == null ? "–" : `${Math.round(v * 100)}%`);

// ---------- Prof Hoo, drawn live (48-unit grid, same geometry as the brand emblem) ----------
function buildOwl() {
  const eye = (cx) => svg("g", { class: "dc-eye", "data-cx": cx },
    svg("circle", { class: "dc-eye-white", cx, cy: 27, r: 7.25 }),
    svg("g", { class: "dc-pupil" }, svg("circle", { cx, cy: 27, r: 3 }), svg("circle", { class: "dc-glint", cx: cx + 1.1, cy: 25.8, r: 0.9 })),
    svg("rect", { class: "dc-lid", x: cx - 7.6, y: 19.4, width: 15.2, height: 15.2, rx: 7.6 }),
    svg("path", { class: "dc-happy", d: `M${cx - 4.6} 28.2 Q${cx} 22.6 ${cx + 4.6} 28.2` }));
  return svg("svg", { class: "dc-owl", viewBox: "0 0 48 48", "aria-hidden": "true", focusable: "false" },
    svg("g", { class: "dc-head" },
      svg("path", { class: "dc-body", d: "M6 8.5 L16.5 15 H31.5 L42 8.5 V36 A8 8 0 0 1 34 44 H14 A8 8 0 0 1 6 36 Z" }),
      svg("path", { class: "dc-brow dc-brow-l", d: "M11.5 17.6 L22 18.6" }),
      svg("path", { class: "dc-brow dc-brow-r", d: "M26 18.6 L36.5 17.6" }),
      eye(17.25), eye(30.75),
      svg("path", { class: "dc-beak", d: "M21.6 35.2 H26.4 L24 39.2 Z" })));
}

// ---------- memory model ----------
// Per-card FSRS timeline: "stop" = no more reviews; "plan" = learn/review today if due, then every time R hits 90%.
function cardTimelines(cards, now, end) {
  return cards.map((c) => {
    const reviewed = c.stability > 0 && c.lastReviewAt;
    const stop = reviewed ? [{ from: c.lastReviewAt, S: c.stability }] : [];
    const plan = [];
    const reviews = [];
    let S;
    let D;
    let last;
    if (!reviewed) {
      S = W[2]; D = D0(3); last = now; reviews.push(now);
    } else if (!c.dueAt || c.dueAt <= now) {
      const r = Rf((now - c.lastReviewAt) / DAY, c.stability);
      D = nextD(c.difficulty || 5, 3); S = recallS(c.difficulty || 5, c.stability, r); last = now; reviews.push(now);
    } else {
      S = c.stability; D = c.difficulty || 5; last = c.lastReviewAt;
    }
    plan.push({ from: last, S });
    for (let guard = 0; guard < 40; guard++) {
      const next = last + intervalAt(S, 0.9) * DAY;
      if (next >= end) break;
      const prevD = D;
      D = nextD(D, 3);
      S = recallS(prevD, S, 0.9);
      last = next;
      plan.push({ from: last, S });
      reviews.push(last);
    }
    return { stop, plan, reviews };
  });
}

const rAt = (segs, t) => {
  let seg = null;
  for (const s of segs) if (s.from <= t) seg = s;
  return seg ? Rf((t - seg.from) / DAY, seg.S) : 0;
};

function memoryModel({ cards, readiness, now, examTs }) {
  const hasExam = Number.isFinite(examTs) && examTs > now;
  const span = hasExam ? Math.max(examTs - now, 3 * DAY) : 30 * DAY;
  const end = now + span * 1.1;
  let basis = "cards";
  let deck = cards;
  if (!deck.length) {
    if (readiness > 0) {
      basis = "estimate";
      const t0 = readiness >= 0.999 ? 0 : intervalAt(W[2], readiness);
      deck = [{ stability: W[2], difficulty: 5, lastReviewAt: now - t0 * DAY, dueAt: now - t0 * DAY + W[2] * DAY }];
    } else {
      basis = "none";
      deck = [{ stability: 0, lastReviewAt: null }];
    }
  }
  const lines = cardTimelines(deck, now, end);
  const avg = (key, t) => lines.reduce((a, l) => a + rAt(l[key], t), 0) / lines.length;
  const N = 96;
  const pts = [];
  for (let i = 0; i <= N; i++) {
    const t = now + ((end - now) * i) / N;
    pts.push({ t, stop: avg("stop", t), plan: avg("plan", t) });
  }
  // Exact sample just before each review so the sawtooth hits its trough.
  const days = new Set();
  for (const l of lines) for (const r of l.reviews) days.add(Math.floor((r - now) / DAY));
  const reviewTimes = [...new Set(lines.flatMap((l) => l.reviews).map((r) => Math.round(r / 3600000) * 3600000))].sort((a, b) => a - b);
  for (const r of reviewTimes) if (r > now) pts.push({ t: r - 60000, stop: avg("stop", r - 60000), plan: avg("plan", r - 60000) });
  pts.sort((a, b) => a.t - b.t);
  const at = hasExam ? examTs : now + 30 * DAY;
  return {
    basis, hasExam, now, end, at, pts, reviewTimes,
    sessions: days.size,
    stopAt: avg("stop", at), planAt: avg("plan", at), stopNow: avg("stop", now + 1),
    cardCount: cards.length
  };
}

// ---------- the coach ----------
export function mountCoach(el, ctx = {}) {
  const bus = ctx.bus || defaultBus;
  const api = ctx.api || defaultApi;
  const offs = [];
  const timers = new Set();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
  let alive = true;

  const st = {
    courseId: ctx.courseId,
    plan: null, map: null, mastery: [], cards: [], docs: [], config: null,
    context: bus.last("context") || null,
    topic: null,
    turn: null,          // last tutor:turn
    trail: [],           // rung index per turn this session
    busy: false,
    typing: false,
    mood: "idle",
    celebrateUntil: 0,
    look: null,          // { x, y, until } override for pupils
    model: null,
    focus: null,         // { itemId, title, minutes, endsAt, pausedLeft, weekNum }
    focusPick: 0,
    hover: null
  };

  el.classList.add("dc");

  // ----- presence -----
  const owl = buildOwl();
  const R0 = 46;
  const C0 = 2 * Math.PI * R0;
  const timerArc = svg("circle", { class: "dc-ring-timer", cx: 50, cy: 50, r: R0, "stroke-dasharray": `0 ${C0}`, transform: "rotate(-90 50 50)" });
  const budget = svg("g", { class: "dc-ring-budget" });
  const orbit = svg("g", { class: "dc-ring-orbit" },
    svg("circle", { cx: 50, cy: 4, r: 2.2 }), svg("circle", { cx: 50, cy: 96, r: 1.6 }), svg("circle", { cx: 4, cy: 50, r: 1.2 }));
  const sparks = svg("g", { class: "dc-sparks" },
    Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return svg("line", { x1: 50 + Math.cos(a) * 40, y1: 50 + Math.sin(a) * 40, x2: 50 + Math.cos(a) * 49, y2: 50 + Math.sin(a) * 49, class: i % 3 === 0 ? "c" : i % 3 === 1 ? "e" : "w" });
    }));
  const ring = svg("svg", { class: "dc-ring", viewBox: "0 0 100 100", "aria-hidden": "true" },
    svg("circle", { class: "dc-ring-track", cx: 50, cy: 50, r: R0 }), budget, timerArc, orbit, sparks);
  const avatar = h("div", { class: "dc-avatar" }, h("div", { class: "dc-halo" }), ring, owl);
  const moodLed = h("span", { class: "dc-led" });
  const moodLabel = h("span", { class: "dc-mood-label" }, "WATCHING");
  const topicLabel = h("button", { type: "button", class: "dc-topic", "data-ctx-anchor": "", title: "Show this topic across the desk" }, "Your course");
  const masteryLine = h("div", { class: "dc-mastery" });
  const lineVis = h("p", { class: "dc-line", "aria-hidden": "true" });
  const lineSr = h("p", { class: "dc-sr", role: "status", "aria-live": "polite" });
  const presence = h("section", { class: "dc-presence", "data-mood": "idle" },
    h("div", { class: "dc-presence-row" }, avatar,
      h("div", { class: "dc-id" },
        h("div", { class: "dc-eyebrow" }, moodLed, h("span", {}, "PROF HOO"), h("span", { class: "dc-dot" }, "·"), moodLabel),
        topicLabel, masteryLine)),
    lineVis, lineSr);

  // ----- ladder / feynman -----
  const ladderMeta = h("span", { class: "dc-meta" });
  const ladderSvg = svg("svg", { class: "dc-stairs", viewBox: "0 0 288 64", preserveAspectRatio: "none", "aria-hidden": "true" });
  const ladderLabels = h("div", { class: "dc-stair-labels" }, RUNGS.map((r) => h("span", {}, r.label)));
  const ladderCaption = h("p", { class: "dc-caption" });
  const feynman = h("div", { class: "dc-feynman", hidden: true });
  const ladderEyebrow = h("span", {}, "SOCRATIC LADDER");
  const ladder = h("section", { class: "dc-sec dc-ladder" },
    h("header", { class: "dc-sec-head" }, ladderEyebrow, ladderMeta),
    h("div", { class: "dc-stairs-wrap" }, ladderSvg, ladderLabels), feynman, ladderCaption);

  // ----- sources -----
  const srcEyebrow = h("span", {}, "WHERE THIS LIVES");
  const srcMeta = h("span", { class: "dc-meta" });
  const srcRow = h("div", { class: "dc-sheets" });
  const sources = h("section", { class: "dc-sec dc-sources" }, h("header", { class: "dc-sec-head" }, srcEyebrow, srcMeta), srcRow);

  // ----- memory -----
  const memMeta = h("span", { class: "dc-meta" });
  const chart = svg("svg", { class: "dc-chart", viewBox: "0 0 288 104", role: "img" });
  const chartWrap = h("div", { class: "dc-chart-wrap" }, chart);
  const memRead = h("div", { class: "dc-readout" });
  const memory = h("section", { class: "dc-sec dc-memory" },
    h("header", { class: "dc-sec-head" }, h("span", {}, "MEMORY → EXAM"), memMeta), chartWrap, memRead);

  // ----- focus -----
  const focusEl = h("section", { class: "dc-sec dc-focus" });

  // ----- nudges -----
  const nudgeList = h("div", { class: "dc-nudges" });
  const nudges = h("section", { class: "dc-sec dc-nudge-sec" }, h("header", { class: "dc-sec-head" }, h("span", {}, "SAY TO HOO"), h("span", { class: "dc-meta" }, "FILLS THE COMPOSER")), nudgeList);

  // ----- collapsed strip (64px wing) -----
  const miniDots = h("div", { class: "dc-mini-dots" }, RUNGS.map(() => h("i")));
  const miniRecall = h("div", { class: "dc-mini-recall" });
  const miniTimer = h("div", { class: "dc-mini-timer" });
  const mini = h("div", { class: "dc-mini" }, miniDots, miniRecall, miniTimer);

  const scroll = h("div", { class: "dc-scroll" }, ladder, sources, memory, focusEl, nudges);
  el.replaceChildren(presence, mini, scroll);

  // ---------- helpers ----------
  const topicsList = () => st.map?.map?.topics || [];
  const weeks = () => st.plan?.weeks || [];
  const weekOfTopic = (t) => {
    if (!t) return null;
    const ws = weeks();
    const idx = topicsList().findIndex((x) => x.id === t.id);
    return ws.find((w) => w.title === t.name) || ws[idx] || null;
  };
  function resolveTopic(c) {
    const ts = topicsList();
    if (!ts.length) return null;
    let t = null;
    if (c?.topicId) t = ts.find((x) => x.id === c.topicId);
    if (!t && c?.topicName) t = ts.find((x) => x.name === c.topicName) || ts.find((x) => shortTopic(x.name) === shortTopic(c.topicName));
    if (!t && c?.weekIndex != null && Number.isFinite(Number(c.weekIndex))) {
      const wi = Number(c.weekIndex);
      const w = weeks()[wi] || null;
      t = (w && ts.find((x) => x.name === w.title)) || ts[wi] || null;
    }
    if (!t && c?.documentId) t = ts.find((x) => (x.docs || []).includes(c.documentId));
    if (!t && st.turn?.topicId) t = ts.find((x) => x.id === st.turn.topicId);
    if (!t) {
      // Default: the topic of the next focus block, else the first.
      const f = (st.plan?.todayFocus || []).find((i) => !i.completed);
      if (f) t = ts.find((x) => x.name === f.weekTitle) || ts[(f.weekNum || 1) - 1];
    }
    return t || ts[0];
  }
  const masteryOf = (t) => (t ? st.mastery.find((m) => m.topicId === t.id || m.topicName === t.name) : null);

  // ---------- speaking (Newsreader italic is Hoo's voice) ----------
  let speakTimer = 0;
  let lastLine = "";
  function speak(text) {
    if (!text || text === lastLine) return;
    lastLine = text;
    lineSr.textContent = text;
    clearInterval(speakTimer);
    if (reduceMotion()) { lineVis.textContent = text; return; }
    let i = 0;
    lineVis.textContent = "";
    const cursor = h("span", { class: "dc-cursor" });
    const span = h("span");
    lineVis.append(span, cursor);
    speakTimer = setInterval(() => {
      i = Math.min(text.length, i + 2);
      span.textContent = text.slice(0, i);
      if (i >= text.length) { clearInterval(speakTimer); later(() => cursor.remove(), 900); }
    }, 16);
  }

  // ---------- mood ----------
  const MOOD_LABEL = { idle: "WATCHING", listening: "LISTENING", thinking: "THINKING", hinting: "HINTING", celebrating: "PROUD", guarding: "HOLDING BACK", focus: "FOCUS", offtopic: "OFF-SYLLABUS" };
  function computeMood() {
    if (st.busy) return "thinking";
    if (Date.now() < st.celebrateUntil) return "celebrating";
    if (st.typing) return "listening";
    if (st.focus && !st.focus.pausedLeft) return "focus";
    const t = st.turn;
    if (t && Date.now() - (t._at || 0) < 90000) {
      if (t.guardrail) return "guarding";
      if (t.stage === "out_of_scope") return "offtopic";
      if (/^hint_|analogous/.test(t.stage || "")) return "hinting";
    }
    return "idle";
  }
  function renderMood() {
    const m = computeMood();
    st.mood = m;
    presence.dataset.mood = m;
    el.dataset.mood = m;
    moodLabel.textContent = st.focus && m === "focus" ? `FOCUS · ${fmtClock(focusLeft())}` : MOOD_LABEL[m] || "WATCHING";
  }

  // ---------- pupils follow the student's pointer / caret ----------
  let ptr = null;
  let raf = 0;
  function aimPupils() {
    raf = 0;
    if (!alive) return;
    const pupils = owl.querySelectorAll(".dc-pupil");
    const box = owl.getBoundingClientRect();
    if (!box.width) return;
    const scale = box.width / 48;
    let target = null;
    if (st.look && Date.now() < st.look.until) target = st.look;
    else if (st.mood === "thinking") target = { dx: -1.2, dy: -2.6, rel: true };
    else if (st.mood === "focus" && !ptr) target = { dx: -2.4, dy: 0.6, rel: true };
    pupils.forEach((p, i) => {
      let dx = 0;
      let dy = 0;
      if (target?.rel) { dx = target.dx; dy = target.dy; }
      else {
        const pt = target || ptr;
        if (pt) {
          const cx = box.left + (i ? 30.75 : 17.25) * scale;
          const cy = box.top + 27 * scale;
          const vx = pt.x - cx;
          const vy = pt.y - cy;
          const d = Math.hypot(vx, vy) || 1;
          const k = Math.min(1, d / 260) * 2.6;
          dx = (vx / d) * k;
          dy = (vy / d) * k;
        }
      }
      p.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`;
    });
  }
  const queueAim = () => { if (!raf) raf = requestAnimationFrame(aimPupils); };
  const onPointer = (e) => { ptr = { x: e.clientX, y: e.clientY }; queueAim(); };
  window.addEventListener("pointermove", onPointer, { passive: true });
  offs.push(() => window.removeEventListener("pointermove", onPointer));

  // Turn the head toward where the context came from (the beam's origin), then settle.
  function turnToward(source) {
    const side = SOURCE_SIDE[source] ?? -0.5;
    if (!side) return;
    owl.style.setProperty("--turn", `${side * 9}deg`);
    presence.classList.add("dc-turning");
    st.look = { dx: side * 3, dy: 0.2, rel: true, until: Date.now() + 1100 };
    blink();
    queueAim();
    later(() => { owl.style.setProperty("--turn", "0deg"); presence.classList.remove("dc-turning"); queueAim(); }, 1100);
  }
  function blink() {
    if (reduceMotion()) return;
    presence.classList.remove("dc-blink");
    void presence.offsetWidth;
    presence.classList.add("dc-blink");
    later(() => presence.classList.remove("dc-blink"), 260);
  }
  function celebrate(ms = 2400) {
    st.celebrateUntil = Date.now() + ms;
    presence.classList.remove("dc-burst");
    void presence.offsetWidth;
    presence.classList.add("dc-burst");
    renderMood();
    later(() => { presence.classList.remove("dc-burst"); renderMood(); }, ms + 20);
  }

  // Listening: the student is writing in the composer / an input somewhere on the desk.
  const isTypingTarget = (t) => t && !el.contains(t) && (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && /^(text|search|)$/i.test(t.type || "")) || t.isContentEditable);
  let typingTimer = 0;
  const onInput = (e) => {
    if (!isTypingTarget(e.target)) return;
    st.typing = true;
    const r = e.target.getBoundingClientRect();
    st.look = { x: r.left + Math.min(r.width, 320) * 0.6, y: r.top + r.height / 2, until: Date.now() + 1600 };
    renderMood(); queueAim();
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => { st.typing = false; renderMood(); }, 1800);
  };
  document.addEventListener("input", onInput, true);
  offs.push(() => { document.removeEventListener("input", onInput, true); clearTimeout(typingTimer); });

  // ---------- ladder ----------
  function rungOf(stage) {
    const i = RUNGS.findIndex((r) => r.stage === stage);
    return i;
  }
  function renderLadder() {
    const t = st.turn;
    const explain = t?.mode === "explain";
    ladderEyebrow.textContent = explain ? "FEYNMAN METER" : "SOCRATIC LADDER";
    ladder.classList.toggle("is-explain", explain);
    feynman.hidden = !explain;
    ladderSvg.parentElement.hidden = explain;
    const maxHints = Number(t?.maxHints || st.config?.maxHints || 3);
    if (explain) return renderFeynman(t);
    const cur = t ? rungOf(t.stage) : -1;
    const used = t ? clamp(Number(t.hintLevel) || 0, 0, maxHints) : 0;
    ladderMeta.textContent = t
      ? (t.stage === "out_of_scope" ? "OFF-SYLLABUS" : `${maxHints - used}/${maxHints} HINTS LEFT · T${st.trail.length}`)
      : `${maxHints} HINTS · NO TURN YET`;
    ladderSvg.replaceChildren();
    const stepW = 288 / RUNGS.length;
    const visited = new Set(st.trail);
    RUNGS.forEach((r, i) => {
      const x = i * stepW;
      const y = 54 - i * 9;
      const lit = cur >= 0 && i <= cur;
      const cls = `dc-step${lit ? " lit" : ""}${i === cur ? " cur" : ""}${visited.has(i) && !lit ? " seen" : ""}${i === RUNGS.length - 1 ? " top" : ""}`;
      ladderSvg.append(svg("path", { class: cls, d: `M${x + 1} ${i ? y + 9 : 63} V${y} H${x + stepW - 3}`, "vector-effect": "non-scaling-stroke" }));
      if (i === cur) {
        ladderSvg.append(svg("circle", { class: `dc-bead${r.stage === "completed" ? " won" : ""}`, cx: x + stepW / 2 - 1, cy: y - 5, r: 3.4 }));
      }
    });
    // Trail of this session's turns: a faint polyline across the stairs.
    if (st.trail.length > 1) {
      const pts = st.trail.slice(-8).map((ri, k, arr) => {
        const x = ri * stepW + stepW / 2 - 1 + (k - arr.length / 2) * 1.5;
        return `${x.toFixed(1)},${(54 - ri * 9 - 5).toFixed(1)}`;
      }).join(" ");
      ladderSvg.prepend(svg("polyline", { class: "dc-trail", points: pts, "vector-effect": "non-scaling-stroke" }));
    }
    [...ladderLabels.children].forEach((s, i) => { s.className = cur >= 0 && i <= cur ? (i === cur ? "cur" : "lit") : ""; });
    [...miniDots.children].forEach((d, i) => { d.className = cur >= 0 && i <= cur ? (i === cur ? "cur" : "lit") : ""; });
    let cap;
    if (!t) cap = "Ask on the paper. I climb only as far as you need, and never past the last step.";
    else if (t.stage === "out_of_scope") cap = "That question sits outside this course's slides, so I didn't climb.";
    else if (t.guardrail) cap = `Rung ${cur + 1}: I held back a worked solution; the last step stays yours.`;
    else if (t.stage === "completed") cap = used ? `Solved with ${used} of ${maxHints} hints, and the last step was yours.` : "Solved without a single hint. That one is yours to keep.";
    else if (cur >= 0) cap = `Now: ${RUNGS[cur].say}.${cur >= 1 && cur <= 3 ? ` Next rung: ${RUNGS[cur + 1].say}.` : ""}`;
    else cap = "";
    ladderCaption.textContent = cap;
  }
  function renderFeynman(t) {
    const u = clamp(Number(t.understanding) || 0, 0, 1);
    const covered = Array.isArray(t.covered) ? t.covered : [];
    const gaps = Number(t.openGapsCount ?? t.progress?.openGapsCount);
    const errs = Number(t.openErrorsCount ?? t.progress?.openErrorsCount);
    ladderMeta.textContent = `UNDERSTANDING ${Math.round(u * 100)}%`;
    const segs = h("div", { class: "dc-fey-bar" }, Array.from({ length: 20 }, (_, i) => h("i", { class: i < Math.round(u * 20) ? "on" : "" })));
    const list = h("ul", { class: "dc-fey-list" },
      covered.slice(0, 5).map((c) => h("li", {}, h("span", { class: "dc-led em" }), String(c))),
      covered.length > 5 ? h("li", { class: "more" }, `+${covered.length - 5} more`) : null,
      !covered.length ? h("li", { class: "more" }, "Nothing covered yet: teach me the first idea.") : null);
    const flags = h("div", { class: "dc-fey-flags" },
      Number.isFinite(gaps) ? h("span", {}, h("span", { class: `dc-led ${gaps ? "och" : "em"}` }), `${gaps} GAP${gaps === 1 ? "" : "S"} OPEN`) : null,
      Number.isFinite(errs) && errs ? h("span", {}, h("span", { class: "dc-led ver" }), `${errs} TO FIX`) : null);
    feynman.replaceChildren(segs, list, flags);
    const ready = t.readyToFinish ?? t.progress?.readyToFinish;
    ladderCaption.textContent = ready ? "You've taught me enough. Press Finish to get your Feynman summary." : "I'm the confused student. Each idea you explain lights a segment.";
    [...miniDots.children].forEach((d, i) => { d.className = i < Math.round(u * 6) ? "lit" : ""; });
  }

  // ---------- sources as mini sheets ----------
  const docById = (id) => st.docs.find((d) => d.id === id);
  function sheet({ documentId, page, title, label }) {
    const doc = docById(documentId);
    const docTitle = doc?.title || title || "Course material";
    const pg = Number(page) || 1;
    const detail = { documentId, page: pg, title: title || docTitle };
    const b = h("button", {
      type: "button", class: "dc-sheet", draggable: "true", title: `Open ${docTitle}, page ${pg} in the Reader (drag onto the paper to pin)`,
      onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); bus.emit("open-doc", { ...detail, fromRect: { x: r.left, y: r.top, w: r.width, h: r.height } }); },
      ondragstart: (e) => {
        const img = b.querySelector("img");
        if (!img) { e.dataTransfer.setData("text/plain", `${docTitle} p.${pg}`); return; }
        e.dataTransfer.setData("application/x-lt-pin", JSON.stringify({ imageUrl: img.getAttribute("src"), documentId, page: pg, width: img.naturalWidth, height: img.naturalHeight, title: detail.title }));
        e.dataTransfer.effectAllowed = "copy";
      }
    },
    h("span", { class: "dc-sheet-paper" },
      h("span", { class: "dc-sheet-kicker" }, label || `P.${pg}`),
      h("span", { class: "dc-sheet-title" }, title && title !== docTitle ? title : shortTopic(docTitle)),
      h("span", { class: "dc-sheet-lines" }, h("i"), h("i"), h("i"))),
    h("span", { class: "dc-sheet-cap" }, `${label ? `${label} · ` : ""}P.${pg}`));
    if (doc?.hasPages) attachThumb(b, documentId, pg);
    return b;
  }
  const thumbCache = new Map();
  async function attachThumb(btn, documentId, page) {
    try {
      if (!thumbCache.has(documentId)) thumbCache.set(documentId, api(`/api/courses/${encodeURIComponent(st.courseId)}/slides?documentId=${encodeURIComponent(documentId)}`).then((r) => r.pages || []).catch(() => []));
      const pages = await thumbCache.get(documentId);
      const p = pages.find((x) => x.page === page);
      if (!p?.imageUrl || !alive) return;
      const paper = btn.querySelector(".dc-sheet-paper");
      paper.classList.add("has-img");
      paper.append(h("img", { src: p.imageUrl, alt: "", loading: "lazy", draggable: "false" }));
    } catch {
      // Typeset sheet stays.
    }
  }
  function renderSources() {
    const t = st.turn;
    const fresh = t && Array.isArray(t.sources) && t.sources.length && (!st.topic || !t.topicId || t.topicId === st.topic.id || Date.now() - (t._at || 0) < 120000);
    srcRow.replaceChildren();
    if (fresh) {
      srcEyebrow.textContent = "HOO JUST CITED";
      srcMeta.textContent = `${t.sources.length} SOURCE${t.sources.length === 1 ? "" : "S"}`;
      t.sources.slice(0, 3).forEach((s, i) => srcRow.append(sheet({ ...s, label: s.label || `S${i + 1}` })));
      sources.classList.add("is-cited");
    } else {
      sources.classList.remove("is-cited");
      const refs = (st.topic?.slideRefs || []).slice(0, 3);
      srcEyebrow.textContent = "WHERE THIS LIVES";
      const pages = refs.reduce((a, r) => a + ((r.pageTo || r.pageFrom) - r.pageFrom + 1), 0);
      srcMeta.textContent = refs.length ? `${pages} PAGE${pages === 1 ? "" : "S"}` : "NO SLIDES LINKED";
      const shown = [];
      for (const r of refs) for (let p = r.pageFrom; p <= (r.pageTo || r.pageFrom) && shown.length < 3; p++) shown.push({ documentId: r.documentId, page: p });
      shown.forEach((s) => srcRow.append(sheet(s)));
      if (!shown.length) srcRow.append(h("p", { class: "dc-empty" }, "Sync slides from Moodle and I'll point at the exact page."));
    }
  }

  // ---------- memory chart ----------
  const X0 = 26;
  const X1 = 284;
  const Y0 = 8;
  const Y1 = 84;
  function renderMemory(animate = false) {
    const t = st.topic;
    const now = Date.now();
    const examTs = st.plan?.examDate ? Date.parse(`${st.plan.examDate}T09:00:00`) : NaN;
    const cards = t ? st.cards.filter((c) => c.topicId === t.id && !c.suspended) : [];
    const w = weekOfTopic(t);
    const m = masteryOf(t);
    const readiness = m?.score != null ? Number(m.score) : w?.readinessPct != null ? Number(w.readinessPct) / 100 : 0;
    const model = memoryModel({ cards, readiness: w?.hasMastery === false && !m ? 0 : readiness, now, examTs });
    st.model = model;
    const xOf = (ts) => X0 + ((ts - model.now) / (model.end - model.now)) * (X1 - X0);
    const yOf = (r) => Y1 - r * (Y1 - Y0);
    const path = (key) => model.pts.map((p, i) => `${i ? "L" : "M"}${xOf(p.t).toFixed(1)} ${yOf(p[key]).toFixed(1)}`).join(" ");
    chart.replaceChildren();
    chart.append(
      svg("defs", {}, svg("filter", { id: "dcGlow", x: "-20%", y: "-40%", width: "140%", height: "180%" },
        svg("feGaussianBlur", { stdDeviation: "2.2", result: "b" }), svg("feMerge", {}, svg("feMergeNode", { in: "b" }), svg("feMergeNode", { in: "SourceGraphic" })))));
    // grid: 0 / 50 / 90 / 100
    for (const r of [0, 0.5]) {
      chart.append(svg("line", { class: "dc-grid", x1: X0, x2: X1, y1: yOf(r), y2: yOf(r) }));
      chart.append(svg("text", { class: "dc-axis", x: X0 - 6, y: yOf(r) + 2.5, "text-anchor": "end" }, document.createTextNode(`${Math.round(r * 100)}`)));
    }
    chart.append(svg("line", { class: "dc-grid dc-target", x1: X0, x2: X1, y1: yOf(0.9), y2: yOf(0.9) }));
    chart.append(svg("text", { class: "dc-axis dc-axis-t", x: X0 - 6, y: yOf(0.9) + 2.5, "text-anchor": "end" }, document.createTextNode("90")));
    // review ticks (plan)
    for (const r of model.reviewTimes) {
      if (r < model.now - 1000 || r > model.end) continue;
      const x = xOf(Math.max(r, model.now));
      chart.append(svg("line", { class: "dc-tick", x1: x, x2: x, y1: Y1 + 3, y2: Y1 + 8 }));
    }
    const ax = (ts) => svg("text", { class: "dc-axis", x: xOf(ts), y: Y1 + 17, "text-anchor": "middle" });
    chart.append(Object.assign(ax(model.now), { textContent: "" }));
    chart.lastChild.append(document.createTextNode("NOW"));
    chart.lastChild.setAttribute("text-anchor", "start");
    chart.lastChild.setAttribute("x", X0);
    if (model.hasExam) {
      const ex = xOf(model.at);
      chart.append(svg("line", { class: "dc-exam", x1: ex, x2: ex, y1: Y0 - 4, y2: Y1 + 8 }));
      const lab = svg("text", { class: "dc-axis dc-exam-t", x: Math.min(ex, X1 - 22), y: Y1 + 17, "text-anchor": "middle" });
      lab.append(document.createTextNode(`EXAM ${fmtDate(st.plan.examDate, { day: "numeric", month: "short" }).toUpperCase()}`));
      chart.append(lab);
    } else {
      const lab = ax(model.at);
      lab.append(document.createTextNode("+30 D"));
      chart.append(lab);
    }
    const none = model.basis === "none";
    const stopP = svg("path", { class: `dc-curve dc-stop${none ? " none" : ""}`, d: path("stop"), pathLength: 1, filter: none ? null : "url(#dcGlow)" });
    const planP = svg("path", { class: "dc-curve dc-plan", d: path("plan"), pathLength: 1, filter: "url(#dcGlow)" });
    chart.append(stopP, planP);
    if (model.hasExam) {
      const ex = xOf(model.at);
      chart.append(svg("circle", { class: "dc-pt dc-pt-stop", cx: ex, cy: yOf(model.stopAt), r: 2.6 }));
      chart.append(svg("circle", { class: "dc-pt dc-pt-plan", cx: ex, cy: yOf(model.planAt), r: 2.6 }));
    }
    chart.append(svg("circle", { class: "dc-now", cx: X0, cy: yOf(model.stopNow), r: 3 }));
    // scrub layer
    const scrubLine = svg("line", { class: "dc-scrub", x1: 0, x2: 0, y1: Y0 - 4, y2: Y1, visibility: "hidden" });
    chart.append(scrubLine);
    chart._scrub = { scrubLine, xOf, yOf, model };
    if (animate && !reduceMotion()) {
      chartWrap.classList.remove("dc-draw");
      void chartWrap.offsetWidth;
      chartWrap.classList.add("dc-draw");
    }
    chart.setAttribute("aria-label", `Forgetting curve for ${t?.name || "this course"}: exam-day recall ${pct(model.stopAt)} if you stop now, ${pct(model.planAt)} if you follow the plan.`);
    const daysLeft = model.hasExam ? daysUntil(st.plan.examDate) : null;
    memMeta.textContent = model.basis === "cards" ? `FSRS-5 · ${cards.length} CARD${cards.length === 1 ? "" : "S"}${daysLeft != null ? ` · ${daysLeft} D` : ""}`
      : model.basis === "estimate" ? `ESTIMATE${daysLeft != null ? ` · ${daysLeft} D` : ""}` : `NO TRACE YET${daysLeft != null ? ` · ${daysLeft} D` : ""}`;
    memMeta.title = model.basis === "estimate" ? `No reviewed cards for this topic yet: modelled from week readiness ${Math.round(readiness * 100)}% with FSRS-5 default stability.` : "";
    renderReadout();
    miniRecall.textContent = none ? "—" : `${Math.round(model.stopAt * 100)}`;
    miniRecall.dataset.tone = toneOfR(model.stopAt, none);
  }
  const toneOfR = (r, none) => (none ? "none" : r >= 0.75 ? "em" : r >= 0.45 ? "och" : "ver");
  function renderReadout(scrubT = null) {
    const m = st.model;
    if (!m) return;
    const when = scrubT != null ? fmtDate(new Date(scrubT).toISOString(), { day: "numeric", month: "short" }).toUpperCase() : m.hasExam ? "ON EXAM DAY" : "IN 30 DAYS";
    const at = scrubT ?? m.at;
    const near = (key) => {
      let best = m.pts[0];
      for (const p of m.pts) if (Math.abs(p.t - at) < Math.abs(best.t - at)) best = p;
      return best[key];
    };
    const sv = scrubT != null ? near("stop") : m.stopAt;
    const pv = scrubT != null ? near("plan") : m.planAt;
    const none = m.basis === "none";
    memRead.replaceChildren(
      h("div", { class: "dc-read-when" }, when),
      h("div", { class: "dc-read-row" },
        h("span", { class: `dc-big ${toneOfR(sv, none)}` }, none ? "0%" : pct(sv)),
        h("span", { class: "dc-read-arrow" }, "→"),
        h("span", { class: "dc-big em" }, pct(pv))),
      h("div", { class: "dc-read-legend" },
        h("span", {}, h("i", { class: "k stop" }), none ? "not learned yet" : "if you stop now"),
        h("span", {}, h("i", { class: "k plan" }), `with ${m.sessions} short review${m.sessions === 1 ? "" : "s"}`)));
  }
  const onScrub = (e) => {
    const s = chart._scrub;
    if (!s) return;
    const box = chart.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 288;
    if (x < X0 || x > X1) { onLeave(); return; }
    const ts = s.model.now + ((x - X0) / (X1 - X0)) * (s.model.end - s.model.now);
    s.scrubLine.setAttribute("x1", x); s.scrubLine.setAttribute("x2", x); s.scrubLine.setAttribute("visibility", "visible");
    renderReadout(ts);
  };
  const onLeave = () => { chart._scrub?.scrubLine.setAttribute("visibility", "hidden"); renderReadout(); };
  chart.addEventListener("pointermove", onScrub);
  chart.addEventListener("pointerleave", onLeave);

  // ---------- focus block ----------
  const FOCUS_KEY = () => `lt-coach-focus:${st.courseId}`;
  const focusLeft = () => (st.focus ? (st.focus.pausedLeft ?? Math.max(0, st.focus.endsAt - Date.now())) : 0);
  const fmtClock = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  function focusCandidates() {
    const items = (st.plan?.todayFocus || []).filter((i) => !i.completed);
    const w = weekOfTopic(st.topic);
    const mine = w ? (w.items || []).filter((i) => !i.completed).map((i) => ({ ...i, weekTitle: w.title })) : [];
    const seen = new Set();
    return [...mine, ...items].filter((i) => (seen.has(i.id) ? false : seen.add(i.id)));
  }
  function saveFocus() {
    try {
      if (st.focus) sessionStorage.setItem(FOCUS_KEY(), JSON.stringify(st.focus));
      else sessionStorage.removeItem(FOCUS_KEY());
    } catch {
      // Storage blocked: the timer just won't survive a reload.
    }
  }
  function startFocus(item) {
    const minutes = clamp(Number(item.estMinutes) || 25, 5, 90);
    st.focus = { itemId: item.id, title: item.title, minutes, endsAt: Date.now() + minutes * 60000, pausedLeft: null, weekNum: item.weekNum, kind: item.kind };
    saveFocus();
    bus.emit("focus", { state: "start", task: item.title, minutes, endsAt: st.focus.endsAt, itemId: item.id });
    speak(`${minutes} minutes on "${trimTitle(splitTitle(item.title).what, 48)}". I'll stay quiet unless you ask.`);
    tickFocus(); renderFocus(); renderMood();
  }
  function stopFocus(reason = "stop") {
    if (!st.focus) return;
    const f = st.focus;
    st.focus = null;
    saveFocus();
    bus.emit("focus", { state: "stop", reason, task: f.title, minutes: f.minutes, itemId: f.itemId });
    if (reason === "done") {
      celebrate();
      api(`/api/courses/${encodeURIComponent(st.courseId)}/study-plan/${encodeURIComponent(f.itemId)}`, { method: "PATCH", body: { completed: true } })
        .then(() => api(`/api/courses/${encodeURIComponent(st.courseId)}/study-plan`))
        .then((plan) => { if (!alive) return; st.plan = plan; st.focusPick = 0; renderFocus(); const nx = focusCandidates()[0]; speak(`Block done and ticked off your plan.${nx ? ` Next up: ${trimTitle(nx.title, 54)}.` : " That was the last one for today."}`); })
        .catch(() => speak("Block done. I couldn't tick it off the plan just now; it's still on your list."));
    } else speak("Stopped. The block stays on your plan for later.");
    renderFocus(); renderMood(); paintTimer();
  }
  function togglePause() {
    const f = st.focus;
    if (!f) return;
    if (f.pausedLeft != null) { f.endsAt = Date.now() + f.pausedLeft; f.pausedLeft = null; bus.emit("focus", { state: "start", task: f.title, minutes: f.minutes, endsAt: f.endsAt, itemId: f.itemId, resumed: true }); }
    else { f.pausedLeft = Math.max(0, f.endsAt - Date.now()); bus.emit("focus", { state: "stop", reason: "pause", task: f.title, minutes: f.minutes, itemId: f.itemId }); }
    saveFocus(); renderFocus(); renderMood();
  }
  let focusTick = 0;
  function tickFocus() {
    clearInterval(focusTick);
    focusTick = setInterval(() => {
      if (!st.focus) { clearInterval(focusTick); return; }
      paintTimer();
      if (!st.focus.pausedLeft && focusLeft() <= 0) { clearInterval(focusTick); stopFocus("done"); }
    }, 1000);
    paintTimer();
  }
  function paintTimer() {
    const f = st.focus;
    if (!f) { timerArc.setAttribute("stroke-dasharray", `0 ${C0}`); miniTimer.textContent = ""; el.removeAttribute("data-focus"); return; }
    const frac = focusLeft() / (f.minutes * 60000);
    timerArc.setAttribute("stroke-dasharray", `${(C0 * frac).toFixed(2)} ${C0}`);
    el.dataset.focus = f.pausedLeft != null ? "paused" : "on";
    const clock = focusEl.querySelector(".dc-clock");
    if (clock) clock.textContent = fmtClock(focusLeft());
    miniTimer.textContent = fmtClock(focusLeft());
    if (st.mood === "focus") moodLabel.textContent = `FOCUS · ${fmtClock(focusLeft())}`;
  }
  const trimTitle = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  function splitTitle(title) {
    const m = String(title || "").match(/^([^:]{3,40}):\s*(.+)$/);
    return m ? { verb: m[1], what: m[2] } : { verb: "", what: String(title || "") };
  }
  function renderFocus() {
    const f = st.focus;
    if (f) {
      const { verb, what } = splitTitle(f.title);
      focusEl.replaceChildren(
        h("header", { class: "dc-sec-head" }, h("span", {}, f.pausedLeft != null ? "FOCUS · PAUSED" : "FOCUS SESSION"), h("span", { class: "dc-meta" }, `${f.minutes} MIN BLOCK`)),
        h("div", { class: "dc-focus-live" },
          h("div", { class: "dc-clock" }, fmtClock(focusLeft())),
          h("div", { class: "dc-focus-what" }, verb ? h("span", { class: "dc-kind" }, verb.toUpperCase()) : null, h("span", {}, trimTitle(what, 90)))),
        h("div", { class: "dc-actions" },
          h("button", { type: "button", class: "dc-btn ghost", onclick: togglePause }, f.pausedLeft != null ? "Resume" : "Pause"),
          h("button", { type: "button", class: "dc-btn ghost", onclick: () => stopFocus("stop") }, "Stop"),
          h("button", { type: "button", class: "dc-btn", onclick: () => stopFocus("done") }, "Done, tick it off")));
      return;
    }
    const cands = focusCandidates();
    if (!cands.length) {
      focusEl.replaceChildren(h("header", { class: "dc-sec-head" }, h("span", {}, "NEXT FOCUS BLOCK"), h("span", { class: "dc-meta" }, "PLAN CLEAR")),
        h("p", { class: "dc-empty" }, st.plan ? "Nothing left on today's plan for this topic. Ask me for a quiz instead." : "No study plan yet. Set an exam date and I'll build one."));
      return;
    }
    const item = cands[st.focusPick % cands.length];
    const { verb, what } = splitTitle(item.title);
    const minutes = clamp(Number(item.estMinutes) || 25, 5, 90);
    const sameWeek = weekOfTopic(st.topic)?.weekNum === item.weekNum;
    focusEl.replaceChildren(
      h("header", { class: "dc-sec-head" }, h("span", {}, sameWeek ? "NEXT BLOCK · THIS TOPIC" : "NEXT BLOCK · TODAY"),
        h("span", { class: "dc-meta" }, `${KIND[item.kind] || String(item.kind || "TASK").toUpperCase()} · P${item.priority ?? "–"}`)),
      h("button", {
        type: "button", class: "dc-focus-item", title: "Show this block's topic across the desk",
        onclick: () => {
          const t = topicsList().find((x) => x.name === item.weekTitle) || topicsList()[(item.weekNum || 1) - 1];
          if (t) bus.emit("context", { courseId: st.courseId, topicId: t.id, topicName: t.name, weekIndex: weeks().findIndex((w) => w.weekNum === item.weekNum), source: "coach" });
        }
      }, verb ? h("span", { class: "dc-kind" }, verb.toUpperCase()) : null, h("span", { class: "dc-focus-title" }, trimTitle(what, 96))),
      h("div", { class: "dc-actions" },
        h("button", { type: "button", class: "dc-btn primary", onclick: () => startFocus(item) }, h("span", { class: "dc-play" }), `Start ${minutes}-min focus`),
        cands.length > 1 ? h("button", { type: "button", class: "dc-btn ghost", title: "Show another block", onclick: () => { st.focusPick++; renderFocus(); } }, `Other · ${(st.focusPick % cands.length) + 1}/${cands.length}`) : null));
  }

  // ---------- nudges ----------
  function renderNudges() {
    const t = st.turn;
    const name = st.topic ? shortTopic(st.topic.name) : "this course";
    const prereqId = st.topic?.prerequisites?.[0];
    const prereq = prereqId ? topicsList().find((x) => x.id === prereqId) : null;
    let list;
    if (t?.mode === "explain") {
      list = ["Ask me the question you think I'd get wrong", `Let me restate ${name} in one sentence`, "What's still unclear in my explanation?"];
    } else if (t && /^hint_[12]$/.test(t.stage)) {
      list = ["I'm still stuck. Can I have the next hint?", "Is my last step on the right track?", "Why does this step matter here?"];
    } else if (t && (t.stage === "hint_3" || t.stage === "analogous_solo_check")) {
      list = ["Check my solo attempt on the paper", "Where exactly did my reasoning break?", `Give me one more twin problem on ${name}`];
    } else if (t?.stage === "completed") {
      list = [`Give me a harder variant on ${name}`, "Turn what I just solved into a flashcard", prereq ? `How does this connect to ${shortTopic(prereq.name)}?` : `Quiz me on ${name} like the exam would`];
    } else {
      const weak = st.model && st.model.basis !== "none" && st.model.stopAt < 0.6;
      list = [
        `Quiz me on ${name} like the exam would`,
        weak ? `What's the idea from ${name} I'll forget first?` : `Explain ${name} in two sentences, then test me`,
        prereq ? `How does ${name} build on ${shortTopic(prereq.name)}?` : `What should I know cold about ${name}?`
      ];
    }
    nudgeList.replaceChildren(...list.map((p) => h("button", {
      type: "button", class: "dc-nudge",
      onclick: () => { bus.emit("ask", { prompt: p, send: false, ref: null, topicId: st.topic?.id || null }); speak("It's in the composer. Edit it, then send when you're ready."); }
    }, h("span", { class: "dc-nudge-arrow" }, "→"), h("span", {}, p))));
  }

  // ---------- budget ring (hints used, around Hoo) ----------
  function renderBudget() {
    budget.replaceChildren();
    const t = st.turn;
    if (!t || t.mode === "explain") return;
    const max = Number(t.maxHints || st.config?.maxHints || 3);
    const used = clamp(Number(t.hintLevel) || 0, 0, max);
    const gap = 0.06;
    const arc = (Math.PI * 2) / (max + 3);
    for (let i = 0; i < max; i++) {
      const a0 = -Math.PI / 2 - (arc * max) / 2 + i * arc + gap;
      const a1 = a0 + arc - gap * 2;
      const p = (a) => `${(50 + Math.cos(a) * R0).toFixed(2)} ${(50 + Math.sin(a) * R0).toFixed(2)}`;
      budget.append(svg("path", { class: i < used ? "on" : "", d: `M${p(a0)} A${R0} ${R0} 0 0 1 ${p(a1)}` }));
    }
  }

  // ---------- topic header ----------
  function renderTopic(flash = false) {
    const t = st.topic;
    topicLabel.textContent = t ? shortTopic(t.name) : (ctx.courseTitle || "Your course");
    topicLabel.title = t ? `${t.name}: show it across the desk` : "";
    const m = masteryOf(t);
    const w = weekOfTopic(t);
    const tone = masteryTone(m?.score, { assessed: Boolean(m) });
    const toneCls = { strong: "em", review: "och", weak: "ver", unassessed: "none" }[tone];
    const ready = !m && w?.hasMastery && w.readinessPct != null ? Number(w.readinessPct) : null;
    const tone2 = ready != null ? { strong: "em", review: "och", weak: "ver", unassessed: "none" }[masteryTone(ready, { assessed: true })] : toneCls;
    masteryLine.title = m ? `Mastery from ${m.evidence || 0} graded answer${m.evidence === 1 ? "" : "s"}` : ready != null ? "Week readiness from the study plan" : "No graded evidence yet";
    masteryLine.replaceChildren(
      h("span", { class: `dc-led ${tone2}` }),
      h("span", {}, m ? `MASTERY ${Math.round((m.score <= 1 ? m.score * 100 : m.score))}%` : ready != null ? `READINESS ${ready}%` : "UNASSESSED"),
      w ? h("span", { class: "dc-dim" }, ` · WEEK ${w.weekNum}`) : null);
    if (flash) {
      topicLabel.classList.remove("dc-lit");
      void topicLabel.offsetWidth;
      topicLabel.classList.add("dc-lit");
    }
  }
  topicLabel.addEventListener("click", () => {
    if (st.topic) bus.emit("context", { courseId: st.courseId, topicId: st.topic.id, topicName: st.topic.name, weekIndex: weeks().indexOf(weekOfTopic(st.topic)), source: "coach" });
  });

  function contextLine() {
    const t = st.topic;
    const m = st.model;
    if (!t || !m) return "";
    const name = shortTopic(t.name);
    if (m.basis === "none") return `${name}. No memory trace yet, so start with the slides; your curve grows as you recall it.`;
    const s = Math.round(m.stopAt * 100);
    const p = Math.round(m.planAt * 100);
    const when = m.hasExam ? "on exam day" : "in a month";
    if (p - s < 6) return `${name}. You'd keep about ${s}% ${when}. That's solid; one quiz keeps it there.`;
    return `${name}. Stop now and you keep ${s}% ${when}; ${m.sessions} short review${m.sessions === 1 ? "" : "s"} lift it to ${p}%.`;
  }

  function renderAll({ animate = false } = {}) {
    renderTopic(animate);
    renderMemory(animate);
    renderLadder();
    renderBudget();
    renderSources();
    renderFocus();
    renderNudges();
    renderMood();
  }

  // ---------- bus ----------
  offs.push(bus.on("context", (c) => {
    if (!c || (c.courseId && st.courseId && c.courseId !== st.courseId)) return;
    st.context = c;
    if (!st.map) return; // load() resolves the stored context once data is in.
    const next = resolveTopic(c);
    const changed = next?.id !== st.topic?.id;
    if (c.source !== "coach") turnToward(c.source);
    if (!changed) { if (c.source !== "desk") { renderTopic(true); } return; }
    // React when the beam arrives (desk.js draws it ~2 frames + 90ms, travelling ~650ms).
    later(() => {
      if (!alive) return;
      st.topic = next;
      st.focusPick = 0;
      renderAll({ animate: true });
      if (!st.busy) speak(contextLine());
    }, c.source === "coach" || c.source === "desk" ? 0 : 420);
  }));
  offs.push(bus.on("tutor:busy", (d) => {
    st.busy = Boolean(d?.busy);
    renderMood(); queueAim();
    if (st.busy) speak(pick(["Let me check your slides first…", "Reading what you wrote, and your slides…", "Thinking about the smallest useful step…"]));
  }));
  offs.push(bus.on("tutor:turn", (t) => {
    if (!t) return;
    st.turn = { ...t, _at: Date.now() };
    st.busy = false;
    const ri = rungOf(t.stage);
    if (t.mode !== "explain" && ri >= 0) st.trail.push(ri);
    if (t.topicId && t.topicId !== st.topic?.id) {
      const nt = topicsList().find((x) => x.id === t.topicId);
      if (nt) { st.topic = nt; st.focusPick = 0; renderTopic(true); renderMemory(true); renderFocus(); }
    }
    renderLadder(); renderBudget(); renderSources(); renderNudges();
    if (t.stage === "completed") celebrate();
    renderMood();
    speak(turnLine(t));
    later(renderMood, 90100);
    if (t.mode !== "explain" && t.stage === "completed") refreshLight();
  }));
  offs.push(bus.on("focus", (f) => {
    // Another pane asked to stop (e.g. Esc on the desk): mirror it without re-emitting.
    if (f?.state === "stop" && f.reason === "external" && st.focus) { st.focus = null; saveFocus(); renderFocus(); renderMood(); paintTimer(); }
  }));

  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  function turnLine(t) {
    const max = Number(t.maxHints || st.config?.maxHints || 3);
    const name = st.topic ? shortTopic(st.topic.name) : "this";
    if (t.mode === "explain") {
      const u = Math.round(clamp(Number(t.understanding) || 0, 0, 1) * 100);
      const n = Array.isArray(t.covered) ? t.covered.length : 0;
      return (t.readyToFinish ?? t.progress?.readyToFinish) ? `I think I get it now: ${u}%. Finish when you're ready.` : `You've taught me ${n} idea${n === 1 ? "" : "s"}, I'm at ${u}%. Keep going: what happens next?`;
    }
    if (t.guardrail) return "I held back a full worked solution. You'll remember it far longer if the last step is yours.";
    switch (t.stage) {
      case "hint_1": return `Hint 1 of ${max}: just a nudge. Try the next line on the paper before asking again.`;
      case "hint_2": return `Hint 2 of ${max}: narrower now. You're closer than you think.`;
      case "hint_3": return `Last hint. I've shown you the step, not the answer; the finish is yours.`;
      case "analogous_solo_check": return "No hints left, so here's a twin problem. Solve it solo and the original will fall.";
      case "completed": return `That's it, and you got there yourself. ${name} just got a little more yours.`;
      case "out_of_scope": return `That's outside this course's slides. Want to bring it back to ${name}?`;
      default: return t.sources?.length ? `Here's the idea, straight from your slides. Tell me how it fits what you wrote.` : "Here's the idea behind it. Tell me how it connects to what you wrote.";
    }
  }

  // ---------- data ----------
  async function load() {
    const id = encodeURIComponent(st.courseId);
    const get = (p) => api(p).catch(() => null);
    const [plan, map, mastery, cards, docs, config] = await Promise.all([
      get(`/api/courses/${id}/study-plan`), get(`/api/courses/${id}/map`), get(`/api/courses/${id}/mastery`),
      get(`/api/courses/${id}/cards`), get(`/api/courses/${id}/slides`), get("/api/config")
    ]);
    if (!alive) return;
    st.plan = plan; st.map = map; st.mastery = mastery?.topics || []; st.cards = cards?.cards || []; st.docs = docs?.documents || []; st.config = config;
    try {
      const saved = JSON.parse(sessionStorage.getItem(FOCUS_KEY()) || "null");
      if (saved && (saved.pausedLeft != null || saved.endsAt > Date.now())) {
        st.focus = saved;
        tickFocus();
        if (saved.pausedLeft == null) bus.emit("focus", { state: "start", task: saved.title, minutes: saved.minutes, endsAt: saved.endsAt, itemId: saved.itemId, resumed: true });
      }
    } catch {
      // ignore
    }
    st.topic = resolveTopic(st.context);
    const lastTurn = bus.last("tutor:turn");
    if (lastTurn && !st.turn) { st.turn = { ...lastTurn, _at: lastTurn.ts || Date.now() }; const ri = rungOf(lastTurn.stage); if (ri >= 0) st.trail.push(ri); }
    el.classList.add("is-ready");
    renderAll({ animate: true });
    speak(st.focus ? `Welcome back. ${fmtClock(focusLeft())} left on your focus block.` : greeting());
  }
  function greeting() {
    const d = st.plan?.examDate ? daysUntil(st.plan.examDate) : null;
    const base = contextLine();
    if (d != null && st.topic) return `${d} days to the exam. ${base}`;
    return base || "I'm here. Write on the paper and I'll coach you, one rung at a time.";
  }
  async function refreshLight() {
    const id = encodeURIComponent(st.courseId);
    const [mastery, cards] = await Promise.all([api(`/api/courses/${id}/mastery`).catch(() => null), api(`/api/courses/${id}/cards`).catch(() => null)]);
    if (!alive) return;
    if (mastery) st.mastery = mastery.topics || [];
    if (cards) st.cards = cards.cards || [];
    renderTopic(); renderMemory(false);
  }
  const onVis = () => { if (document.visibilityState === "visible" && alive) refreshLight(); };
  document.addEventListener("visibilitychange", onVis);
  offs.push(() => document.removeEventListener("visibilitychange", onVis));

  // Initial skeleton so the wing is never empty while loading.
  renderMood();
  topicLabel.textContent = ctx.courseTitle || "Your course";
  lineVis.textContent = "";
  load();

  return {
    update(next = {}) {
      if (next.courseId && next.courseId !== st.courseId) {
        st.courseId = next.courseId;
        st.turn = null; st.trail = []; st.topic = null; thumbCache.clear();
        load();
      }
      Object.assign(ctx, next);
    },
    destroy() {
      alive = false;
      if (st.focus && st.focus.pausedLeft == null) bus.emit("focus", { state: "stop", reason: "unmount", task: st.focus.title, minutes: st.focus.minutes, itemId: st.focus.itemId });
      for (const off of offs) { try { off(); } catch { /* ignore */ } }
      for (const id of timers) clearTimeout(id);
      clearInterval(speakTimer); clearInterval(focusTick);
      if (raf) cancelAnimationFrame(raf);
      chart.removeEventListener("pointermove", onScrub);
      chart.removeEventListener("pointerleave", onLeave);
      el.replaceChildren();
      el.classList.remove("dc", "is-ready");
      el.removeAttribute("data-mood");
      el.removeAttribute("data-focus");
    }
  };
}

export default mountCoach;
