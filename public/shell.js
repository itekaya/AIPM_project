// Hash router and the two list views: all courses (#/) and one course with its notebooks and pages (#/c/<id>).
// The page view (#/p/<id>) is the canvas UI; the shell only shows or hides it and asks pageView to open a page.
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMaterials } from "./materials.js";
import { renderCourseMap, renderSearch } from "./courseMap.js";
import { renderExamsPanel, renderExam } from "./exams.js";
import { renderAttempt } from "./attempt.js";
import { renderCardsPanel } from "./cardsPanel.js";
import { renderWelcome, renderSetup } from "./onboarding.js";
import { renderProblems } from "./problems.js";
import { createBrandLockup, openMoodleSyncModal } from "./brand.js";
import { renderStudyPlan } from "./studyPlan.js";
import { renderTaDashboard } from "./taDashboard.js";

const LAST_PAGE_KEY = "tutor-last-page";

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

export function rememberPage(id) {
  try {
    localStorage.setItem(LAST_PAGE_KEY, id);
  } catch {
    // Storage can be blocked; the shell then starts on the course list.
  }
}

function lastPage() {
  try {
    return localStorage.getItem(LAST_PAGE_KEY) || "";
  } catch {
    return "";
  }
}

function forgetPage() {
  try {
    localStorage.removeItem(LAST_PAGE_KEY);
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
  };
  const go = (hash) => {
    if (location.hash === hash) route();
    else location.hash = hash;
  };

  function parse() {
    const m = location.hash.match(/^#\/(c|p|e|a)\/([\w-]+)(?:\/([\w-]+))?$/);
    if (m) return { name: { c: "course", p: "page", e: "exam", a: "attempt" }[m[1]], id: m[2], tab: m[3] || null };
    if (location.hash === "#/" ) return { name: "courses", id: null };
    return { name: "start", id: null };
  }

  async function route() {
    const token = ++routeToken;
    const next = parse();
    if (next.name === "start") {
      const last = lastPage();
      if (last) {
        history.replaceState(null, "", `#/p/${last}`);
        return route();
      }
      history.replaceState(null, "", "#/");
      return route();
    }
    // Leaving a page: save it first.
    if (current.name === "page") await leavePage();
    if (token !== routeToken) return;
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
        if (err?.status === 404) forgetPage();
        current = { name: null, id: null };
        history.replaceState(null, "", "#/");
        route();
      }
    }
  }

  window.addEventListener("hashchange", route);
  route();
  return { go };
}

// ---------- course list ----------

async function renderCourses(root, go) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let courses;
  let due = new Map();
  try {
    ({ courses } = await api("/api/courses"));
    due = new Map((await api("/api/review/summary").catch(() => ({ courses: [] }))).courses.map((c) => [c.courseId, c.due + c.newAvailable]));
  } catch (err) {
    root.replaceChildren(h("p", { class: "view-error" }, err.message));
    return;
  }
  const errorEl = h("p", { class: "view-error", hidden: true });
  const formSlot = h("div", { class: "form-slot" });
  const showError = (e) => {
    setError(errorEl, e);
  };
  const reload = () => renderCourses(root, go);

  const openSync = () => {
    openMoodleSyncModal({
      onSynced: (res) => {
        const cid = res?.course?.id;
        if (cid) go(`#/c/${cid}/study-plan`);
        else reload();
      }
    });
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

  const list = h("ul", { class: "cards" });
  courses.forEach((c, i) => {
    const card = h("li", { class: "card" });
    const dueCount = due.get(c.id);
    // Editorial index row: number · title + counts · activity column.
    const body = h("a", { class: "card-body", href: `#/c/${c.id}` },
      h("span", { class: "card-index", "aria-hidden": "true" }, String(i + 1).padStart(2, "0")),
      h("span", { class: "card-title" }, c.title),
      h("span", { class: "card-meta" },
        dueCount ? h("span", { class: "card-due" }, S.toReviewToday(dueCount)) : null,
        h("span", {}, S.updated(ago(c.updatedAt)))),
      h("span", { class: "card-sub" }, S.counts(c.notebookCount, c.pageCount)));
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
  const masthead = courses.length
    ? h("section", { class: "home-masthead" },
      h("p", { class: "home-eyebrow" }, `EPFL · Study workspace · ${today}`),
      h("h1", { class: "home-title" }, "Your courses"),
      h("p", { class: "home-lede" }, "Pick up where you left off. Each course keeps its own study plan, materials, course map and whiteboard."),
      h("span", { class: "home-count" }, `${String(courses.length).padStart(2, "0")} ${courses.length === 1 ? "course" : "courses"}`))
    : null;

  const listHead = courses.length
    ? h("div", { class: "home-list-head", "aria-hidden": "true" },
      h("span", {}, "No."), h("span", {}, "Course"), h("span", {}, "Activity"), h("span", {}))
    : null;

  root.replaceChildren(
    h("div", { class: "view-inner home-view" },
      h("header", { class: "view-head brand-head" },
        createBrandLockup({ subtitle: "with Prof Hoo · EPFL" }),
        h("div", { class: "head-actions" }, newBtn, syncBtn)),
      masthead,
      formSlot,
      errorEl,
      heroStrip,
      listHead,
      courses.length ? list : renderWelcome(() => newBtn.click(), openSync))
  );
}


// ---------- one course ----------
// Six tabs in workflow order: Study Plan -> Materials -> Course Map -> Whiteboard -> Practice -> TA / Prof View.

const TABS = ["study-plan", "materials", "map", "notebooks", "practice", "ta"];
const WIDE_TABS = new Set(["study-plan", "map", "ta"]);

async function renderCourse(root, courseId, go, wantedTab) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let tree;
  let progress;
  try {
    tree = await api(`/api/courses/${courseId}`);
    progress = await api(`/api/courses/${courseId}/progress`);
  } catch (err) {
    root.replaceChildren(
      h("div", { class: "view-inner" },
        h("p", { class: "view-error" }, err.status === 404 ? S.notFoundCourse : err.message),
        h("a", { class: "btn", href: "#/" }, S.courses))
    );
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

  const openSync = () => {
    openMoodleSyncModal({
      onSynced: (res) => {
        const cid = res?.course?.id || courseId;
        if (cid === courseId) {
          built.delete("study-plan");
          select("study-plan");
        } else {
          go(`#/c/${cid}/study-plan`);
        }
      }
    });
  };

  let active = TABS.includes(wantedTab) ? wantedTab : "study-plan";

  const panes = Object.fromEntries(TABS.map((t) => [t, h("div", { class: `tab-pane${WIDE_TABS.has(t) ? " wide" : ""}`, hidden: true })]));
  const built = new Set();
  const tabButtons = {};

  const build = {
    "study-plan": () => {
      panes["study-plan"].replaceChildren(
        h("p", { class: "tab-intro" }, S.tabIntro["study-plan"]),
        renderStudyPlan(courseId, {
          go,
          selectTab: select,
          firstPageId,
          openWhiteboard,
          openExplain,
          onSyncMoodle: openSync
        }));
    },
    materials: () => panes.materials.append(h("p", { class: "tab-intro" }, S.tabIntro.materials), renderMaterials(courseId)),
    map: () => panes.map.append(
      h("p", { class: "tab-intro" }, S.tabIntro.map),
      renderSearch(courseId),
      renderCourseMap(courseId, tree.course.title)),
    notebooks: () => panes.notebooks.append(h("p", { class: "tab-intro" }, S.tabIntro.notebooks), notebooksView(tree, courseId, go, reload)),
    practice: async () => {
      // Exams and flashcards need the course map; rebuilt on each visit so the gate reflects the current state.
      panes.practice.replaceChildren(h("p", { class: "tab-intro" }, S.tabIntro.practice));
      const p = await api(`/api/courses/${courseId}/progress`).catch(() => progress);
      if (!p.hasMap) {
        panes.practice.append(h("div", { class: "empty-state" },
          h("p", {}, S.practiceNeedsMap),
          h("button", { type: "button", class: "btn primary", onclick: () => select("materials") }, S.tabs.materials)));
        return;
      }
      panes.practice.append(
        h("div", { class: "practice-block" }, renderCardsPanel(courseId)),
        h("div", { class: "practice-block" }, renderExamsPanel(courseId)));
    },
    ta: () => {
      panes.ta.replaceChildren(
        h("p", { class: "tab-intro" }, S.tabIntro.ta),
        renderTaDashboard(courseId));
    }
  };

  function select(tab) {
    active = tab;
    for (const t of TABS) {
      panes[t].hidden = t !== tab;
      tabButtons[t].setAttribute("aria-selected", String(t === tab));
    }
    if (tab === "practice" || tab === "study-plan" || tab === "ta" || !built.has(tab)) {
      built.add(tab);
      build[tab]();
    }
    history.replaceState(null, "", `#/c/${courseId}/${tab}`);
  }

  const tabBar = h("div", { class: "tabs", role: "tablist" },
    TABS.map((t) => (tabButtons[t] = h("button", { type: "button", class: `tab${t === "ta" ? " tab-ta" : ""}`, role: "tab", onclick: () => select(t) }, S.tabs[t]))));

  const brandHome = h("a", { class: "brand-home-link", href: "#/", title: S.courses }, createBrandLockup({ compact: true, subtitle: null }));

  const needsSetup = !(progress.turns >= 1 || progress.documents >= 1 || (progress.moodleWeeks ?? 0) >= 1 || progress.hasMap);

  root.replaceChildren(
    h("div", { class: "view-inner course-view" },
      h("header", { class: "view-head course-head" },
        brandHome,
        h("span", { class: "head-sep", "aria-hidden": "true" }, "/"),
        h("h1", {}, tree.course.title),
        h("a", { class: "btn small", href: "#/" }, "← ", S.courses)),
      tabBar,
      renderProblems(courseId),
      needsSetup ? renderSetup(courseId, { goTab: select, openWhiteboard }) : null,
      TABS.map((t) => panes[t])));
  select(active);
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
