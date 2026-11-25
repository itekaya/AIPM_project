// Global "what is the backend doing" tray (bottom left, every screen). Polls GET /api/activity and shows one colored
// card per background job: waiting (grey), running (blue, with progress), paused for a rate limit (amber),
// finished (green), finished with problems (amber) or failed (red). New jobs slide in marked "Just started";
// finished ones say so and stay a few seconds (failures stay until dismissed). The Debug button shows a live badge.
import { accessHeaders } from "./access.js";

const POLL_MS = 2000;
const DONE_VISIBLE_MS = 12_000;
const FRESH_MS = 6_000;
const FIRST_POLL_RECENT_MS = 15_000;   // on page load, only show jobs that finished just now

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function duration(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${String(s % 60).padStart(2, "0")} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// openDetails(): called by "See details" on a failed job (opens the Debug panel on Activity).
export function startActivity({ toggle, openDetails }) {
  const tray = el("div", "act-tray");
  tray.setAttribute("role", "status");
  tray.setAttribute("aria-live", "polite");
  document.body.append(tray);

  const badge = el("span", "act-badge");
  badge.hidden = true;
  toggle.append(badge);

  const cards = new Map();    // job id -> element
  const seen = new Map();     // job id -> {status, firstSeen, endedAt}
  const dismissed = new Set();
  let firstPoll = true;
  let clockOffset = 0;
  let failures = 0;
  let timer = null;

  function flash(kind) {
    toggle.classList.remove("flash-ok", "flash-bad");
    void toggle.offsetWidth;   // restart the animation
    toggle.classList.add(kind);
    setTimeout(() => toggle.classList.remove(kind), 2500);
  }

  // The state the card should show now, or null to hide it.
  function view(job, now) {
    const s = seen.get(job.id);
    if (dismissed.has(job.id)) return null;
    if (job.status === "queued") return "queued";
    if (job.status === "running") return job.paused ? "paused" : "running";
    if (job.status === "failed") return "failed";
    if (job.status === "done") {
      if (now - s.endedAt > DONE_VISIBLE_MS) return null;
      return job.failed ? "warn" : "done";
    }
    return null;
  }

  function build(job) {
    const card = el("div", "act-card");
    const icon = el("div", "act-icon");
    const body = el("div", "act-body");
    const title = el("div", "act-title");
    const where = el("a", "act-where");
    const stage = el("div", "act-stage");
    const bar = el("div", "act-bar");
    bar.append(el("span"));
    const doing = el("div", "act-doing");
    const extra = el("div", "act-extra");
    const details = el("button", "act-link", "See details");
    details.type = "button";
    details.addEventListener("click", openDetails);
    const x = el("button", "act-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", "Dismiss");
    x.addEventListener("click", () => {
      dismissed.add(job.id);
      card.remove();
      cards.delete(job.id);
    });
    body.append(title, where, stage, bar, doing, extra, details);
    card.append(icon, body, x);
    card._p = { icon, title, where, stage, bar, doing, extra, details };
    return card;
  }

  function paint(card, job, state, now) {
    const p = card._p;
    const s = seen.get(job.id);
    const fresh = state !== "done" && state !== "warn" && state !== "failed" && now - s.firstSeen < FRESH_MS && !s.initial;
    card.className = `act-card ${state}${fresh ? " fresh" : ""}`;
    p.icon.textContent = { queued: "…", running: "", paused: "⏸", done: "✓", warn: "!", failed: "✗" }[state];
    p.title.replaceChildren(el("span", "", job.title), job.subject ? el("strong", "", ` “${job.subject}”`) : "", fresh ? el("em", "act-tag", "Just started") : "");
    p.where.hidden = !job.courseTitle;
    if (job.courseTitle) {
      p.where.textContent = `in course “${job.courseTitle}”`;
      p.where.href = `#/c/${job.courseId}`;
    }

    const total = job.total || 0;
    const pct = total ? Math.min(100, Math.round((job.done / total) * 100)) : 0;
    p.bar.hidden = !(state === "running" || state === "paused") || !total;
    p.bar.firstChild.style.width = `${pct}%`;

    if (state === "queued") p.stage.textContent = "Waiting for its turn (another job is running).";
    else if (state === "paused") p.stage.textContent = `Paused: waiting for an API rate limit to clear (resumes about ${clock(job.paused - clockOffset)}).`;
    else if (state === "running") {
      const step = job.steps ? `Step ${job.step || 1} of ${job.steps}: ` : "";
      p.stage.textContent = `${step}${job.stageLabel}`;
    } else if (state === "done") p.stage.textContent = `Finished in ${duration(job.updatedAt - job.createdAt)}.`;
    else if (state === "warn") p.stage.textContent = `Finished in ${duration(job.updatedAt - job.createdAt)}, but ${job.failed} of ${total} steps failed.`;
    else p.stage.textContent = `Failed: ${job.error || "unknown error"}`;

    p.doing.hidden = !(state === "running" && job.doing?.length);
    p.doing.textContent = job.doing?.length ? `Now: ${job.doing.join(" · ")}` : "";
    p.extra.hidden = !(state === "running" && total);
    p.extra.textContent = total ? `${job.done} of ${total} steps done${job.failed ? `, ${job.failed} failed` : ""}` : "";
    p.details.hidden = !(state === "failed" || state === "warn");
  }

  function apply(jobs, now) {
    let active = 0;
    let announced = null;
    for (const job of jobs) {
      const prev = seen.get(job.id);
      if (!prev) {
        // On page load, jobs that finished long ago are history, not news.
        const old = job.status === "done" || job.status === "failed" ? now - job.updatedAt > FIRST_POLL_RECENT_MS : false;
        seen.set(job.id, { status: job.status, firstSeen: now, endedAt: job.status === "done" || job.status === "failed" ? job.updatedAt : 0, initial: firstPoll });
        if (old && firstPoll) dismissed.add(job.id);
      } else if (prev.status !== job.status) {
        if (job.status === "done" || job.status === "failed") {
          prev.endedAt = now;
          announced = job.status === "failed" || job.failed ? "flash-bad" : announced || "flash-ok";
        }
        prev.status = job.status;
      }
      if (job.status === "queued" || job.status === "running") active++;
    }

    // A job that was active and vanished from the list was cancelled or deleted: say so once.
    const present = new Set(jobs.map((j) => j.id));
    for (const [id, card] of cards) {
      const s = seen.get(id);
      if (!present.has(id) && s && (s.status === "queued" || s.status === "running")) {
        s.status = "stopped";
        card.className = "act-card stopped";
        card._p.icon.textContent = "■";
        card._p.stage.textContent = "Stopped.";
        card._p.bar.hidden = true;
        card._p.doing.hidden = true;
        card._p.extra.hidden = true;
        setTimeout(() => {
          card.remove();
          cards.delete(id);
        }, 6000);
      }
    }

    for (const job of jobs) {
      const state = view(job, now);
      let card = cards.get(job.id);
      if (!state) {
        card?.remove();
        cards.delete(job.id);
        continue;
      }
      if (!card) {
        card = build(job);
        cards.set(job.id, card);
        tray.prepend(card);
      }
      paint(card, job, state, now);
    }

    badge.hidden = active === 0;
    badge.textContent = String(active);
    toggle.classList.toggle("busy", active > 0);
    if (announced && !firstPoll) flash(announced);
    firstPoll = false;
  }

  async function poll() {
    clearTimeout(timer);
    if (!document.hidden) {
      try {
        const res = await fetch("/api/activity", { cache: "no-store", headers: accessHeaders() });
        if (res.ok) {
          const data = await res.json();
          failures = 0;
          clockOffset = data.now - Date.now();
          apply(data.jobs, data.now);
        } else if (res.status !== 401) failures++;
      } catch {
        failures++;
      }
    }
    timer = setTimeout(poll, Math.min(POLL_MS * (1 + failures), 15_000));
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) poll();
  });
  poll();
}
