// Activity sub-tab of the Debug panel (top right, every screen): what the backend is doing right now (jobs), what went wrong (with a plain hint) and a
// live log of requests, model calls and background jobs, from GET /api/debug.
import { api } from "./api.js";
import { errorHint } from "./errors.js";
import { classify } from "./logFormat.js";

const POLL_MS = 1500;
const MAX_LINES = 1000;
const GROUPS = [
  ["http", "Requests", false],
  ["llm", "Model calls", true],
  ["jobs", "Background jobs", true],
  ["other", "Everything else", true]
];

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const groupOf = (scope) => (scope === "http" || scope === "llm" || scope === "jobs" ? scope : "other");
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour12: false });
const ago = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

const JOB_NAMES = {
  ingest_document: "Reading a document",
  pair_exercises: "Pairing exercises with solutions",
  consolidate_course: "Building the course map",
  exam_generate: "Generating a mock exam",
  exam_grade: "Grading an exam",
  cards_generate: "Creating flashcards"
};

// courseId limits the job list to one course; null shows every job.
export function renderDebug(courseId = null) {
  const root = h("section", { class: "debug" });
  const now = h("div", { class: "debug-box" });
  const problems = h("div", { class: "debug-box" });
  const log = h("div", { class: "debug-log", tabindex: "0", role: "log", "aria-live": "off" });
  const enabled = new Map(GROUPS.map(([g, , on]) => [g, on]));
  const lines = [];   // {id, at, level, scope, text}
  let after = 0;
  let paused = false;
  let timer = null;
  let failures = 0;
  const status = h("span", { class: "card-sub" });

  // Same wording, icons and colors as the server terminal (public/logFormat.js).
  const lineEl = (e) => {
    const c = classify(e);
    return h("div", { class: `log-line ${e.level}${c.gap ? " gap" : ""}${enabled.get(groupOf(e.scope)) ? "" : " off"}`, "data-group": groupOf(e.scope) },
      h("span", { class: "log-time" }, clock(e.at)),
      h("span", { class: `log-scope scope-${groupOf(e.scope)}` }, e.scope.toUpperCase()),
      h("span", { class: `log-icon tone-${c.tone}` }, c.icon),
      h("span", { class: "log-text" }, c.segments.map((s) => (s.tone ? h("span", { class: `tone-${s.tone}` }, s.text) : s.text))));
  };

  function appendEvents(events) {
    if (!events.length) return;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    for (const e of events) {
      lines.push(e);
      log.append(lineEl(e));
    }
    while (lines.length > MAX_LINES) {
      lines.shift();
      log.firstChild?.remove();
    }
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  function drawNow(jobs, inFlight) {
    const active = jobs.filter((j) => j.status === "queued" || j.status === "running");
    now.replaceChildren(
      h("h3", {}, "Right now"),
      active.length ? h("ul", {}, active.map((j) => h("li", {},
        h("strong", {}, JOB_NAMES[j.kind] || j.kind), ": ",
        j.status === "queued" ? "waiting in the queue" : `${j.stage || "starting"}, ${j.done}/${j.total} tasks done${j.failed ? `, ${j.failed} failed` : ""}`,
        j.paused ? ` (paused until ${clock(j.paused)}, waiting for a rate limit)` : ""))) : h("p", { class: "view-note" }, "Nothing is running in the background."),
      h("p", { class: "card-sub" }, `Tasks running now: ${inFlight}`));
  }

  function drawProblems(jobs, failedCalls) {
    const items = [];
    for (const j of jobs) {
      if (j.stale) continue;   // from an earlier server run, or fixed by a later successful job
      if (j.status === "failed") items.push({ title: `${JOB_NAMES[j.kind] || j.kind} failed (${ago(j.updatedAt)})`, detail: j.error });
      else if (j.failed) items.push({ title: `${JOB_NAMES[j.kind] || j.kind}: ${j.failed} of ${j.total} tasks failed (${ago(j.updatedAt)})`, detail: j.taskErrors?.find((t) => t.status === "failed")?.error || j.taskErrors?.[0]?.error });
    }
    for (const c of failedCalls) items.push({ title: `${c.n}x model call failed: ${c.feature} (${c.role}), last ${ago(c.at)}`, detail: c.error });
    problems.replaceChildren(
      h("h3", {}, "Problems right now"),
      items.length ? h("ul", {}, items.map((it) => h("li", { class: "problem" },
        h("strong", {}, it.title),
        it.detail ? h("code", {}, it.detail) : null,
        errorHint(it.detail) ? h("p", { class: "problem-hint" }, "What to do: ", errorHint(it.detail)) : null))) : h("p", { class: "view-note" }, "No problems."));
  }

  async function poll() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    if (root.getClientRects().length === 0 || paused) {   // panel closed or paused: check again later
      timer = setTimeout(poll, POLL_MS * 2);
      return;
    }
    try {
      const d = await api(`/api/debug?${courseId ? `courseId=${encodeURIComponent(courseId)}&` : ""}after=${after}`);
      failures = 0;
      status.textContent = `Live, updated ${clock(d.now)}`;
      if (d.lastId < after) {   // the server restarted: its event ids start again
        after = 0;
        lines.length = 0;
        log.replaceChildren();
        return poll();
      }
      after = d.lastId;
      drawNow(d.jobs, d.inFlight);
      drawProblems(d.jobs, d.failedCalls);
      appendEvents(d.events);
    } catch (e) {
      failures++;
      status.textContent = e.status === 404
        ? "The running server does not have the debug feature yet: it was started before it was added. Stop it (Ctrl+C in its terminal) and run npm start again, then reload this page."
        : `Cannot reach the server (${e.message})`;
    }
    timer = setTimeout(poll, Math.min(POLL_MS * (1 + failures), 10_000));
  }

  const filters = GROUPS.map(([g, label]) => h("label", { class: "debug-filter" },
    h("input", {
      type: "checkbox", checked: enabled.get(g), onchange: (e) => {
        enabled.set(g, e.target.checked);
        for (const el of log.querySelectorAll(`[data-group="${g}"]`)) el.classList.toggle("off", !e.target.checked);
      }
    }), " ", label));
  const pauseBtn = h("button", { type: "button", class: "btn small", onclick: () => {
    paused = !paused;
    pauseBtn.textContent = paused ? "Resume" : "Pause";
    if (!paused) poll();
  } }, "Pause");
  const clearBtn = h("button", { type: "button", class: "btn small", onclick: async () => {
    lines.length = 0;
    log.replaceChildren();
    await api("/api/debug/clear", { method: "POST" }).catch(() => {});
  } }, "Clear");
  const copyBtn = h("button", { type: "button", class: "btn small", onclick: () => {
    const text = lines.filter((e) => enabled.get(groupOf(e.scope))).map((e) => `${clock(e.at)} [${e.scope}] ${e.text}`).join("\n");
    navigator.clipboard?.writeText(text);
  } }, "Copy log");

  root.append(
    now, problems,
    h("div", { class: "debug-box" },
      h("div", { class: "panel-head" }, h("h3", {}, "Live log (backend)"), h("div", { class: "debug-tools" }, filters, pauseBtn, clearBtn, copyBtn)),
      status, log));
  setTimeout(poll, 0);
  return root;
}
