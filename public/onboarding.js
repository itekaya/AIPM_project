// First-run welcome (no courses yet) and the "Set up your course" guide of a course view.
import { api } from "./api.js";
import { S } from "./strings.js";
import { profHooSvg } from "./brand.js";

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;   // conditional children: cond ? el : null
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Shown in place of an empty course list. onSyncMoodle launches 1-click Moodle sync; onCreate opens the new-course form.
export function renderWelcome(onCreate, onSyncMoodle = null) {
  return h("section", { class: "welcome" },
    h("div", { class: "welcome-hero" },
      profHooSvg(56),
      h("div", { class: "welcome-hero-copy" },
        h("h2", {}, S.onboarding.welcomeTitle(S.appName)),
        h("p", { class: "welcome-coach-line" }, "“Let's turn your EPFL Moodle weeks into a calm, exam-ready plan.”"),
        h("p", { class: "welcome-pitch" }, S.onboarding.pitch))),
    h("ol", { class: "welcome-steps" }, S.onboarding.steps.map((s) => h("li", {}, s))),
    h("div", { class: "welcome-actions" },
      onSyncMoodle ? h("button", { type: "button", class: "btn primary", onclick: onSyncMoodle }, "⚡ ", S.onboarding.syncFirst) : null,
      h("button", { type: "button", class: onSyncMoodle ? "btn" : "btn primary", onclick: onCreate }, S.onboarding.createFirst),
      h("a", { class: "btn ghost", href: "/moodle-demo.html" }, S.openMoodleDemo)));
}

const dismissedKey = (courseId) => `tutor-setup-dismissed-${courseId}`;
const isDismissed = (courseId) => {
  try {
    return localStorage.getItem(dismissedKey(courseId)) === "1";
  } catch {
    return false;
  }
};

const ACTIVE_POLL_MS = 4000;
const IDLE_POLL_MS = 20000;

// "Set up your course": three steps (material -> course map -> whiteboard), shown above the course tabs until the
// course already has Moodle weeks, uploaded documents, a course map, or a tutor turn — or the student hides it.
export function renderSetup(courseId, { goTab, openWhiteboard }) {
  const root = h("section", { class: "setup", hidden: true });
  if (isDismissed(courseId)) return root;
  let timer = null;

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    let p;
    try {
      p = await api(`/api/courses/${courseId}/progress`);
    } catch {
      return;
    }
    if (p.turns >= 1 || p.documents >= 1 || (p.moodleWeeks ?? 0) >= 1 || p.hasMap) {
      root.hidden = true;
      return;
    }
    // Also hide if Moodle weeks / study plan already exist even when backend progress omits moodleWeeks.
    try {
      const sp = await api(`/api/courses/${courseId}/study-plan`);
      if (Array.isArray(sp?.weeks) && sp.weeks.length > 0) {
        root.hidden = true;
        return;
      }
    } catch {
      // No study plan yet; show onboarding guide.
    }
    if (!root.isConnected) return;

    const T = S.setup;
    const steps = [
      { done: p.documents >= 1, title: T.materialTitle, text: T.materialText, cta: T.materialCta, run: () => goTab("materials") },
      { done: p.hasMap, title: T.mapTitle, text: p.documents >= 1 && !p.hasMap ? T.mapWaiting : T.mapText, cta: p.hasMap ? T.mapCta : null, run: () => goTab("map") },
      { done: false, title: T.writeTitle, text: T.writeText, cta: T.writeCta, run: openWhiteboard }
    ];
    const current = steps.findIndex((x) => !x.done);
    root.hidden = false;
    root.replaceChildren(
      h("div", { class: "setup-head" },
        h("strong", {}, T.title),
        h("button", {
          type: "button", class: "btn small", onclick: () => {
            try {
              localStorage.setItem(dismissedKey(courseId), "1");
            } catch { /* storage blocked: it comes back next time */ }
            root.hidden = true;
            clearTimeout(timer);
          }
        }, T.hide)),
      h("ol", { class: "setup-steps" }, steps.map((x, i) => h("li", { class: x.done ? "done" : i === current ? "current" : "" },
        h("span", { class: "setup-num", "aria-hidden": "true" }, x.done ? "✓" : String(i + 1)),
        h("div", { class: "setup-body" },
          h("strong", {}, x.title),
          h("p", {}, x.text),
          x.cta && (i === current || x.done) ? h("button", { type: "button", class: `btn small${i === current ? " primary" : ""}`, onclick: x.run }, x.cta) : null,
          i === 0 && current === 0 ? h("button", { type: "button", class: "btn small link", onclick: openWhiteboard }, T.skip) : null)))));

    let hasActiveJobs = Number(p.activeJobs || 0) > 0;
    if (!hasActiveJobs) {
      const jobsRes = await api(`/api/courses/${courseId}/jobs?active=1`).catch(() => ({ jobs: [] }));
      hasActiveJobs = Array.isArray(jobsRes?.jobs) && jobsRes.jobs.length > 0;
    }
    if (!root.isConnected || root.hidden) return;
    timer = setTimeout(refresh, hasActiveJobs ? ACTIVE_POLL_MS : IDLE_POLL_MS);
  }
  setTimeout(refresh, 0);   // after the caller has attached the section
  return root;
}
