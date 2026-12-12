// Shared UI primitives for the "Luminous Swiss Instrument" surfaces: the element builder, SVG mastery rings,
// optical LEDs, keycaps, mastery colour logic (never "0% weak" for an unassessed topic), and the
// sessionStorage hand-off that carries context from one screen to the next (study plan -> whiteboard, etc.).
import { S } from "./strings.js";

// h("div", { class: "x", onclick }, child, "text"). null/undefined/false children are skipped.
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";
export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) if (c) el.append(c);
  return el;
}

// Mastery tone: "unassessed" (calm slate) when there is no evidence yet, never "weak".
export function masteryTone(score, { assessed = true } = {}) {
  if (!assessed || score == null || !Number.isFinite(Number(score))) return "unassessed";
  const pct = Number(score) <= 1 ? Number(score) * 100 : Number(score);
  if (pct >= 75) return "strong";
  if (pct >= 45) return "review";
  return "weak";
}

export const TONE_COLOR = {
  strong: "var(--emerald)",
  review: "var(--ochre)",
  weak: "var(--vermilion)",
  unassessed: "var(--slate)",
  cobalt: "var(--cobalt)"
};

// A radial progress ring: ring({ pct, size, stroke, tone, label, sub, inner }).
// inner: optional second (forecast) arc { pct, tone }. Unassessed rings are dashed.
export function ring({ pct = 0, size = 96, stroke = 8, tone = "cobalt", label = null, sub = null, inner = null, className = "" } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const unassessed = tone === "unassessed";
  const box = h("div", { class: `ring ${className} tone-${tone}`, style: `width:${size}px;height:${size}px` });
  const s = svg("svg", { viewBox: `0 0 ${size} ${size}`, width: size, height: size, "aria-hidden": "true" },
    svg("circle", { cx: size / 2, cy: size / 2, r, fill: "none", class: "ring-track", "stroke-width": stroke }),
    unassessed
      ? svg("circle", { cx: size / 2, cy: size / 2, r, fill: "none", class: "ring-dash", "stroke-width": stroke, "stroke-dasharray": "2 6" })
      : svg("circle", {
        cx: size / 2, cy: size / 2, r, fill: "none", class: "ring-arc", "stroke-width": stroke, "stroke-linecap": "round",
        "stroke-dasharray": `${(c * p) / 100} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})`, style: `stroke:${TONE_COLOR[tone] || tone}`
      }));
  if (inner) {
    const ir = r - stroke - 3;
    const ic = 2 * Math.PI * ir;
    const ip = Math.max(0, Math.min(100, Number(inner.pct) || 0));
    s.append(
      svg("circle", { cx: size / 2, cy: size / 2, r: ir, fill: "none", class: "ring-track inner", "stroke-width": 3 }),
      svg("circle", {
        cx: size / 2, cy: size / 2, r: ir, fill: "none", class: "ring-arc inner", "stroke-width": 3, "stroke-linecap": "round",
        "stroke-dasharray": `${(ic * ip) / 100} ${ic}`, transform: `rotate(-90 ${size / 2} ${size / 2})`, style: `stroke:${TONE_COLOR[inner.tone] || "var(--cobalt)"}`
      }));
  }
  box.append(s);
  if (label !== null || sub !== null) box.append(h("div", { class: "ring-center" }, label !== null ? h("strong", { class: "num" }, label) : null, sub ? h("span", {}, sub) : null));
  return box;
}

// 6px optical LED: led("emerald" | "cobalt" | "vermilion" | "ochre" | "slate", pulse?)
export const led = (tone = "emerald", pulse = false) => h("span", { class: `led led-${tone}${pulse ? " pulse" : ""}`, "aria-hidden": "true" });

export const kbd = (...keys) => h("span", { class: "kbd-group" }, keys.map((k) => h("kbd", {}, k)));

// Short micro-label in mono uppercase ("EXAM READINESS · FSRS-5").
export const eyebrow = (text) => h("span", { class: "eyebrow" }, text);

// Segmented control: segmented([{ value, label }], current, onChange)
export function segmented(options, current, onChange, { label = "", className = "" } = {}) {
  const wrap = h("div", { class: `segmented ${className}`, role: "tablist", "aria-label": label || null });
  const btns = options.map((o) => h("button", {
    type: "button", role: "tab", class: "seg", "aria-selected": String(o.value === current), "data-value": o.value,
    onclick: () => {
      for (const b of btns) b.setAttribute("aria-selected", String(b === btn(o.value)));
      onChange(o.value);
    }
  }, o.icon || null, o.label, o.badge != null ? h("span", { class: "seg-badge" }, o.badge) : null));
  const btn = (v) => btns.find((b) => b.dataset.value === v);
  wrap.append(...btns);
  wrap.setValue = (v) => { for (const b of btns) b.setAttribute("aria-selected", String(b.dataset.value === v)); };
  return wrap;
}

export function daysUntil(dateIso, now = Date.now()) {
  if (!dateIso) return null;
  const ts = Date.parse(dateIso);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.ceil((ts - now) / 86400000));
}

export function fmtDate(dateIso, opts = { day: "numeric", month: "short", year: "numeric" }) {
  const ts = Date.parse(dateIso);
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toLocaleDateString("en-GB", opts);
}

export function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
}

// FSRS-5 retrievability (same formula as lib/fsrs.js): R(t, S) = (1 + 19/81 * t / S)^-0.5.
export function retrievability(stabilityDays, elapsedDays) {
  if (!(stabilityDays > 0)) return null;
  return Math.pow(1 + (19 / 81) * Math.max(0, elapsedDays) / stabilityDays, -0.5);
}

// Exam-day recall forecast across cards that have been reviewed at least once.
export function recallForecast(cards, examDateIso, now = Date.now()) {
  const examTs = Date.parse(examDateIso || "");
  const target = Number.isFinite(examTs) ? examTs : now;
  const reviewed = (cards || []).filter((c) => c.stability > 0 && c.lastReviewAt);
  if (!reviewed.length) return null;
  const vals = reviewed.map((c) => retrievability(c.stability, (target - c.lastReviewAt) / 86400000)).filter((v) => v != null);
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

// ---------- context hand-off between screens ----------
const HANDOFF_KEY = "lt-handoff";

export function setHandoff(data) {
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ ...data, at: Date.now() }));
  } catch {
    // Storage blocked: the target screen simply opens without a pre-filled prompt.
  }
}

// Reads and clears the hand-off (ignored after 10 minutes).
export function takeHandoff() {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(HANDOFF_KEY);
    const v = JSON.parse(raw);
    return v && Date.now() - (v.at || 0) < 10 * 60 * 1000 ? v : null;
  } catch {
    return null;
  }
}

export function peekHandoff() {
  try {
    const v = JSON.parse(sessionStorage.getItem(HANDOFF_KEY) || "null");
    return v && Date.now() - (v.at || 0) < 10 * 60 * 1000 ? v : null;
  } catch {
    return null;
  }
}

// A small transient toast for non-whiteboard screens (the whiteboard has its own #toast).
let toastEl = null;
let toastTimer = 0;
export function flash(text, kind = "info") {
  if (!toastEl) {
    toastEl = h("div", { class: "lt-flash", role: "status", "aria-live": "polite" });
    document.body.append(toastEl);
  }
  clearTimeout(toastTimer);
  toastEl.textContent = text;
  toastEl.dataset.kind = kind;
  toastEl.classList.add("show");
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), kind === "error" ? 9000 : 3200);
}

// A "Saved ✓" micro-badge that fades out.
export function savedBadge() {
  const el = h("span", { class: "saved-badge", "aria-live": "polite" });
  el.show = (text = S.ui?.saved || "Saved") => {
    el.textContent = `${text} ✓`;
    el.classList.remove("show");
    void el.offsetWidth;
    el.classList.add("show");
  };
  return el;
}

// Opens the whiteboard of a course with a prefilled prompt (and optional Explain mode/topic).
// openWhiteboard comes from the course shell; when missing we fall back to the course notebooks tab.
export function launchWhiteboard({ courseId, prompt = "", mode = "ask", topicId = null, topicName = "", from = null, taskId = null, openWhiteboard = null, go = null }) {
  setHandoff({ courseId, prompt, mode, topicId, topicName, from, taskId });
  try {
    if (mode === "explain") sessionStorage.setItem("lemanthink-open-mode", "explain");
  } catch {
    // ignore
  }
  if (openWhiteboard) return openWhiteboard();
  if (go) return go(`#/c/${courseId}/notebooks`);
  location.hash = `#/c/${courseId}/notebooks`;
  return null;
}
