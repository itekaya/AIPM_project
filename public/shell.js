// Hash router and top-level views: Spatial Lobby (#/), Spatial Study Desk (#/p/<id>),
// streamlined Faculty Command Center (#/c/<id>/ta), Exam Preview (#/e/<id>), and Exam Autopsy (#/a/<id>).
// All student course routes (#/c/<id>, /study-plan, /notebooks, /map, /materials, /practice)
// resolve directly into the Spatial Study Desk on the matching surface.
import { setError } from "./errors.js";
import { api, getCompanionToken } from "./api.js";
import { S } from "./strings.js";
import { renderExam } from "./exams.js";
import { renderAttempt } from "./attempt.js";
import { createBrandLockup, openMoodleSyncModal } from "./brand.js";
import { renderTaDashboard } from "./taDashboard.js";
import { renderLobby } from "./deskLobby.js";
import { bus } from "./deskBus.js";
import { segmented, kbd } from "./ui.js";

const LAST_PAGE_KEY = "tutor-last-page";
const LAST_PAGE_META_KEY = "tutor-last-page-meta";

const TAB_TO_SURFACE = {
  "study-plan": "canvas",
  notebooks: "canvas",
  map: "atlas",
  materials: "reader",
  practice: "practice"
};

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
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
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
    // Storage can be blocked; the shell then starts on the Spatial Lobby.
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

// ---------- small shared widgets (used by Lobby course actions) ----------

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

// Resolve a course's default Spatial Desk page; creates "Study Notes" if the course has no pages yet.
const deskPages = new Map();
bus.on("desk:canvases-changed", (d) => {
  if (!d?.courseId) return;
  if (d.firstPageId) deskPages.set(d.courseId, d.firstPageId);
  else deskPages.delete(d.courseId);
});

async function deskPageFor(courseId) {
  if (deskPages.has(courseId)) return deskPages.get(courseId);
  try {
    const tree = await api(`/api/courses/${encodeURIComponent(courseId)}`);
    let pageId = tree?.notebooks?.find((nb) => nb.pages?.length)?.pages?.[0]?.id ?? null;
    if (!pageId) {
      if (tree?.notebooks?.[0]?.id) {
        const { page } = await api(`/api/notebooks/${encodeURIComponent(tree.notebooks[0].id)}/pages`, { method: "POST", body: {} });
        pageId = page?.id ?? null;
      } else {
        const created = await api(`/api/courses/${encodeURIComponent(courseId)}/notebooks`, {
          method: "POST",
          body: { title: S.lt.desk.canvasDefault }
        });
        pageId = created?.page?.id ?? null;
      }
    }
    if (pageId) deskPages.set(courseId, pageId);
    return pageId;
  } catch {
    return null;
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
  let current = { name: null, id: null, tab: null };

  const show = (name) => {
    for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
    document.body.classList.toggle("lobby-on", name === "courses");
    document.body.classList.toggle("faculty-on", name === "course");
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
  };
  const go = (hash) => {
    if (location.hash === hash) route();
    else location.hash = hash;
  };

  // Preserve ?canvasOnly=1 in hash query while consuming one-shot ?ask=... and stripping ?companion=...
  function parse() {
    const [path, query = ""] = location.hash.split("?");
    if (query) {
      const params = new URLSearchParams(query);
      let mutated = false;
      if (params.has("ask")) {
        const ask = params.get("ask");
        if (ask) {
          try { sessionStorage.setItem("lemanthink-prefill-ask", ask.slice(0, 2000)); } catch { /* storage blocked */ }
        }
        params.delete("ask");
        mutated = true;
      }
      if (params.has("companion")) {
        params.delete("companion");
        mutated = true;
      }
      if (mutated) {
        const rest = params.toString();
        history.replaceState(null, "", `${location.pathname}${location.search}${path}${rest ? `?${rest}` : ""}`);
      }
    }
    const m = path.match(/^#\/(c|p|e|a)\/([\w-]+)(?:\/([\w-]+))?\/?$/);
    if (m) return { name: { c: "course", p: "page", e: "exam", a: "attempt" }[m[1]], id: m[2], tab: m[3] || null };
    return { name: "courses", id: null, tab: null };
  }

  async function route() {
    const token = ++routeToken;
    const next = parse();

    if (location.hash !== "" && next.name === "courses" && location.hash !== "#/") {
      history.replaceState(null, "", "#/");
    }

    // Course routes:
    //   #/c/:id/ta       -> streamlined warm-light Faculty Command Center (no legacy 6-tab bar)
    //   #/c/:id[/:tab]   -> Spatial Study Desk on canvas / atlas / reader / practice surface
    if (next.name === "course" && next.tab !== "ta") {
      const targetSurface = TAB_TO_SURFACE[next.tab] || "canvas";
      const liveDesk = bus.last("desk");
      // Already on the Spatial Desk for this same course: switch surface instantaneously without reloading the page.
      if (current.name === "page" && liveDesk?.state === "mounted" && liveDesk.courseId === next.id && current.id) {
        history.replaceState(null, "", `#/p/${current.id}`);
        bus.emit("surface", { name: targetSurface, source: "shell" });
        return;
      }
      if (current.name === "page") await leavePage();
      if (token !== routeToken) return;
      const pageId = await deskPageFor(next.id);
      if (token !== routeToken) return;
      if (!pageId) {
        current = { name: "course", id: next.id, tab: next.tab };
        show("course");
        views.course.replaceChildren(
          h("div", { class: "view-inner faculty-view" },
            h("p", { class: "view-error" }, S.notFoundCourse),
            h("a", { class: "btn", href: "#/" }, S.courses))
        );
        window.dispatchEvent(new CustomEvent("lt:view-rendered"));
        return;
      }
      bus.emit("desk:want-surface", { name: targetSurface, courseId: next.id });
      history.replaceState(null, "", `#/p/${pageId}`);
      current = { name: "page", id: pageId, tab: null };
      show("page");
      try {
        await openPage(pageId);
      } catch (err) {
        if (token !== routeToken) return;
        if (err?.status === 404) {
          forgetPage();
          deskPages.delete(next.id);
        }
        current = { name: null, id: null, tab: null };
        history.replaceState(null, "", "#/");
        route();
      }
      return;
    }

    if (current.name === "page") await leavePage();
    if (token !== routeToken) return;

    current = next;
    if (next.name === "courses") {
      show("courses");
      await renderLobbyHome(views.courses, go);
    } else if (next.name === "attempt") {
      show("attempt");
      await renderAttempt(views.attempt, next.id, go);
    } else if (next.name === "exam") {
      show("exam");
      await renderExam(views.exam, next.id);
    } else if (next.name === "course" && next.tab === "ta") {
      show("course");
      await renderFacultyView(views.course, next.id, go);
    } else {
      show("page");
      try {
        await openPage(next.id);
      } catch (err) {
        if (token !== routeToken) return;
        // On a paired iPad companion session, show a crisp re-scan message instead of bouncing to Lobby.
        if (getCompanionToken()) {
          show("course");
          views.course.replaceChildren(
            h("div", { class: "view-inner companion-expired-view" },
              h("p", { class: "view-error" }, err?.message || S.lt.companion.expired))
          );
          return;
        }
        if (err?.status === 404) {
          forgetPage();
          deskPages.clear();
        }
        current = { name: null, id: null, tab: null };
        history.replaceState(null, "", "#/");
        route();
      }
    }
  }

  window.addEventListener("hashchange", route);
  route();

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
    { label: S.lt.home.persona, className: "persona-switch" }
  );
}

const paletteTrigger = () => h("button", {
  type: "button", class: "cmdk-trigger", "aria-label": S.lt.palette.open,
  onclick: () => window.dispatchEvent(new CustomEvent("lt:palette"))
}, h("span", { class: "cmdk-glyph", "aria-hidden": "true" }, "⌕"), h("span", { class: "cmdk-text" }, S.lt.palette.placeholder), kbd(S.lt.palette.hint));

// ---------- Home: Spatial Lobby (deskLobby.js only) ----------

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
          await api(`/api/courses/${encodeURIComponent(course.id)}`, { method: "DELETE" });
          deskPages.delete(course.id);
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
                  await api(`/api/courses/${encodeURIComponent(course.id)}`, { method: "PATCH", body: { title } });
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

async function renderLobbyHome(root, go) {
  const reload = () => renderLobbyHome(root, go);
  const openSync = () => {
    openMoodleSyncModal({
      onSynced: (res) => {
        const cid = res?.course?.id;
        if (cid) {
          deskPages.delete(cid);
          go(`#/c/${cid}`);
        } else {
          reload();
        }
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
  } catch (err) {
    console.error("[shell] renderLobby failed", err);
    root.replaceChildren(
      h("div", { class: "view-inner" },
        h("p", { class: "view-error" }, err?.message || S.courseLoadFailed),
        h("button", { type: "button", class: "btn primary", onclick: reload }, S.retry))
    );
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
  }
}

// ---------- Streamlined Warm-Light Faculty Command Center (#/c/<id>/ta) ----------

async function renderFacultyView(root, courseId, go) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let tree;
  try {
    tree = await api(`/api/courses/${encodeURIComponent(courseId)}`);
  } catch (err) {
    root.replaceChildren(
      h("div", { class: "view-inner faculty-view" },
        h("p", { class: "view-error" }, err.status === 404 ? S.notFoundCourse : err.message),
        h("a", { class: "btn", href: "#/" }, S.courses))
    );
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
    return;
  }

  const brandHome = h("a", { class: "brand-home-link", href: "#/", title: S.courses }, createBrandLockup({ compact: true, subtitle: null }));
  const switcher = h("select", {
    class: "course-switch",
    "aria-label": S.lt.home.courseSwitch,
    onchange: (e) => e.target.value && go(`#/c/${e.target.value}/ta`)
  }, h("option", { value: courseId, selected: true }, tree.course.title));
  api("/api/courses").then(({ courses }) => {
    for (const c of courses || []) {
      if (c.id !== courseId) switcher.append(h("option", { value: c.id }, c.title));
    }
  }).catch(() => {});

  const backToDesk = h("a", { class: "btn small ghost faculty-back-desk", href: `#/c/${courseId}` }, "← ", S.lt.desk.backToDesk);

  root.replaceChildren(
    h("div", { class: "view-inner faculty-view" },
      h("header", { class: "faculty-shell-bar" },
        h("div", { class: "ccb-left" },
          brandHome,
          h("span", { class: "head-sep", "aria-hidden": "true" }, "/"),
          switcher,
          backToDesk),
        paletteTrigger(),
        h("div", { class: "ccb-right" },
          personaSwitch((v) => { if (v === "student") go(`#/c/${courseId}`); }),
          h("span", { class: "metrics-slot", "data-metrics-slot": "1" }))),
      renderTaDashboard(courseId, { courseTitle: tree.course.title }))
  );
  window.dispatchEvent(new CustomEvent("lt:view-rendered"));
}
