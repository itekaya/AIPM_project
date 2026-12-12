// Hash router and the two list views: all courses (#/) and one course with its notebooks and pages (#/c/<id>).
// The page view (#/p/<id>) is the canvas UI; the shell only shows or hides it and asks pageView to open a page.
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMaterials } from "./materials.js";
import { renderCourseMap } from "./courseMap.js";
import { renderExamsPanel, renderExam } from "./exams.js";
import { renderAttempt } from "./attempt.js";
import { renderCardsPanel } from "./cardsPanel.js";
import { renderWelcome, renderSetup } from "./onboarding.js";
import { renderProblems } from "./problems.js";
import { createBrandLockup, openMoodleSyncModal } from "./brand.js";
import { renderStudyPlan } from "./studyPlan.js";
import { renderTaDashboard } from "./taDashboard.js";
import { ring, segmented, kbd, led, eyebrow, daysUntil, masteryTone } from "./ui.js";

const LAST_PAGE_KEY = "tutor-last-page";
const LAST_PAGE_META_KEY = "tutor-last-page-meta";

// Tiny element builder: h("div", { class: "x", onclick }, child, "text").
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

function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
}

export function rememberPage(id, meta = null) {
  if (!id) return;
  try {
    localStorage.setItem(LAST_PAGE_KEY, id);
    if (meta && typeof meta === "object") {
      localStorage.setItem(LAST_PAGE_META_KEY, JSON.stringify({
        id,
        title: String(meta.title || "").trim(),
        courseTitle: String(meta.courseTitle || "").trim()
      }));
    } else {
      const existing = readLastPageMeta();
      if (!existing || existing.id !== id) {
        localStorage.setItem(LAST_PAGE_META_KEY, JSON.stringify({ id, title: "", courseTitle: "" }));
      }
    }
  } catch {
    // Storage can be blocked; the shell then starts on the course list.
  }
}

function readLastPageMeta() {
  try {
    const raw = localStorage.getItem(LAST_PAGE_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.id) return parsed;
    }
    const id = localStorage.getItem(LAST_PAGE_KEY) || "";
    if (!id) return null;
    if (id.startsWith("{")) {
      const parsed = JSON.parse(id);
      if (parsed && typeof parsed === "object" && parsed.id) return parsed;
    }
    return { id, title: "", courseTitle: "" };
  } catch {
    return null;
  }
}

function forgetPage() {
  try {
    localStorage.removeItem(LAST_PAGE_KEY);
    localStorage.removeItem(LAST_PAGE_META_KEY);
  } catch {
    // Ignore.
  }
}

// ---------- small shared widgets ----------

// An inline form with one text input; calls onSubmit(value) and removes itself on success.
function inlineForm({ placeholder, value = "", submitLabel, onSubmit, onCancel }) {
  const input = h("input", { class: "text-input", type: "text", maxlength: "120", placeholder, "aria-label": placeholder });
  input.value = value;
  const form = h(
    "form",
    {
      class: "inline-form",
      autocomplete: "off",
      onsubmit: async (e) => {
        e.preventDefault();
        const v = input.value.trim();
        if (!v) return;
        await onSubmit(v);
      }
    },
    input,
    h("button", { type: "submit", class: "btn primary" }, submitLabel),
    h("button", { type: "button", class: "btn", onclick: onCancel }, S.cancel)
  );
  setTimeout(() => {
    input.focus();
    input.select();
  }, 0);
  return form;
}

// The "..." button with a Rename / Delete menu. Delete asks for an inline confirmation.
function moreMenu({ onRename, onDelete, confirmText }) {
  const wrap = h("span", { class: "more" });
  const render = () => {
    wrap.replaceChildren();
    const menu = h("div", { class: "menu", hidden: true });
    const close = () => {
      menu.hidden = true;
      document.removeEventListener("pointerdown", outside, true);
    };
    const outside = (e) => {
      if (!wrap.contains(e.target)) close();
    };
    const btn = h("button", {
      type: "button",
      class: "icon-btn small",
      "aria-label": S.menu,
      "aria-haspopup": "menu",
      onclick: () => {
        menu.hidden = !menu.hidden;
        if (!menu.hidden) document.addEventListener("pointerdown", outside, true);
        else close();
      }
    }, "⋯");
    menu.append(
      h("button", { type: "button", class: "menu-item", onclick: () => { close(); onRename(); } }, S.rename),
      h("button", {
        type: "button",
        class: "menu-item danger",
        onclick: () => {
          close();
          wrap.replaceChildren(
            h("span", { class: "confirm" }, confirmText, " ",
              h("button", { type: "button", class: "btn danger", onclick: onDelete }, S.delete),
              h("button", { type: "button", class: "btn", onclick: render }, S.cancel))
          );
        }
      }, S.delete)
    );
    wrap.append(btn, menu);
  };
  render();
  return wrap;
}

// The Desk opens on a course's first whiteboard page; a course with no notebook gets "Study Notes".
const deskPages = new Map();
async function deskPageFor(courseId) {
  if (deskPages.has(courseId)) return deskPages.get(courseId);
  try {
    const tree = await api(`/api/courses/${courseId}`);
    let pageId = tree?.notebooks?.find((nb) => nb.pages?.length)?.pages?.[0]?.id ?? null;
    if (!pageId) {
      if (tree?.notebooks?.[0]?.id) {
        const { page } = await api(`/api/notebooks/${tree.notebooks[0].id}/pages`, { method: "POST", body: {} });
        pageId = page?.id ?? null;
      } else {
        const created = await api(`/api/courses/${courseId}/notebooks`, { method: "POST", body: { title: "Study Notes" } });
        pageId = created?.page?.id ?? null;
      }
    }
    if (pageId) deskPages.set(courseId, pageId);
    return pageId;
  } catch {
    return null;   // unknown course or offline: the classic course view shows the error
  }
}

// ---------- the shell ----------

export function startShell({ openPage, leavePage }) {
  const views = {
    courses: document.getElementById("view-courses"),
    course: document.getElementById("view-course"),
    exam: document.getElementById("view-exam"),
    attempt: document.getElementById("view-attempt"),
    page: document.getElementById("view-page")
  };
  let routeToken = 0;
  let current = { name: null, id: null };

  const show = (name) => {
    for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
    document.body.classList.toggle("lobby-on", name === "courses");
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
  };
  const go = (hash) => {
    if (location.hash === hash) route();
    else location.hash = hash;
  };

  // "#/p/<id>?ask=..." deep links: the query is split off (it used to make the route fall through to the
  // last page), the question is stashed for the whiteboard composer (prefilled, never auto-sent) and the
  // URL is cleaned so a refresh does not prefill again.
  function parse() {
    const [path, query = ""] = location.hash.split("?");
    if (query) {
      const ask = new URLSearchParams(query).get("ask");
      if (ask) {
        try { sessionStorage.setItem("lemanthink-prefill-ask", ask.slice(0, 2000)); } catch { /* storage blocked */ }
      }
      history.replaceState(null, "", `${location.pathname}${location.search}${path}`);
    }
    const m = path.match(/^#\/(c|p|e|a)\/([\w-]+)(?:\/([\w-]+))?\/?$/);
    if (m) return { name: { c: "course", p: "page", e: "exam", a: "attempt" }[m[1]], id: m[2], tab: m[3] || null };
    return { name: "courses", id: null };
  }

  async function route() {
    const token = ++routeToken;
    const next = parse();
    // No silent jump to the last page: Home (Mission Control) offers "Resume last page" instead.
    if (location.hash !== "" && next.name === "courses" && location.hash !== "#/") history.replaceState(null, "", "#/");
    // Leaving a page: save it first.
    // Same course, other tab (Back/Forward after a tab pushState): just switch the tab, no re-render.
    if (next.name === "course" && current.name === "course" && current.id === next.id && views.course.selectTab && next.tab) {
      current = next;
      views.course.selectTab(next.tab);
      return;
    }
    if (current.name === "page") await leavePage();
    if (token !== routeToken) return;
    // #/c/<id> (no tab) is the Spatial Desk: land on the course's first whiteboard page (created if missing).
    // #/c/<id>/<tab> keeps the classic tabbed course view as a fallback.
    if (next.name === "course" && !next.tab) {
      const pageId = await deskPageFor(next.id);
      if (token !== routeToken) return;
      if (pageId) {
        history.replaceState(null, "", `#/p/${pageId}`);
        next.name = "page";
        next.id = pageId;
      }
    }
    current = next;
    if (next.name === "courses") {
      show("courses");
      await renderCourses(views.courses, go);
    } else if (next.name === "attempt") {
      show("attempt");
      await renderAttempt(views.attempt, next.id, go);
    } else if (next.name === "exam") {
      show("exam");
      await renderExam(views.exam, next.id);
    } else if (next.name === "course") {
      show("course");
      await renderCourse(views.course, next.id, go, next.tab);
    } else {
      show("page");
      try {
        await openPage(next.id);
      } catch (err) {
        if (token !== routeToken) return;
        // A page that no longer exists (e.g. after resetting data/) sends the student back to the list.
        if (err?.status === 404) {
          forgetPage();
          deskPages.clear();
        }
        current = { name: null, id: null };
        history.replaceState(null, "", "#/");
        route();
      }
    }
  }

  window.addEventListener("hashchange", route);
  route();
  // getContext: where the student is (used by the command palette).
  const getContext = () => {
    const p = parse();
    return { view: p.name, id: p.id, tab: p.tab, courseId: p.name === "course" ? p.id : null };
  };
  return { go, getContext };
}

// ---------- persona (Student ⇄ Faculty) ----------
const PERSONA_KEY = "lt-persona";
export function getPersona() {
  try {
    return localStorage.getItem(PERSONA_KEY) === "faculty" ? "faculty" : "student";
  } catch {
    return "student";
  }
}
function setPersona(p) {
  try { localStorage.setItem(PERSONA_KEY, p); } catch { /* ignore */ }
  document.body.dataset.persona = p;
}
document.body.dataset.persona = getPersona();

function personaSwitch(onChange) {
  return segmented(
    [{ value: "student", label: S.lt.home.student }, { value: "faculty", label: S.lt.home.faculty }],
    getPersona(),
    (v) => { setPersona(v); onChange?.(v); },
    { label: S.lt.home.persona, className: "persona-switch" });
}

const paletteTrigger = () => h("button", {
  type: "button", class: "cmdk-trigger", "aria-label": S.lt.palette.open,
  onclick: () => window.dispatchEvent(new CustomEvent("lt:palette"))
}, h("span", { class: "cmdk-glyph", "aria-hidden": "true" }, "⌕"), h("span", { class: "cmdk-text" }, S.lt.palette.placeholder), kbd(S.lt.palette.hint));

// ---------- course list (Spatial Desk Lobby with classic fallback) ----------

let lobbyLoader = null;
function loadLobby() {
  if (!lobbyLoader) {
    lobbyLoader = import("./deskLobby.js")
      .then((m) => (typeof m.renderLobby === "function" ? m.renderLobby : typeof m.default === "function" ? m.default : null))
      .catch(() => null);
  }
  return lobbyLoader;
}

function lobbyMoreMenu(course, reload) {
  const host = h("div", {
    class: "lobby-more-host",
    onclick: (e) => { e.stopPropagation(); },
    onpointerdown: (e) => { e.stopPropagation(); }
  });
  const renderMenu = () => {
    const errEl = h("p", { class: "view-error", hidden: true });
    const menu = moreMenu({
      confirmText: S.confirmDeleteCourse(course.title),
      onDelete: async () => {
        try {
          await api(`/api/courses/${course.id}`, { method: "DELETE" });
          reload();
        } catch (e) {
          setError(errEl, e);
        }
      },
      onRename: () => {
        host.replaceChildren(
          h("div", { class: "lobby-rename-pop" },
            inlineForm({
              placeholder: S.coursePlaceholder,
              value: course.title,
              submitLabel: S.rename,
              onCancel: renderMenu,
              onSubmit: async (title) => {
                try {
                  await api(`/api/courses/${course.id}`, { method: "PATCH", body: { title } });
                  reload();
                } catch (e) {
                  setError(errEl, e);
                }
              }
            }),
            errEl)
        );
      }
    });
    host.replaceChildren(menu, errEl);
  };
  renderMenu();
  return host;
}

async function renderCourses(root, go) {
  const reload = () => renderCourses(root, go);
  const openSync = () => {
    openMoodleSyncModal({
      onSynced: (res) => {
        const cid = res?.course?.id;
        if (cid) go(`#/c/${cid}`);
        else reload();
      }
    });
  };
  const newCourseForm = (slotEl) => {
    if (!slotEl) return;
    const errEl = h("p", { class: "view-error", hidden: true });
    slotEl.replaceChildren(
      inlineForm({
        placeholder: S.coursePlaceholder,
        submitLabel: S.create,
        onCancel: () => slotEl.replaceChildren(),
        onSubmit: async (title) => {
          try {
            const created = await api("/api/courses", { method: "POST", body: { title } });
            go(`#/c/${created.course.id}`);
          } catch (e) {
            setError(errEl, e);
          }
        }
      }),
      errEl
    );
  };

  const renderLobby = await loadLobby();
  if (renderLobby) {
    try {
      await renderLobby(root, {
        go,
        api,
        openSync,
        newCourseForm,
        personaSwitch,
        paletteTrigger,
        moreMenu: (course, rl) => lobbyMoreMenu(course, rl || reload),
        lastPage: readLastPageMeta(),
        reload
      });
      return;
    } catch (err) {
      console.error("[shell] renderLobby failed, falling back", err);
    }
  }
  root.classList.remove("lobby");
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let courses;
  let due = new Map();
  try {
    ({ courses } = await api("/api/courses"));
    due = new Map((await api("/api/review/summary").catch(() => ({ courses: [] }))).courses.map((c) => [c.courseId, c.due + c.newAvailable]));
  } catch (err) {
    root.replaceChildren(h("p", { class: "view-error" }, err.message));
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
    return;
  }
  const errorEl = h("p", { class: "view-error", hidden: true });
  const formSlot = h("div", { class: "form-slot" });
  const showError = (e) => {
    setError(errorEl, e);
  };

  const syncBtn = h("button", {
    type: "button",
    class: "btn primary moodle-sync-cta",
    onclick: openSync
  }, S.syncMoodle);

  const newBtn = h("button", {
    type: "button",
    class: "btn",
    onclick: () => {
      formSlot.replaceChildren(
        inlineForm({
          placeholder: S.coursePlaceholder,
          submitLabel: S.create,
          onCancel: () => formSlot.replaceChildren(),
          onSubmit: async (title) => {
            try {
              const created = await api("/api/courses", { method: "POST", body: { title } });
              go(`#/c/${created.course.id}/materials`);
            } catch (e) {
              showError(e);
            }
          }
        })
      );
    }
  }, S.newCourse);

  // Study plans (readiness + exam date) for the course cards and the "Today" strip; failures stay silent.
  const plans = new Map((await Promise.all(courses.slice(0, 12).map((c) =>
    api(`/api/courses/${c.id}/study-plan`).then((p) => [c.id, p]).catch(() => [c.id, null])))).filter(([, p]) => p));

  const list = h("ul", { class: "cards mission-grid" });
  courses.forEach((c, i) => {
    const card = h("li", { class: "card mission-card lt-card" });
    const dueCount = due.get(c.id);
    const plan = plans.get(c.id);
    const assessed = Boolean(plan?.assessed);
    const pct = plan ? plan.readinessPct : 0;
    const tone = assessed ? masteryTone(pct) : "unassessed";
    const days = plan?.examDate ? daysUntil(plan.examDate) : null;
    const body = h("a", { class: "card-body mission-body", href: `#/c/${c.id}` },
      ring({ pct, size: 64, stroke: 6, tone, label: assessed ? `${pct}` : "—", sub: assessed ? "%" : null, className: "mission-ring" }),
      h("span", { class: "mission-copy" },
        h("span", { class: "card-index mono", "aria-hidden": "true" }, String(i + 1).padStart(2, "0")),
        h("span", { class: "card-title" }, c.title),
        h("span", { class: "card-meta" },
          days != null ? h("span", { class: `chip exam-chip${days <= 7 ? " hot" : ""}` }, led(days <= 7 ? "vermilion" : "cobalt"), S.lt.home.examIn(days, "")) : null,
          dueCount ? h("span", { class: "chip due-chip" }, S.toReviewToday(dueCount)) : null,
          !assessed ? h("span", { class: "chip slate-chip" }, S.lt.map.unassessed) : null),
        h("span", { class: "card-sub" }, S.counts(c.notebookCount, c.pageCount), " · ", S.updated(ago(c.updatedAt)))));
    const menu = moreMenu({
      confirmText: S.confirmDeleteCourse(c.title),
      onDelete: async () => {
        try {
          await api(`/api/courses/${c.id}`, { method: "DELETE" });
          reload();
        } catch (e) {
          showError(e);
        }
      },
      onRename: () => {
        card.replaceChildren(
          inlineForm({
            placeholder: S.coursePlaceholder,
            value: c.title,
            submitLabel: S.rename,
            onCancel: reload,
            onSubmit: async (title) => {
              try {
                await api(`/api/courses/${c.id}`, { method: "PATCH", body: { title } });
                reload();
              } catch (e) {
                showError(e);
              }
            }
          })
        );
      }
    });
    card.append(body, menu);
    list.append(card);
  });

  const heroStrip = courses.length
    ? h("div", { class: "home-moodle-banner" },
      h("div", { class: "home-moodle-copy" },
        h("strong", {}, "Quick start · EPFL Moodle sync"),
        h("span", {}, "Import a 6-week EPFL Analysis I & Physics I syllabus and build an exam-readiness plan from it.")),
      h("div", { class: "home-moodle-actions" },
        h("a", { class: "btn small ghost", href: "/moodle-demo.html" }, S.openMoodleDemo),
        h("button", { type: "button", class: "btn small", onclick: openSync }, "Sync demo course")))
    : null;

  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  // "Today Across EPFL": resume last page, real due count, nearest exam countdown.
  const lastMeta = readLastPageMeta();
  const last = lastMeta?.id || "";
  const lastLabel = lastMeta
    ? (lastMeta.courseTitle && lastMeta.title
      ? `${lastMeta.courseTitle} · ${lastMeta.title}`
      : (lastMeta.courseTitle || lastMeta.title || "Continue studying"))
    : "";
  const totalDue = [...due.values()].reduce((s, n) => s + (n || 0), 0);
  const mostDue = [...due.entries()].sort((a, b) => b[1] - a[1])[0];
  const nextExam = [...plans.values()]
    .map((p) => ({ p, d: p.examDate ? daysUntil(p.examDate) : null }))
    .filter((x) => x.d != null)
    .sort((a, b) => a.d - b.d)[0];
  const tile = (tone, label, value, href) => h(href ? "a" : "div", { class: `today-tile${href ? " link" : ""}`, href: href || null },
    h("span", { class: "today-label" }, led(tone), label),
    h("strong", { class: "today-value" }, value),
    href ? h("span", { class: "today-go", "aria-hidden": "true" }, "→") : null);
  const todayStrip = courses.length
    ? h("section", { class: "today-strip lt-card" },
      h("div", { class: "today-head" }, eyebrow(`${S.lt.home.eyebrow} · ${today.toUpperCase()}`)),
      h("div", { class: "today-tiles" },
        last ? tile("cobalt", S.lt.home.resume, lastLabel, `#/p/${last}`) : null,
        tile(totalDue ? "ochre" : "emerald", S.lt.home.cards, totalDue ? S.lt.home.due(totalDue) : S.lt.home.noDue,
          totalDue && mostDue ? `review.html#c=${mostDue[0]}` : null),
        tile(nextExam ? (nextExam.d <= 7 ? "vermilion" : "cobalt") : "slate", S.lt.home.readiness,
          nextExam ? S.lt.home.examIn(nextExam.d, nextExam.p.courseTitle) : S.lt.home.noExam,
          nextExam ? `#/c/${nextExam.p.courseId}/study-plan` : null)))
    : null;

  root.replaceChildren(
    h("div", { class: "view-inner home-view mission-control" },
      h("header", { class: "view-head brand-head command-bar" },
        createBrandLockup({ subtitle: "with Prof Hoo · EPFL" }),
        paletteTrigger(),
        h("div", { class: "head-actions" },
          personaSwitch(),
          h("span", { class: "metrics-slot", "data-metrics-slot": "1" }),
          newBtn,
          syncBtn)),
      todayStrip,
      formSlot,
      errorEl,
      heroStrip,
      courses.length ? list : renderWelcome(() => newBtn.click(), openSync))
  );
  window.dispatchEvent(new CustomEvent("lt:view-rendered"));
}


// ---------- one course ----------
// Six tabs in workflow order: Study Plan -> Materials -> Course Map -> Whiteboard -> Practice -> TA / Prof View.

const TABS = ["study-plan", "materials", "map", "notebooks", "practice", "ta"];
const WIDE_TABS = new Set(TABS);

async function renderCourse(root, courseId, go, wantedTab) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let tree;
  let progress;
  try {
    [tree, progress] = await Promise.all([
      api(`/api/courses/${courseId}`),
      api(`/api/courses/${courseId}/progress?extended=1`)
    ]);
  } catch (err) {
    root.replaceChildren(
      h("div", { class: "view-inner" },
        h("p", { class: "view-error" }, err.status === 404 ? S.notFoundCourse : err.message),
        h("a", { class: "btn", href: "#/" }, S.courses))
    );
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
    return;
  }
  const reload = () => renderCourse(root, courseId, go, active);
  const firstPageId = tree.notebooks?.[0]?.pages?.[0]?.id ?? null;

  async function openWhiteboard() {
    if (firstPageId) {
      go(`#/p/${firstPageId}`);
      return;
    }
    try {
      const created = await api(`/api/courses/${courseId}/notebooks`, { method: "POST", body: { title: "Study Notes" } });
      if (created?.page?.id) {
        go(`#/p/${created.page.id}`);
        return;
      }
    } catch {
      // Fallback to notebooks tab if creating a notebook fails.
    }
    select("notebooks");
  }

  async function openExplain() {
    try {
      sessionStorage.setItem("lemanthink-open-mode", "explain");
    } catch {
      // Ignore storage errors; student can still toggle Explain in composer.
    }
    await openWhiteboard();
  }

  // In-course sync imports into THIS course and rebuilds every pane that depends on it.
  const openSync = () => {
    openMoodleSyncModal({
      courseId,
      onSynced: (res) => {
        const cid = res?.course?.id || courseId;
        if (cid === courseId) {
          active = "study-plan";
          reload();
        } else {
          go(`#/c/${cid}/study-plan`);
        }
      }
    });
  };

  let active = TABS.includes(wantedTab) ? wantedTab : (getPersona() === "faculty" ? "ta" : "study-plan");

  const panes = Object.fromEntries(TABS.map((t) => [t, h("div", { class: `tab-pane${WIDE_TABS.has(t) ? " wide" : ""}`, hidden: true })]));
  const built = new Set();
  const tabButtons = {};

  const hasMaterial = (progress.documents ?? 0) >= 1 || (progress.moodleWeeks ?? 0) >= 1;
  const hasTriedWhiteboard = (progress.turns ?? 0) >= 1 || (progress.explainSessions ?? 0) >= 1;
  const needsSetup = !(hasMaterial && progress.hasMap && hasTriedWhiteboard);

  const build = {
    "study-plan": () => {
      panes["study-plan"].replaceChildren(...[
        h("p", { class: "tab-intro" }, S.tabIntro["study-plan"]),
        needsSetup ? renderSetup(courseId, { goTab: select, openWhiteboard }) : null,
        renderStudyPlan(courseId, {
          go,
          selectTab: select,
          firstPageId,
          openWhiteboard,
          openExplain,
          onSyncMoodle: openSync
        })
      ].filter(Boolean));
    },
    materials: () => panes.materials.replaceChildren(h("p", { class: "tab-intro" }, S.tabIntro.materials), renderMaterials(courseId, { go, openWhiteboard })),
    map: () => panes.map.replaceChildren(
      h("p", { class: "tab-intro" }, S.tabIntro.map),
      renderCourseMap(courseId, tree.course.title, { go, openWhiteboard, selectTab: select })),
    notebooks: () => panes.notebooks.replaceChildren(h("p", { class: "tab-intro" }, S.tabIntro.notebooks), notebooksView(tree, courseId, go, reload)),
    practice: async () => {
      // Exams and flashcards need the course map; rebuilt on each visit so the gate reflects the current state.
      panes.practice.replaceChildren(h("p", { class: "tab-intro" }, S.tabIntro.practice));
      const p = await api(`/api/courses/${courseId}/progress`).catch(() => progress);
      if (!p.hasMap) {
        panes.practice.replaceChildren(
          h("p", { class: "tab-intro" }, S.tabIntro.practice),
          h("div", { class: "empty-state" },
            h("p", {}, S.practiceNeedsMap),
            h("button", { type: "button", class: "btn primary", onclick: () => select("materials") }, S.tabs.materials)));
        return;
      }
      panes.practice.replaceChildren(
        h("p", { class: "tab-intro" }, S.tabIntro.practice),
        h("div", { class: "practice-studio" },
          h("div", { class: "practice-block" }, renderCardsPanel(courseId)),
          h("div", { class: "practice-block" }, renderExamsPanel(courseId))));
    },
    ta: () => {
      panes.ta.replaceChildren(
        h("p", { class: "tab-intro" }, S.tabIntro.ta),
        renderTaDashboard(courseId, { courseTitle: tree.course.title }));
    }
  };

  // Tabs push history entries (Back returns to the previous tab); the route handler re-renders only
  // when the course changes, so a same-course hash change just selects the tab.
  function select(tab, { push = true } = {}) {
    active = tab;
    for (const t of TABS) {
      panes[t].hidden = t !== tab;
      tabButtons[t].setAttribute("aria-selected", String(t === tab));
    }
    if (tab === "practice" || tab === "study-plan" || tab === "ta" || !built.has(tab)) {
      built.add(tab);
      build[tab]();
    }
    const target = `#/c/${courseId}/${tab}`;
    if (location.hash !== target) {
      if (push) history.pushState(null, "", target);
      else history.replaceState(null, "", target);
    }
  }
  root.selectTab = (tab) => TABS.includes(tab) && select(tab, { push: false });

  const badges = {
    materials: progress.activeJobs ? h("span", { class: "tab-badge live" }, led("cobalt", true), progress.activeJobs) : (progress.documents ? h("span", { class: "tab-badge" }, progress.documents) : null),
    map: progress.hasMap ? null : h("span", { class: "tab-badge muted" }, "—"),
    practice: progress.exams ? h("span", { class: "tab-badge" }, progress.exams) : null
  };
  const tabBar = h("div", { class: "tabs command-tabs", role: "tablist" },
    TABS.map((t) => (tabButtons[t] = h("button", {
      type: "button", class: `tab${t === "ta" ? " tab-ta" : ""}`, role: "tab", onclick: () => select(t)
    }, S.tabs[t], badges[t] || null))));

  const brandHome = h("a", { class: "brand-home-link", href: "#/", title: S.courses }, createBrandLockup({ compact: true, subtitle: null }));

  // Course switcher: jump between courses without going back to Home.
  const switcher = h("select", { class: "course-switch", "aria-label": S.lt.home.courseSwitch, onchange: (e) => e.target.value && go(`#/c/${e.target.value}/${active}`) },
    h("option", { value: courseId, selected: true }, tree.course.title));
  api("/api/courses").then(({ courses }) => {
    for (const c of courses) if (c.id !== courseId) switcher.append(h("option", { value: c.id }, c.title));
  }).catch(() => {});

  root.replaceChildren(
    h("div", { class: "view-inner course-view" },
      h("header", { class: "course-command-bar" },
        h("div", { class: "ccb-left" },
          brandHome,
          h("span", { class: "head-sep", "aria-hidden": "true" }, "/"),
          switcher),
        paletteTrigger(),
        h("div", { class: "ccb-right" },
          personaSwitch(() => reload()),
          h("span", { class: "metrics-slot", "data-metrics-slot": "1" }))),
      tabBar,
      renderProblems(courseId),
      TABS.map((t) => panes[t])));
  select(active, { push: false });
  window.dispatchEvent(new CustomEvent("lt:view-rendered"));
}

// The notebooks tab: each notebook with its pages, plus "+ Notebook".
function notebooksView(tree, courseId, go, reload) {
  const errorEl = h("p", { class: "view-error", hidden: true });
  const showError = (e) => {
    setError(errorEl, e);
  };
  const act = (fn) => async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      showError(e);
    }
  };

  const sections = tree.notebooks.map((nb) => {
    const head = h("div", { class: "nb-head" });
    const titleEl = h("h2", {}, nb.title);
    const menu = moreMenu({
      confirmText: S.confirmDeleteNotebook(nb.title),
      onDelete: act(async () => {
        await api(`/api/notebooks/${nb.id}`, { method: "DELETE" });
        reload();
      }),
      onRename: () => {
        head.replaceChildren(
          inlineForm({
            placeholder: S.notebookPlaceholder,
            value: nb.title,
            submitLabel: S.rename,
            onCancel: reload,
            onSubmit: act(async (title) => {
              await api(`/api/notebooks/${nb.id}`, { method: "PATCH", body: { title } });
              reload();
            })
          })
        );
      }
    });
    head.append(titleEl, menu);

    const pages = h("ul", { class: "pages" });
    nb.pages.forEach((p, i) => {
      const row = h("li", { class: "page-row" });
      const del = h("span", { class: "more" });
      const askDelete = () => {
        del.replaceChildren(
          h("span", { class: "confirm" }, S.confirmDeletePage, " ",
            h("button", { type: "button", class: "btn danger", onclick: act(async () => {
              await api(`/api/pages/${p.id}`, { method: "DELETE" });
              reload();
            }) }, S.delete),
            h("button", { type: "button", class: "btn", onclick: () => del.replaceChildren(delBtn) }, S.cancel))
        );
      };
      const delBtn = h("button", { type: "button", class: "icon-btn small", "aria-label": S.delete, onclick: askDelete }, "×");
      del.append(delBtn);
      row.append(h("a", { class: "page-link", href: `#/p/${p.id}` }, p.title || S.pageN(i + 1), h("span", { class: "card-sub" }, ago(p.updatedAt))), del);
      pages.append(row);
    });

    const addPage = h("button", {
      type: "button",
      class: "btn",
      onclick: act(async () => {
        const { page } = await api(`/api/notebooks/${nb.id}/pages`, { method: "POST", body: {} });
        go(`#/p/${page.id}`);
      })
    }, S.newPage);

    return h("section", { class: "notebook" }, head, pages, addPage);
  });

  const formSlot = h("div", { class: "form-slot" });
  const addNotebook = h("button", {
    type: "button",
    class: "btn primary",
    onclick: () => {
      formSlot.replaceChildren(
        inlineForm({
          placeholder: S.notebookPlaceholder,
          submitLabel: S.create,
          onCancel: () => formSlot.replaceChildren(),
          onSubmit: act(async (title) => {
            const created = await api(`/api/courses/${courseId}/notebooks`, { method: "POST", body: { title } });
            go(`#/p/${created.page.id}`);
          })
        })
      );
    }
  }, S.newNotebook);

  return h("div", { class: "notebooks" }, h("div", { class: "panel-head" }, h("span", {}), addNotebook), formSlot, errorEl, sections);
}
