// "Needs attention" banner of the course view: documents or pages that could not be read, jobs that failed.
// Data from GET /api/courses/:id/problems; polls while the course view is on screen.
import { api } from "./api.js";
import { errorHint } from "./errors.js";

const ACTIVE_POLL_MS = 4000;
const IDLE_POLL_MS = 20000;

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

const ACTIONS = {
  retry_document: { label: "Try reading again", run: (courseId, a) => api(`/api/documents/${a.documentId}/retry`, { method: "POST" }) },
  rebuild_map: { label: "Rebuild the course map", run: (courseId) => api(`/api/courses/${courseId}/consolidate`, { method: "POST" }) }
};

export function renderProblems(courseId) {
  const root = h("section", { class: "problems", hidden: true, role: "alert" });
  let timer = null;
  let seen = "";

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    let active = false;
    try {
      const res = await api(`/api/courses/${courseId}/problems`);
      const problems = Array.isArray(res?.problems) ? res.problems : [];
      const stamp = JSON.stringify(problems);
      if (stamp !== seen) {
        seen = stamp;
        draw(problems);
      }
      if (problems.length > 0 || Number(res?.activeJobs || 0) > 0) {
        active = true;
      } else {
        const jobsRes = await api(`/api/courses/${courseId}/jobs?active=1`).catch(() => ({ jobs: [] }));
        active = Array.isArray(jobsRes?.jobs) && jobsRes.jobs.length > 0;
      }
    } catch {
      // The server being unreachable is shown by the views themselves; keep the last banner.
    }
    if (!root.isConnected) return;
    timer = setTimeout(refresh, active ? ACTIVE_POLL_MS : IDLE_POLL_MS);
  }

  function draw(problems) {
    root.hidden = problems.length === 0;
    root.replaceChildren(
      h("strong", { class: "problems-title" }, problems.length === 1 ? "1 thing needs your attention" : `${problems.length} things need your attention`),
      h("ul", {}, problems.map((p) => {
        const act = p.action && ACTIONS[p.action.type];
        const msg = h("span", { class: "card-sub", hidden: true });
        const hint = errorHint(p.detail);
        return h("li", {},
          h("div", { class: "problem-title" }, p.title),
          p.detail ? h("code", {}, p.detail) : null,
          hint ? h("p", { class: "problem-hint" }, "What to do: ", hint) : null,
          act ? h("button", {
            type: "button", class: "btn small", onclick: async (e) => {
              e.target.disabled = true;
              try {
                await act.run(courseId, p.action);
                seen = "";   // redraw on the next poll
                setTimeout(refresh, 800);
              } catch (err) {
                msg.textContent = err.message;
                msg.hidden = false;
                e.target.disabled = false;
              }
            }
          }, act.label) : null, msg);
      })));
  }

  setTimeout(refresh, 0);   // after the caller has attached the section
  return root;
}
