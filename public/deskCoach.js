// Spatial Desk, right wing: Prof Hoo, a living coach beside the student's paper.
// Three tiers: (a) Hoo himself, his voice, the slides he just cited and what you could say back;
// (b) one instrument: the Socratic staircase stacked on the FSRS memory curve (stop-now vs follow-the-plan,
// exam day marked) that morphs whenever the context topic changes; (c) a sticky focus dock whose ring button
// drains in step with the timer ring around Hoo. Everything reacts to the desk bus; nothing is static.
import { h, svg, daysUntil, fmtDate } from "./ui.js";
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
const ease = (k) => 1 - Math.pow(1 - k, 4);

const RUNGS = [
  { stage: "concept", label: "IDEA" },
  { stage: "hint_1", label: "HINT 1" },
  { stage: "hint_2", label: "HINT 2" },
  { stage: "hint_3", label: "HINT 3" },
  { stage: "analogous_solo_check", label: "SOLO" },
  { stage: "completed", label: "SOLVED" }
];
const KIND = { exam: "MOCK EXAM", exercise: "PRACTICE", explain: "EXPLAIN-BACK", reading: "SLIDES", cards: "CARDS", flashcards: "CARDS", review: "REVIEW" };
const SOURCE_SIDE = { rail: -1, atlas: -0.6, reader: -0.6, practice: -0.6, stage: -0.6, canvas: -0.5, desk: 0, coach: 0 };

const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const shortTopic = (name = "") => String(name).replace(/^(module|week|chapter|unit)\s*\d+\s*[:.\-–]\s*/i, "").trim() || String(name);
const pctTxt = (v) => `${Math.round(clamp(v, 0, 1) * 100)}%`;
const trimTitle = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > n * 0.5 ? cut.slice(0, sp) : cut).replace(/[,:;–—-]+$/, "")}…`;
};
function splitTitle(title) {
  const m = String(title || "").match(/^([^:]{3,40}):\s*(.+)$/);
  return m ? { verb: m[1], what: m[2] } : { verb: "", what: String(title || "") };
}
const fmtClock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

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
      svg("path", { class: "dc-shade", d: "M42 32.5 V36 A8 8 0 0 1 34 44 H14 A8 8 0 0 1 6 36 V32.5 Q24 38.5 42 32.5 Z" }),
      svg("path", { class: "dc-brow dc-brow-l", d: "M11.5 17.6 L22 18.6" }),
      svg("path", { class: "dc-brow dc-brow-r", d: "M26 18.6 L36.5 17.6" }),
      eye(17.25), eye(30.75),
      svg("path", { class: "dc-beak", d: "M21.6 35.2 H26.4 L24 39.2 Z" })));
}

// ---------- memory model ----------
// Per-card FSRS timeline: "stop" = no more reviews; "plan" = learn/review today if due, then each time R hits 90%.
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
const GRID = 168;
// Fixed time grid so two topics' curves can be tweened point by point.
function memoryModel({ cards, mastery, now, examTs }) {
  const hasExam = Number.isFinite(examTs) && examTs > now;
  const span = hasExam ? Math.max(examTs - now, 3 * DAY) : 30 * DAY;
  const end = now + span * 1.1;
  let basis = "cards";
  let deck = cards;
  if (!deck.length) {
    if (mastery > 0) {
      // Graded evidence but no flashcards: model the topic as one memory trace at that strength today.
      basis = "mastery";
      const t0 = mastery >= 0.999 ? 0 : intervalAt(W[2], mastery);
      deck = [{ stability: W[2], difficulty: 5, lastReviewAt: now - t0 * DAY, dueAt: now - t0 * DAY + W[2] * DAY }];
    } else {
      basis = "none";
      deck = [{ stability: 0, lastReviewAt: null }];
    }
  }
  const lines = cardTimelines(deck, now, end);
  const avg = (key, t) => lines.reduce((a, l) => a + rAt(l[key], t), 0) / lines.length;
  const stop = [];
  const plan = [];
  for (let i = 0; i <= GRID; i++) {
    const t = now + ((end - now) * i) / GRID;
    stop.push(avg("stop", t));
    plan.push(avg("plan", t));
  }
  const reviewTimes = [...new Set(lines.flatMap((l) => l.reviews).map((r) => Math.round(r / 3600000) * 3600000))].sort((a, b) => a - b);
  const sessions = new Set(reviewTimes.map((r) => Math.floor((r - now) / DAY))).size;
  const at = hasExam ? examTs : now + 30 * DAY;
  return { basis, hasExam, now, end, at, stop, plan, reviewTimes, sessions, stopAt: avg("stop", at), planAt: avg("plan", at), stopNow: avg("stop", now + 1), cardCount: cards.length };
}

// ---------- the coach ----------
export function mountCoach(el, ctx = {}) {
  // A re-mount on the same element must never leave a second live instance listening to the bus.
  if (typeof el.__dcDestroy === "function") el.__dcDestroy();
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
    turn: null,
    trail: [],
    busy: false,
    typing: false,
    mood: "idle",
    celebrateUntil: 0,
    look: null,
    model: null,
    shown: null,
    focus: null,
    focusPick: 0,
    scrubbing: false
  };

  el.classList.add("dc");
  const root = h("div", { class: "dc-root" });

  // ===== (a) HERO: Hoo, his voice, what he cited, what you could say back =====
  const owl = buildOwl();
  const R0 = 46;
  const C0 = 2 * Math.PI * R0;
  const timerArc = svg("circle", { class: "dc-ring-timer", cx: 50, cy: 50, r: R0, "stroke-dasharray": `0 ${C0}`, transform: "rotate(-90 50 50)" });
  const budget = svg("g", { class: "dc-ring-budget" });
  const orbit = svg("g", { class: "dc-ring-orbit" },
    svg("circle", { cx: 50, cy: 4, r: 2.4 }), svg("circle", { cx: 50, cy: 96, r: 1.7 }), svg("circle", { cx: 4, cy: 50, r: 1.3 }));
  const sparks = svg("g", { class: "dc-sparks" },
    Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return svg("line", { x1: 50 + Math.cos(a) * 41, y1: 50 + Math.sin(a) * 41, x2: 50 + Math.cos(a) * 50, y2: 50 + Math.sin(a) * 50, class: ["c", "e", "w"][i % 3] });
    }));
  const ring = svg("svg", { class: "dc-ring", viewBox: "0 0 100 100", "aria-hidden": "true" },
    svg("circle", { class: "dc-ring-track", cx: 50, cy: 50, r: R0 }), svg("circle", { class: "dc-ring-arc", cx: 50, cy: 50, r: R0 }), budget, timerArc, orbit, sparks);
  const avatar = h("div", { class: "dc-avatar" }, h("div", { class: "dc-halo" }), ring, owl);
  const moodLed = h("span", { class: "dc-led dc-mood-led" });
  const moodLabel = h("span", { class: "dc-mood-label" }, "WATCHING");
  const topicLabel = h("button", { type: "button", class: "dc-topic", "data-ctx-anchor": "", title: "Show this topic across the desk" }, ctx.courseTitle || "Your course");
  const masteryLine = h("div", { class: "dc-mastery" });
  const lineVis = h("p", { class: "dc-line", "aria-hidden": "true" });
  const lineSr = h("p", { class: "dc-sr", role: "status", "aria-live": "polite" });
  const cited = h("div", { class: "dc-cited", hidden: true });
  const nudgeList = h("div", { class: "dc-nudges", role: "group", "aria-label": "Things to say to Prof Hoo (fills the composer)" });
  const presence = h("section", { class: "dc-presence", "data-mood": "idle" },
    h("div", { class: "dc-presence-row" }, avatar,
      h("div", { class: "dc-id" },
        h("div", { class: "dc-eyebrow" }, moodLed, h("span", {}, "PROF HOO"), h("span", { class: "dc-dot" }, "·"), moodLabel),
        topicLabel, masteryLine)),
    lineVis, lineSr, cited, nudgeList);

  // ===== (b) INSTRUMENT: staircase over memory curve, one shared x-margin =====
  const ladderEyebrow = h("span", {}, "SOCRATIC LADDER");
  const ladderMeta = h("span", { class: "dc-meta" });
  const ladderSvg = svg("svg", { class: "dc-stairs", viewBox: "0 0 288 40", preserveAspectRatio: "none", "aria-hidden": "true" });
  const ladderLabels = h("div", { class: "dc-stair-labels" }, RUNGS.map((r) => h("span", {}, r.label)));
  const stairsWrap = h("div", { class: "dc-stairs-wrap" }, ladderSvg, ladderLabels);
  const feynman = h("div", { class: "dc-feynman", hidden: true });
  const ladder = h("div", { class: "dc-block dc-ladder" }, h("header", { class: "dc-sec-head" }, ladderEyebrow, ladderMeta), stairsWrap, feynman);

  const memMeta = h("span", { class: "dc-meta" });
  const chart = svg("svg", { class: "dc-chart", viewBox: "0 0 288 100", role: "img" });
  const memRead = h("div", { class: "dc-readout" });
  const memory = h("div", { class: "dc-block dc-memory" }, h("header", { class: "dc-sec-head" }, h("span", {}, "MEMORY → EXAM"), memMeta), h("div", { class: "dc-chart-wrap" }, chart), memRead);
  const instrument = h("section", { class: "dc-instrument" }, ladder, memory);

  // ===== (c) DOCK =====
  const dock = h("section", { class: "dc-dock" });

  // ===== collapsed strip (64px wing) =====
  const miniDots = h("div", { class: "dc-mini-dots" }, RUNGS.map(() => h("i")));
  const miniRecall = h("div", { class: "dc-mini-recall" });
  const miniTimer = h("div", { class: "dc-mini-timer" });
  const mini = h("div", { class: "dc-mini" }, miniDots, miniRecall, miniTimer);

  const main = h("div", { class: "dc-main" }, presence, instrument);
  root.append(main, dock, mini);
  el.replaceChildren(root);

  // ---------- data helpers ----------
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
    if (!t && st.topic) return st.topic;
    if (!t && st.turn?.topicId) t = ts.find((x) => x.id === st.turn.topicId);
    if (!t) {
      const f = (st.plan?.todayFocus || []).find((i) => !i.completed);
      if (f) t = ts.find((x) => x.name === f.weekTitle) || ts[(f.weekNum || 1) - 1];
    }
    return t || ts[0];
  }
  // Same source of truth as the Atlas medallions: /mastery with evidence, else unassessed.
  const masteryOf = (t) => {
    if (!t) return null;
    const m = st.mastery.find((x) => x.topicId === t.id || x.topicName === t.name);
    if (!m || !(Number(m.evidence) > 0) || m.score == null) return null;
    const s = Number(m.score);
    return { score: s <= 1 ? s : s / 100, evidence: Number(m.evidence) };
  };
  const toneOf = (r) => (r == null ? "none" : r >= 0.75 ? "em" : r >= 0.45 ? "och" : "ver");

  // ---------- voice (Newsreader italic is how Hoo speaks) ----------
  let speakTimer = 0;
  let lastLine = "";
  function speak(text) {
    if (!text || text === lastLine) return;
    lastLine = text;
    lineSr.textContent = text;
    clearInterval(speakTimer);
    if (reduceMotion()) { lineVis.textContent = text; return; }
    let i = 0;
    const span = h("span");
    const cursor = h("span", { class: "dc-cursor" });
    lineVis.replaceChildren(span, cursor);
    speakTimer = setInterval(() => {
      i = Math.min(text.length, i + 3);
      span.textContent = text.slice(0, i);
      if (i >= text.length) { clearInterval(speakTimer); cursor.remove(); }
    }, 16);
  }

  // ---------- mood ----------
  const MOOD_LABEL = { idle: "WATCHING", listening: "LISTENING", thinking: "THINKING", hinting: "HINTING", celebrating: "PROUD", guarding: "GUARDING", focus: "FOCUS", offtopic: "OFF-TOPIC", teaching: "EXPLAINING" };
  function computeMood() {
    if (st.busy) return "thinking";
    if (Date.now() < st.celebrateUntil) return "celebrating";
    if (st.typing) return "listening";
    if (st.focus && st.focus.pausedLeft == null) return "focus";
    const t = st.turn;
    if (t && Date.now() - (t._at || 0) < 90000) {
      if (t.guardrail) return "guarding";
      if (t.stage === "out_of_scope") return "offtopic";
      if (t.mode === "explain") return "teaching";
      if (/^hint_|analogous/.test(t.stage || "")) return "hinting";
    }
    return "idle";
  }
  function renderMood() {
    const m = computeMood();
    st.mood = m;
    presence.dataset.mood = m;
    el.dataset.mood = m;
    moodLabel.textContent = MOOD_LABEL[m] || "WATCHING";
  }

  // ---------- pupils follow the student's pointer / caret ----------
  let ptr = null;
  let raf = 0;
  function aimPupils() {
    raf = 0;
    if (!alive) return;
    const box = owl.getBoundingClientRect();
    if (!box.width) return;
    const scale = box.width / 48;
    let target = null;
    if (st.look && Date.now() < st.look.until) target = st.look;
    else if (st.mood === "thinking") target = { dx: -1.2, dy: -2.6, rel: true };
    owl.querySelectorAll(".dc-pupil").forEach((p, i) => {
      let dx = 0;
      let dy = 0;
      if (target?.rel) { dx = target.dx; dy = target.dy; }
      else {
        const pt = target || ptr;
        if (pt) {
          const vx = pt.x - (box.left + (i ? 30.75 : 17.25) * scale);
          const vy = pt.y - (box.top + 27 * scale);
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

  function turnToward(source) {
    const side = SOURCE_SIDE[source] ?? -0.5;
    if (!side) return;
    owl.style.setProperty("--turn", `${side * 9}deg`);
    st.look = { dx: side * 3, dy: 0.2, rel: true, until: Date.now() + 1100 };
    blink();
    queueAim();
    later(() => { owl.style.setProperty("--turn", "0deg"); queueAim(); }, 1100);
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

  // Listening: the student is writing in the composer or any field on the desk.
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
  const rungOf = (stage) => RUNGS.findIndex((r) => r.stage === stage);
  function renderLadder() {
    const t = st.turn;
    const explain = t?.mode === "explain";
    ladderEyebrow.textContent = explain ? "FEYNMAN METER" : "SOCRATIC LADDER";
    feynman.hidden = !explain;
    stairsWrap.hidden = explain;
    if (explain) { renderFeynman(t); return; }
    const maxHints = Number(t?.maxHints || st.config?.maxHints || 3);
    const cur = t ? rungOf(t.stage) : -1;
    const used = t ? clamp(Number(t.hintLevel) || 0, 0, maxHints) : 0;
    ladderMeta.textContent = !t ? `${maxHints} HINTS READY`
      : t.stage === "out_of_scope" ? "OFF-TOPIC"
        : t.stage === "completed" ? `SOLVED · ${used}/${maxHints} USED`
          : `${maxHints - used}/${maxHints} HINTS LEFT`;
    ladderSvg.replaceChildren();
    const stepW = 288 / RUNGS.length;
    const yOf = (i) => 34 - i * 5.6;
    const visited = new Set(st.trail);
    RUNGS.forEach((r, i) => {
      const x = i * stepW;
      const y = yOf(i);
      const lit = cur >= 0 && i <= cur;
      const cls = `dc-step${lit ? " lit" : ""}${i === cur ? " cur" : ""}${visited.has(i) && !lit ? " seen" : ""}${i === RUNGS.length - 1 ? " top" : ""}`;
      ladderSvg.append(svg("path", { class: cls, d: `M${x + 1} ${i ? yOf(i - 1) : 40} V${y} H${x + stepW - 3}`, "vector-effect": "non-scaling-stroke" }));
    });
    if (st.trail.length > 1) {
      const pts = st.trail.slice(-8).map((ri, k, arr) => `${(ri * stepW + stepW / 2 + (k - arr.length / 2) * 1.6).toFixed(1)},${(yOf(ri) - 4).toFixed(1)}`).join(" ");
      ladderSvg.prepend(svg("polyline", { class: "dc-trail", points: pts, "vector-effect": "non-scaling-stroke" }));
    }
    [...ladderLabels.children].forEach((s, i) => {
      s.className = cur >= 0 && i <= cur ? (i === cur ? "cur" : "lit") : "";
      if (i === cur) s.replaceChildren(h("i", { class: `dc-bead${RUNGS[i].stage === "completed" ? " won" : ""}` }), RUNGS[i].label);
      else s.textContent = RUNGS[i].label;
    });
    [...miniDots.children].forEach((d, i) => { d.className = cur >= 0 && i <= cur ? (i === cur ? "cur" : "lit") : ""; });
    ladder.title = !t ? "Prof Hoo climbs one rung per hint: idea, 3 hints, a solo twin problem, solved." : "";
  }
  function renderFeynman(t) {
    const u = clamp(Number(t.understanding) || 0, 0, 1);
    const covered = Array.isArray(t.covered) ? t.covered : [];
    const gaps = Number(t.openGapsCount ?? t.progress?.openGapsCount);
    const errs = Number(t.openErrorsCount ?? t.progress?.openErrorsCount);
    const ready = t.readyToFinish ?? t.progress?.readyToFinish;
    ladderMeta.textContent = ready ? "READY TO FINISH" : `UNDERSTANDING ${Math.round(u * 100)}%`;
    feynman.replaceChildren(
      h("div", { class: "dc-fey-bar" }, Array.from({ length: 20 }, (_, i) => h("i", { class: i < Math.round(u * 20) ? "on" : "" }))),
      h("div", { class: "dc-fey-row" },
        h("span", { class: "dc-fey-covered" }, covered.length ? covered.slice(0, 3).join(" · ") + (covered.length > 3 ? ` +${covered.length - 3}` : "") : "Nothing covered yet"),
        h("span", { class: "dc-fey-flags" },
          Number.isFinite(gaps) ? h("span", {}, h("span", { class: `dc-led ${gaps ? "och" : "em"}` }), `${gaps} GAP${gaps === 1 ? "" : "S"}`) : null,
          Number.isFinite(errs) && errs ? h("span", {}, h("span", { class: "dc-led ver" }), `${errs} FIX`) : null)));
    [...miniDots.children].forEach((d, i) => { d.className = i < Math.round(u * 6) ? "lit" : ""; });
  }

  // ---------- cited slides as mini sheets (only right after a turn) ----------
  const docById = (id) => st.docs.find((d) => d.id === id);
  const thumbCache = new Map();
  async function attachThumb(btn, documentId, page) {
    try {
      if (!thumbCache.has(documentId)) thumbCache.set(documentId, api(`/api/courses/${encodeURIComponent(st.courseId)}/slides?documentId=${encodeURIComponent(documentId)}`).then((r) => r.pages || []).catch(() => []));
      const p = (await thumbCache.get(documentId)).find((x) => x.page === page);
      if (!p?.imageUrl || !alive) return;
      const paper = btn.querySelector(".dc-sheet-paper");
      paper.classList.add("has-img");
      paper.append(h("img", { src: p.imageUrl, alt: "", loading: "lazy", draggable: "false" }));
    } catch {
      // The typeset sheet stays.
    }
  }
  function sheet({ documentId, page, title, label }) {
    const doc = docById(documentId);
    const docTitle = doc?.title || title || "Course material";
    const pg = Number(page) || 1;
    const detail = { documentId, page: pg, title: title || docTitle };
    const b = h("button", {
      type: "button", class: "dc-sheet", title: `Open ${docTitle}, page ${pg}, in the Reader`,
      onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); bus.emit("open-doc", { ...detail, fromRect: { x: r.left, y: r.top, w: r.width, h: r.height } }); }
    },
    h("span", { class: "dc-sheet-paper" },
      h("span", { class: "dc-sheet-kicker" }, `${label} · P.${pg}`),
      h("span", { class: "dc-sheet-title" }, title && title !== docTitle ? title : shortTopic(docTitle)),
      h("span", { class: "dc-sheet-doc" }, shortTopic(docTitle))));
    if (doc?.hasPages) attachThumb(b, documentId, pg);
    return b;
  }
  let citedKey = "";
  function syncCitedFreshness() {
    const t = st.turn;
    const stale = Boolean(t && t.topicId && st.topic && t.topicId !== st.topic.id);
    cited.classList.toggle("is-stale", stale);
  }
  function renderCited() {
    const t = st.turn;
    const list = t && Array.isArray(t.sources) ? t.sources.slice(0, 3) : [];
    const key = list.map((s) => `${s.documentId}:${s.page}`).join("|") + (t?._at || "");
    if (key === citedKey) { syncCitedFreshness(); return; }
    citedKey = key;
    cited.hidden = !list.length;
    if (!list.length) { cited.replaceChildren(); return; }
    cited.replaceChildren(...list.map((s, i) => sheet({ ...s, label: s.label || `S${i + 1}` })));
    syncCitedFreshness();
  }

  // ---------- memory instrument: built once, morphed on every topic change ----------
  const X0 = 22;
  const X1 = 286;
  const Y0 = 6;
  const Y1 = 80;
  const yOfR = (r) => Y1 - clamp(r, 0, 1) * (Y1 - Y0);
  const xOfI = (i) => X0 + (i / GRID) * (X1 - X0);
  const gChrome = svg("g");
  const gTicks = svg("g", { class: "dc-ticks" });
  const stopPath = svg("path", { class: "dc-curve dc-stop" });
  const planPath = svg("path", { class: "dc-curve dc-plan" });
  const ptStop = svg("circle", { class: "dc-pt dc-pt-stop", r: 2.6 });
  const ptPlan = svg("circle", { class: "dc-pt dc-pt-plan", r: 2.6 });
  const nowDot = svg("circle", { class: "dc-now", cx: X0, r: 3 });
  const scrubLine = svg("line", { class: "dc-scrub", y1: Y0 - 4, y2: Y1, visibility: "hidden" });
  chart.append(svg("defs", {}, svg("filter", { id: "dcGlow", x: "-20%", y: "-40%", width: "140%", height: "180%" },
    svg("feGaussianBlur", { stdDeviation: "2", result: "b" }), svg("feMerge", {}, svg("feMergeNode", { in: "b" }), svg("feMergeNode", { in: "SourceGraphic" })))),
  gChrome, gTicks, stopPath, planPath, ptStop, ptPlan, nowDot, scrubLine);
  const text = (attrs, s) => { const n = svg("text", attrs); n.append(document.createTextNode(s)); return n; };
  let chromeKey = "";
  function buildChrome(m) {
    const key = `${m.hasExam}:${m.at}:${Math.floor(m.now / DAY)}`;
    if (key === chromeKey) return;
    chromeKey = key;
    const xOfT = (ts) => X0 + ((ts - m.now) / (m.end - m.now)) * (X1 - X0);
    gChrome.replaceChildren(
      svg("line", { class: "dc-grid", x1: X0, x2: X1, y1: yOfR(0), y2: yOfR(0) }),
      svg("line", { class: "dc-grid", x1: X0, x2: X1, y1: yOfR(0.5), y2: yOfR(0.5) }),
      svg("line", { class: "dc-grid dc-target", x1: X0, x2: X1, y1: yOfR(0.9), y2: yOfR(0.9) }),
      text({ class: "dc-axis", x: X0 - 5, y: yOfR(0) + 2.5, "text-anchor": "end" }, "0"),
      text({ class: "dc-axis", x: X0 - 5, y: yOfR(0.5) + 2.5, "text-anchor": "end" }, "50"),
      text({ class: "dc-axis dc-axis-t", x: X0 - 5, y: yOfR(0.9) + 2.5, "text-anchor": "end" }, "90"),
      text({ class: "dc-axis", x: X0, y: Y1 + 16, "text-anchor": "start" }, "NOW"),
      ...(m.hasExam ? [
        svg("line", { class: "dc-exam", x1: xOfT(m.at), x2: xOfT(m.at), y1: Y0 - 4, y2: Y1 + 7 }),
        text({ class: "dc-axis dc-exam-t", x: Math.min(xOfT(m.at), X1 - 24), y: Y1 + 16, "text-anchor": "middle" }, `EXAM ${fmtDate(st.plan.examDate, { day: "numeric", month: "short" }).toUpperCase()}`)
      ] : [text({ class: "dc-axis", x: X1, y: Y1 + 16, "text-anchor": "end" }, "+30 D")]));
  }
  function drawFrame(f, m) {
    const pathOf = (arr) => arr.map((r, i) => `${i ? "L" : "M"}${xOfI(i).toFixed(1)} ${yOfR(r).toFixed(1)}`).join(" ");
    stopPath.setAttribute("d", pathOf(f.stop));
    planPath.setAttribute("d", pathOf(f.plan));
    nowDot.setAttribute("cy", yOfR(f.stopNow).toFixed(1));
    if (m.hasExam) {
      const ex = X0 + ((m.at - m.now) / (m.end - m.now)) * (X1 - X0);
      ptStop.setAttribute("cx", ex); ptStop.setAttribute("cy", yOfR(f.stopAt).toFixed(1));
      ptPlan.setAttribute("cx", ex); ptPlan.setAttribute("cy", yOfR(f.planAt).toFixed(1));
    }
    ptStop.style.display = ptPlan.style.display = m.hasExam ? "" : "none";
    if (!st.scrubbing) paintReadout(f.stopAt, f.planAt, null);
    miniRecall.textContent = m.basis === "none" ? "—" : `${Math.round(f.stopAt * 100)}`;
    miniRecall.dataset.tone = m.basis === "none" ? "none" : toneOf(f.stopAt);
  }
  let morphRaf = 0;
  function morphTo(m, animate) {
    cancelAnimationFrame(morphRaf);
    const from = st.shown;
    const target = { stop: m.stop, plan: m.plan, stopAt: m.stopAt, planAt: m.planAt, stopNow: m.stopNow };
    stopPath.classList.toggle("none", m.basis === "none");
    if (!from || !animate || reduceMotion()) {
      st.shown = target;
      drawFrame(target, m);
      if (!from && animate && !reduceMotion()) {
        chart.classList.remove("dc-draw");
        void chart.getBoundingClientRect();
        chart.classList.add("dc-draw");
      }
      return;
    }
    const t0 = performance.now();
    const lerp = (a, b, k) => a + (b - a) * k;
    const step = (now) => {
      const k = ease(Math.min(1, (now - t0) / 650));
      const f = {
        stop: target.stop.map((v, i) => lerp(from.stop[i] ?? v, v, k)),
        plan: target.plan.map((v, i) => lerp(from.plan[i] ?? v, v, k)),
        stopAt: lerp(from.stopAt, target.stopAt, k), planAt: lerp(from.planAt, target.planAt, k), stopNow: lerp(from.stopNow, target.stopNow, k)
      };
      st.shown = f;
      drawFrame(f, m);
      if (k < 1 && alive) morphRaf = requestAnimationFrame(step);
      else st.shown = target;
    };
    morphRaf = requestAnimationFrame(step);
  }
  function renderMemory(animate = false) {
    const t = st.topic;
    const now = Date.now();
    const examTs = st.plan?.examDate ? Date.parse(`${st.plan.examDate}T09:00:00`) : NaN;
    const cards = t ? st.cards.filter((c) => c.topicId === t.id && !c.suspended) : [];
    const m = memoryModel({ cards, mastery: masteryOf(t)?.score || 0, now, examTs });
    st.model = m;
    buildChrome(m);
    const xOfT = (ts) => X0 + ((ts - m.now) / (m.end - m.now)) * (X1 - X0);
    gTicks.replaceChildren(...m.reviewTimes.filter((r) => r >= m.now - 1000 && r <= m.end).map((r) => {
      const x = xOfT(Math.max(r, m.now));
      return svg("line", { class: "dc-tick", x1: x, x2: x, y1: Y1 + 2, y2: Y1 + 7 });
    }));
    gTicks.classList.remove("dc-fade-in");
    void gTicks.getBoundingClientRect();
    gTicks.classList.add("dc-fade-in");
    morphTo(m, animate);
    const daysLeft = m.hasExam ? daysUntil(st.plan.examDate) : null;
    const dl = daysLeft != null ? ` · ${daysLeft} D` : "";
    memMeta.textContent = m.basis === "cards" ? `FSRS-5 · ${cards.length} CARD${cards.length === 1 ? "" : "S"}${dl}` : m.basis === "mastery" ? `FROM MASTERY${dl}` : `NO TRACE YET${dl}`;
    memMeta.title = m.basis === "mastery" ? "No flashcards for this topic yet: modelled from graded mastery with FSRS-5 default stability." : m.basis === "none" ? "No graded answers or reviewed cards for this topic yet." : "Average FSRS-5 retrievability over this topic's cards (unlearned cards count as 0).";
    chart.setAttribute("aria-label", `Forgetting curve for ${t?.name || "this course"}: exam-day recall ${pctTxt(m.stopAt)} if you stop now, ${pctTxt(m.planAt)} with ${m.sessions} short reviews.`);
  }
  const legendStop = h("span", {});
  const legendPlan = h("span", {});
  const readWhen = h("div", { class: "dc-read-when" });
  const bigStop = h("span", { class: "dc-big" });
  const bigPlan = h("span", { class: "dc-big em" });
  memRead.append(readWhen, h("div", { class: "dc-read-row" }, bigStop, h("span", { class: "dc-read-arrow" }, "→"), bigPlan),
    h("div", { class: "dc-read-legend" }, legendStop, legendPlan));
  function paintReadout(sv, pv, scrubT) {
    const m = st.model;
    if (!m) return;
    const none = m.basis === "none";
    readWhen.textContent = scrubT != null ? fmtDate(new Date(scrubT).toISOString(), { day: "numeric", month: "short" }).toUpperCase() : m.hasExam ? "ON EXAM DAY" : "IN 30 DAYS";
    bigStop.textContent = pctTxt(sv);
    bigStop.className = `dc-big ${none ? "none" : toneOf(sv)}`;
    bigPlan.textContent = pctTxt(pv);
    legendStop.replaceChildren(h("i", { class: "k stop" }), none ? "not learned yet" : "if you stop now");
    legendPlan.replaceChildren(h("i", { class: "k plan" }), `with ${m.sessions} short review${m.sessions === 1 ? "" : "s"}`);
  }
  const onScrub = (e) => {
    const m = st.model;
    const f = st.shown;
    if (!m || !f) return;
    const box = chart.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 288;
    if (x < X0 || x > X1) { onLeave(); return; }
    const i = Math.round(((x - X0) / (X1 - X0)) * GRID);
    st.scrubbing = true;
    scrubLine.setAttribute("x1", x); scrubLine.setAttribute("x2", x); scrubLine.setAttribute("visibility", "visible");
    paintReadout(f.stop[i], f.plan[i], m.now + (i / GRID) * (m.end - m.now));
  };
  const onLeave = () => { st.scrubbing = false; scrubLine.setAttribute("visibility", "hidden"); if (st.shown) paintReadout(st.shown.stopAt, st.shown.planAt, null); };
  chart.addEventListener("pointermove", onScrub);
  chart.addEventListener("pointerleave", onLeave);

  // ---------- focus dock ----------
  const FOCUS_KEY = () => `lt-coach-focus:${st.courseId}`;
  const focusLeft = () => (st.focus ? (st.focus.pausedLeft ?? Math.max(0, st.focus.endsAt - Date.now())) : 0);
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
  let emittingFocus = false;
  function emitFocus(detail) {
    emittingFocus = true;
    try { bus.emit("focus", detail); } finally { emittingFocus = false; }
  }
  function startFocus(item) {
    const minutes = clamp(Number(item.estMinutes) || 25, 5, 90);
    st.focus = { itemId: item.id, title: item.title, minutes, endsAt: Date.now() + minutes * 60000, pausedLeft: null, weekNum: item.weekNum, kind: item.kind };
    saveFocus();
    emitFocus({ state: "start", task: item.title, minutes, endsAt: st.focus.endsAt, itemId: item.id });
    const sub = trimTitle(splitTitle(item.title).what, 44).replace(/…$/, "");
    speak(`${minutes} minutes on ${sub}. I'll stay quiet unless you ask.`);
    tickFocus(); renderDock(); renderMood();
  }
  function stopFocus(reason = "stop") {
    if (!st.focus) return;
    const f = st.focus;
    st.focus = null;
    saveFocus();
    clearInterval(focusTick);
    emitFocus({ state: "stop", reason, task: f.title, minutes: f.minutes, itemId: f.itemId });
    if (reason === "done") {
      celebrate();
      if (!f.itemId) {
        lastLine = "";
        speak("Focus block done. Nice work.");
      } else {
        speak("Block done. Ticking it off your plan…");
        api(`/api/courses/${encodeURIComponent(st.courseId)}/study-plan/${encodeURIComponent(f.itemId)}`, { method: "PATCH", body: { completed: true } })
          .then(() => api(`/api/courses/${encodeURIComponent(st.courseId)}/study-plan`))
          .then((plan) => {
            if (!alive) return;
            st.plan = plan; st.focusPick = 0; renderDock();
            const nx = focusCandidates()[0];
            lastLine = "";
            speak(`Ticked off.${nx ? ` Next up: ${trimTitle(splitTitle(nx.title).what, 54)}.` : " That was the last block for today."}`);
          })
          .catch(() => { lastLine = ""; speak("Block done. I couldn't tick it off the plan just now; it's still on your list."); });
      }
    } else speak("Stopped. The block stays on your plan for later.");
    renderDock(); renderMood(); paintTimer();
  }
  function togglePause() {
    const f = st.focus;
    if (!f) return;
    if (f.pausedLeft != null) {
      f.endsAt = Date.now() + f.pausedLeft; f.pausedLeft = null;
      emitFocus({ state: "start", task: f.title, minutes: f.minutes, endsAt: f.endsAt, itemId: f.itemId, resumed: true });
    } else {
      f.pausedLeft = Math.max(0, f.endsAt - Date.now());
      emitFocus({ state: "stop", reason: "pause", task: f.title, minutes: f.minutes, itemId: f.itemId });
    }
    saveFocus(); renderDock(); renderMood(); paintTimer();
  }
  let focusTick = 0;
  function tickFocus() {
    clearInterval(focusTick);
    focusTick = setInterval(() => {
      if (!alive || !st.focus) { clearInterval(focusTick); return; }
      paintTimer();
      if (st.focus.pausedLeft == null && focusLeft() <= 0) stopFocus("done");
    }, 1000);
    paintTimer();
  }
  const dockRing = (frac, icon) => {
    const r = 19;
    const c = 2 * Math.PI * r;
    return h("span", { class: "dc-ringbtn-ring" },
      svg("svg", { viewBox: "0 0 44 44", "aria-hidden": "true" },
        svg("circle", { class: "trk", cx: 22, cy: 22, r }),
        svg("circle", { class: "arc", cx: 22, cy: 22, r, "stroke-dasharray": `${(c * frac).toFixed(2)} ${c}`, transform: "rotate(-90 22 22)" })),
      h("span", { class: `dc-ico ${icon}` }));
  };
  function paintTimer() {
    const f = st.focus;
    if (!f) {
      timerArc.setAttribute("stroke-dasharray", `0 ${C0}`);
      miniTimer.textContent = "";
      el.removeAttribute("data-focus");
      return;
    }
    const frac = focusLeft() / (f.minutes * 60000);
    timerArc.setAttribute("stroke-dasharray", `${(C0 * frac).toFixed(2)} ${C0}`);
    el.dataset.focus = f.pausedLeft != null ? "paused" : "on";
    const clock = dock.querySelector(".dc-clock");
    if (clock) clock.textContent = fmtClock(focusLeft());
    const arc = dock.querySelector(".dc-ringbtn-ring .arc");
    if (arc) arc.setAttribute("stroke-dasharray", `${(2 * Math.PI * 19 * frac).toFixed(2)} ${2 * Math.PI * 19}`);
    miniTimer.textContent = fmtClock(focusLeft());
  }
  function renderDock() {
    const f = st.focus;
    if (f) {
      const { verb, what } = splitTitle(f.title);
      const paused = f.pausedLeft != null;
      dock.replaceChildren(
        h("div", { class: "dc-dock-head" }, h("span", {}, paused ? "FOCUS · PAUSED" : "FOCUS SESSION"), h("span", { class: "dc-meta" }, `${f.minutes} MIN · ${KIND[f.kind] || "BLOCK"}`)),
        h("div", { class: "dc-dock-live" },
          h("button", { type: "button", class: "dc-ringbtn", "aria-label": paused ? "Resume focus" : "Pause focus", onclick: togglePause },
            dockRing(focusLeft() / (f.minutes * 60000), paused ? "play" : "pause")),
          h("div", { class: "dc-dock-text" }, h("div", { class: "dc-clock" }, fmtClock(focusLeft())), h("div", { class: "dc-dock-sub" }, trimTitle(what, 70)))),
        h("div", { class: "dc-actions" },
          h("button", { type: "button", class: "dc-btn ghost", onclick: () => stopFocus("stop") }, "Stop"),
          h("button", { type: "button", class: "dc-btn", onclick: () => stopFocus("done") }, h("span", { class: "dc-ico check" }), "Done, tick it off")));
      return;
    }
    const cands = focusCandidates();
    if (!cands.length) {
      dock.replaceChildren(h("div", { class: "dc-dock-head" }, h("span", {}, "NEXT BLOCK"), h("span", { class: "dc-meta" }, "PLAN CLEAR")),
        h("p", { class: "dc-empty" }, st.plan ? "Nothing left on today's plan here. Ask me for a quiz instead." : "No study plan yet. Set an exam date and I'll build one."));
      return;
    }
    const item = cands[st.focusPick % cands.length];
    const { verb, what } = splitTitle(item.title);
    const minutes = clamp(Number(item.estMinutes) || 25, 5, 90);
    const sameWeek = weekOfTopic(st.topic)?.weekNum === item.weekNum;
    dock.replaceChildren(
      h("div", { class: "dc-dock-head" }, h("span", {}, sameWeek ? "NEXT · THIS TOPIC" : "NEXT · TODAY"),
        h("span", { class: "dc-meta" }, `${KIND[item.kind] || verb.toUpperCase() || "TASK"} · ${minutes}M`)),
      h("button", {
        type: "button", class: "dc-dock-title", title: "Show this block's topic across the desk",
        onclick: () => {
          const t = topicsList().find((x) => x.name === item.weekTitle) || topicsList()[(item.weekNum || 1) - 1];
          if (t) bus.emit("context", { courseId: st.courseId, topicId: t.id, topicName: t.name, weekIndex: weeks().findIndex((w) => w.weekNum === item.weekNum), source: "coach" });
        }
      }, trimTitle(what, 84)),
      h("div", { class: "dc-actions" },
        h("button", { type: "button", class: "dc-ringbtn wide", onclick: () => startFocus(item) }, dockRing(1, "play"), h("span", {}, `Start ${minutes}-min focus`)),
        cands.length > 1 ? h("button", { type: "button", class: "dc-btn ghost dc-other", title: "Show another block", "aria-label": `Show another block (${(st.focusPick % cands.length) + 1} of ${cands.length})`, onclick: () => { st.focusPick++; renderDock(); } }, h("span", { class: "dc-ico cycle" }), `${(st.focusPick % cands.length) + 1}/${cands.length}`) : null));
  }

  // ---------- nudges (Hoo's suggested replies) ----------
  function renderNudges() {
    const t = st.turn;
    const name = st.topic ? shortTopic(st.topic.name) : "this course";
    const prereqId = st.topic?.prerequisites?.[0];
    const prereq = prereqId ? topicsList().find((x) => x.id === prereqId) : null;
    let list;
    if (t?.mode === "explain") list = ["Ask me the question you think I'd get wrong", "What's still unclear in my explanation?"];
    else if (t && /^hint_[12]$/.test(t.stage)) list = ["I'm still stuck. Can I have the next hint?", "Is my last step on the right track?"];
    else if (t && (t.stage === "hint_3" || t.stage === "analogous_solo_check")) list = ["Check my solo attempt on the paper", "Where exactly did my reasoning break?"];
    else if (t?.stage === "completed") list = [`Give me a harder variant on ${name}`, prereq ? `How does this connect to ${shortTopic(prereq.name)}?` : `Quiz me on ${name} like the exam would`];
    else {
      const weak = st.model && st.model.basis !== "none" && st.model.stopAt < 0.6;
      list = [
        `Quiz me on ${name} like the exam would`,
        st.model?.basis === "none" ? `Explain ${name} in two sentences, then test me` : weak ? `What's the idea from ${name} I'll forget first?` : prereq ? `How does ${name} build on ${shortTopic(prereq.name)}?` : `What should I know cold about ${name}?`
      ];
    }
    nudgeList.replaceChildren(...list.map((p) => h("button", {
      type: "button", class: "dc-nudge", title: "Puts this in the composer; edit, then send",
      onclick: () => { bus.emit("ask", { prompt: p, send: false, ref: null, topicId: st.topic?.id || null }); lastLine = ""; speak("It's in the composer. Edit it, then send when you're ready."); }
    }, h("span", { class: "dc-nudge-arrow" }, "→"), h("span", {}, p))));
  }

  // ---------- budget ring (hints used, around Hoo) ----------
  function renderBudget() {
    budget.replaceChildren();
    const t = st.turn;
    if (!t || t.mode === "explain") return;
    const max = Number(t.maxHints || st.config?.maxHints || 3);
    const used = clamp(Number(t.hintLevel) || 0, 0, max);
    const arc = (Math.PI * 2) / (max + 3);
    const p = (a) => `${(50 + Math.cos(a) * R0).toFixed(2)} ${(50 + Math.sin(a) * R0).toFixed(2)}`;
    for (let i = 0; i < max; i++) {
      const a0 = -Math.PI / 2 - (arc * max) / 2 + i * arc + 0.07;
      const a1 = a0 + arc - 0.14;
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
    masteryLine.title = m ? `Mastery from ${m.evidence} graded answer${m.evidence === 1 ? "" : "s"}` : "No graded answers for this topic yet";
    masteryLine.replaceChildren(
      h("span", { class: `dc-led ${m ? toneOf(m.score) : "none"}` }),
      h("span", {}, m ? `MASTERY ${Math.round(m.score * 100)}%` : "— UNASSESSED"),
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
    const when = m.hasExam ? "by exam day" : "in a month";
    if (m.basis === "none") return `${name}: no memory trace yet. Learn it now and ${m.sessions} short review${m.sessions === 1 ? "" : "s"} hold it at ${Math.round(m.planAt * 100)}% ${when}.`;
    const s = Math.round(m.stopAt * 100);
    const p = Math.round(m.planAt * 100);
    if (p - s < 6) return `${name}: you'd keep about ${s}% ${when}. Solid; one quiz keeps it there.`;
    return `${name}: stop now and you keep ${s}% ${when}. ${m.sessions} short review${m.sessions === 1 ? "" : "s"} lift it to ${p}%.`;
  }

  function renderAll({ animate = false } = {}) {
    renderTopic(animate);
    renderMemory(animate);
    renderLadder();
    renderBudget();
    renderCited();
    renderDock();
    renderNudges();
    renderMood();
  }

  // ---------- bus ----------
  offs.push(bus.on("context", (c) => {
    if (!c || (c.courseId && st.courseId && c.courseId !== st.courseId)) return;
    st.context = c;
    if (!st.map) return; // load() resolves the stored context once data is in.
    const next = resolveTopic(c);
    if (c.source !== "coach") turnToward(c.source);
    if (next?.id === st.topic?.id) { if (c.source !== "desk") renderTopic(true); return; }
    // React as the beam arrives; nothing blanks, the curves morph from the old topic to the new one.
    later(() => {
      if (!alive) return;
      st.topic = next;
      st.focusPick = 0;
      renderTopic(true);
      renderMemory(true);
      syncCitedFreshness();
      renderDock();
      renderNudges();
      if (!st.busy && !(st.focus && st.focus.pausedLeft == null)) speak(contextLine());
    }, c.source === "coach" || c.source === "desk" ? 0 : 380);
  }));
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  offs.push(bus.on("tutor:busy", (d) => {
    st.busy = Boolean(d?.busy);
    renderMood(); queueAim();
    if (st.busy) speak(pick(["Let me check your slides first…", "Reading what you wrote, and your slides…", "Looking for the smallest useful step…"]));
  }));
  offs.push(bus.on("tutor:turn", (t) => {
    if (!t) return;
    st.turn = { ...t, _at: Date.now() };
    st.busy = false;
    // The latest turn always wins: a guardrail right after a celebration ends the celebration.
    if (t.stage !== "completed" || t.guardrail) st.celebrateUntil = 0;
    const ri = rungOf(t.stage);
    if (t.mode !== "explain" && ri >= 0) st.trail.push(ri);
    if (t.topicId && t.topicId !== st.topic?.id) {
      const nt = topicsList().find((x) => x.id === t.topicId);
      if (nt) { st.topic = nt; st.focusPick = 0; renderTopic(true); renderMemory(true); renderDock(); }
    }
    renderLadder(); renderBudget(); renderCited(); renderNudges();
    if (t.stage === "completed" && !t.guardrail && t.mode !== "explain") celebrate();
    renderMood();
    lastLine = "";
    speak(turnLine(t));
    later(renderMood, 90100);
    if (t.stage === "completed") refreshLight();
  }));
  offs.push(bus.on("focus", (f) => {
    if (emittingFocus || !f) return;
    // External focus start/stop (e.g. desk plaque or devtools): mirror cleanly without re-emitting.
    if (f.state === "start") {
      const minutes = clamp(Number(f.minutes) || 25, 1, 180);
      const endsAt = Number(f.endsAt) > Date.now() ? Number(f.endsAt) : Date.now() + minutes * 60000;
      st.focus = { itemId: f.itemId || null, title: f.task || "Focus session", minutes, endsAt, pausedLeft: null, kind: f.kind || "review" };
      saveFocus();
      tickFocus(); renderDock(); renderMood();
      lastLine = "";
      speak(`${minutes} minutes on ${trimTitle(splitTitle(st.focus.title).what, 44).replace(/…$/, "")}. I'll stay quiet unless you ask.`);
    } else if (f.state === "stop" && st.focus) {
      st.focus = null; saveFocus(); clearInterval(focusTick); renderDock(); renderMood(); paintTimer();
    }
  }));

  function turnLine(t) {
    const max = Number(t.maxHints || st.config?.maxHints || 3);
    const name = st.topic ? shortTopic(st.topic.name) : "this";
    if (t.mode === "explain") {
      const u = Math.round(clamp(Number(t.understanding) || 0, 0, 1) * 100);
      const n = Array.isArray(t.covered) ? t.covered.length : 0;
      return (t.readyToFinish ?? t.progress?.readyToFinish) ? `I think I get it now, ${u}%. Finish when you're ready.` : `You've taught me ${n} idea${n === 1 ? "" : "s"}; I'm at ${u}%. Keep going: what happens next?`;
    }
    if (t.guardrail) return "I held back a full worked solution. You'll remember it far longer if the last step is yours.";
    switch (t.stage) {
      case "hint_1": return `Hint 1 of ${max}: just a nudge. Try the next line on the paper before asking again.`;
      case "hint_2": return `Hint 2 of ${max}: narrower now. You're closer than you think.`;
      case "hint_3": return "Last hint. I've shown you the step, not the answer; the finish is yours.";
      case "analogous_solo_check": return "No hints left, so here's a twin problem. Solve it solo and the original will fall.";
      case "completed": return `That's it, and you got there yourself. ${name} just got a little more yours.`;
      case "out_of_scope": return `That's outside this course's slides. Want to bring it back to ${name}?`;
      default: return t.sources?.length ? "Here's the idea, straight from your slides. Tell me how it fits what you wrote." : "Here's the idea behind it. Tell me how it connects to what you wrote.";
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
        if (saved.pausedLeft == null) emitFocus({ state: "start", task: saved.title, minutes: saved.minutes, endsAt: saved.endsAt, itemId: saved.itemId, resumed: true });
      } else if (saved) sessionStorage.removeItem(FOCUS_KEY());
    } catch {
      // ignore
    }
    st.topic = resolveTopic(st.context);
    const lastTurn = bus.last("tutor:turn");
    if (lastTurn && !st.turn) { st.turn = { ...lastTurn, _at: lastTurn.ts || Date.now() }; const ri = rungOf(lastTurn.stage); if (ri >= 0) st.trail.push(ri); }
    root.classList.add("is-ready");
    renderAll({ animate: true });
    speak(st.focus ? `Welcome back. ${fmtClock(focusLeft())} left on your focus block.` : greeting());
  }
  function greeting() {
    const d = st.plan?.examDate ? daysUntil(st.plan.examDate) : null;
    const base = contextLine();
    if (d != null && base) return `${d} days to the exam. ${base}`;
    return base || "I'm here. Write on the paper and I'll coach you, one rung at a time.";
  }
  async function refreshLight() {
    const id = encodeURIComponent(st.courseId);
    const [mastery, cards] = await Promise.all([api(`/api/courses/${id}/mastery`).catch(() => null), api(`/api/courses/${id}/cards`).catch(() => null)]);
    if (!alive) return;
    if (mastery) st.mastery = mastery.topics || [];
    if (cards) st.cards = cards.cards || [];
    renderTopic(); renderMemory(true);
  }
  const onVis = () => { if (document.visibilityState === "visible" && alive && st.map) refreshLight(); };
  document.addEventListener("visibilitychange", onVis);
  offs.push(() => document.removeEventListener("visibilitychange", onVis));

  renderMood();
  load();

  function destroy() {
    if (!alive) return;
    alive = false;
    if (el.__dcDestroy === destroy) delete el.__dcDestroy;
    if (st.focus && st.focus.pausedLeft == null) emitFocus({ state: "stop", reason: "unmount", task: st.focus.title, minutes: st.focus.minutes, itemId: st.focus.itemId });
    for (const off of offs) { try { off(); } catch { /* ignore */ } }
    for (const id of timers) clearTimeout(id);
    clearInterval(speakTimer); clearInterval(focusTick);
    cancelAnimationFrame(raf); cancelAnimationFrame(morphRaf);
    chart.removeEventListener("pointermove", onScrub);
    chart.removeEventListener("pointerleave", onLeave);
    el.replaceChildren();
    el.classList.remove("dc");
    el.removeAttribute("data-mood");
    el.removeAttribute("data-focus");
  }
  el.__dcDestroy = destroy;

  return {
    update(next = {}) {
      Object.assign(ctx, next);
      if (next.courseId && next.courseId !== st.courseId) {
        st.courseId = next.courseId;
        st.turn = null; st.trail = []; st.topic = null; st.shown = null; thumbCache.clear(); citedKey = "";
        load();
      }
    },
    destroy
  };
}

export default mountCoach;
