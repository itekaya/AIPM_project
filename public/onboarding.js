// First-run welcome (no courses yet) and the dismissible "Getting started" checklist of a course.
import { api } from "./api.js";
import { S } from "./strings.js";

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// Shown in place of an empty course list. onCreate opens the new-course form.
export function renderWelcome(onCreate) {
  return h("section", { class: "welcome" },
    h("h2", {}, S.onboarding.welcomeTitle(S.appName)),
    h("p", { class: "welcome-pitch" }, S.onboarding.pitch),
    h("ol", { class: "welcome-steps" }, S.onboarding.steps.map((s) => h("li", {}, s))),
    h("button", { type: "button", class: "btn primary", onclick: onCreate }, S.onboarding.createFirst));
}

const dismissedKey = (courseId) => `tutor-checklist-dismissed-${courseId}`;
const isDismissed = (courseId) => {
  try {
    return localStorage.getItem(dismissedKey(courseId)) === "1";
  } catch {
    return false;
  }
};

// The checklist items tick from /api/courses/:id/progress. `firstPageId` is where "Ask the tutor" leads.
export function renderChecklist(courseId, { firstPageId = null } = {}) {
  const root = h("section", { class: "checklist", hidden: true });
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
    const items = [
      [p.documents >= 1, S.onboarding.items.upload, null],
      [p.hasMap, S.onboarding.items.map, null],
      [p.turns >= 1, S.onboarding.items.ask, firstPageId ? `#/p/${firstPageId}` : null],
      [p.explainSessions >= 1, S.onboarding.items.explain, firstPageId ? `#/p/${firstPageId}` : null],
      [p.gradedAttempts >= 1, S.onboarding.items.quiz, null],
      [p.cardReviews >= 1, S.onboarding.items.cards, null]
    ];
    if (items.every((i) => i[0])) {
      root.hidden = true;
      return;
    }
    root.hidden = false;
    root.replaceChildren(
      h("div", { class: "checklist-head" },
        h("strong", {}, S.onboarding.title),
        h("button", {
          type: "button", class: "btn small", onclick: () => {
            try {
              localStorage.setItem(dismissedKey(courseId), "1");
            } catch { /* storage blocked: it comes back next time */ }
            root.hidden = true;
          }
        }, S.onboarding.dismiss)),
      h("ul", {}, items.map(([done, label, href]) => h("li", { class: done ? "done" : "" },
        h("span", { class: "check", "aria-hidden": "true" }, done ? "✓" : "○"), " ",
        href && !done ? h("a", { href }, label) : label))));
    timer = setTimeout(refresh, 5000);
  }
  queueMicrotask(refresh);
  return root;
}
