// Page view glue: loads a page into the Board, autosaves it, and drives the breadcrumb
// (course > notebook > page title, previous/next/new page, save status).
import { api } from "./api.js";
import { S } from "./strings.js";
import { rememberPage } from "./shell.js";

const SAVE_DELAY_MS = 1500;
const RETRY_MS = 5000;
const KEEPALIVE_MAX = 60 * 1024; // browsers reject keepalive bodies above ~64 KB

// getExtra() returns top-level doc keys saved with the page (the tutor conversation history).
// onPageLoaded(doc) lets the app restore that extra state.
export function createPageView({ board, getExtra = () => ({}), onPageLoaded = () => {}, onMessage = () => {} }) {
  const $ = (id) => document.getElementById(id);
  const els = {
    back: $("crumb-back"),
    course: $("crumb-course"),
    notebook: $("crumb-notebook"),
    title: $("crumb-title"),
    prev: $("prev-page"),
    next: $("next-page"),
    add: $("new-page"),
    status: $("save-status")
  };

  let pageId = null;
  let courseId = null;
  let rev = 0;
  let nav = { prevId: null, nextId: null, notebookId: null };
  let savedTitle = "";
  let dirty = false;
  let inFlight = null;
  let saveTimer = 0;
  let retryTimer = 0;

  const setStatus = (text, state = "") => {
    els.status.textContent = text;
    els.status.dataset.state = state;
  };

  function markDirty() {
    if (!pageId) return;
    dirty = true;
    setStatus(S.saving, "saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(), SAVE_DELAY_MS);
  }

  // Sends the document if it changed. Only one request at a time; changes made meanwhile are sent after.
  async function save({ keepalive = false } = {}) {
    if (!pageId || !dirty || inFlight) return inFlight;
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    const id = pageId;
    dirty = false;
    const json = JSON.stringify({ rev, doc: board.serialize(getExtra()) });
    const request = api(`/api/pages/${id}`, {
      method: "PUT",
      raw: json,
      headers: { "Content-Type": "application/json" },
      keepalive: keepalive && json.length < KEEPALIVE_MAX
    });
    inFlight = request
      .then((res) => {
        if (pageId !== id) return;
        rev = res.rev;
        if (!dirty) setStatus(S.saved, "saved");
      })
      .catch((err) => {
        if (pageId !== id) return;
        if (err.status === 409) {
          // Another tab saved this page: take its version.
          dirty = false;
          onMessage(S.pageChangedElsewhere);
          open(id, { skipFlush: true }).catch(() => {});
          return;
        }
        dirty = true;
        setStatus(S.notSaved, "error");
        retryTimer = setTimeout(() => save(), RETRY_MS);
      })
      .finally(() => {
        inFlight = null;
        // Edits made during the request: send them soon (unless a retry is already scheduled).
        if (dirty && pageId === id && !retryTimer) saveTimer = setTimeout(() => save(), 300);
      });
    return inFlight;
  }

  // Saves everything pending and waits for it.
  async function flush() {
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    for (let i = 0; i < 3; i++) {
      if (inFlight) await inFlight;
      if (!dirty) break;
      await save();
    }
  }

  // Called by the shell when leaving the page view.
  async function leave() {
    await flush();
    pageId = null;
    courseId = null; // the HUD and palette must not keep scoping to the course of a page we left
    dirty = false;
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
  }

  async function open(id, { skipFlush = false } = {}) {
    if (!skipFlush) await flush();
    pageId = null; // edits while loading must not mark anything dirty
    dirty = false;
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    const data = await api(`/api/pages/${id}`);
    const page = data.page;
    board.resize();
    board.load(page.doc);
    pageId = id;
    courseId = page.courseId;
    rev = page.rev;
    nav = { prevId: data.prevId, nextId: data.nextId, notebookId: page.notebookId };
    savedTitle = page.title;
    els.back.href = `#/c/${page.courseId}/notebooks`;
    els.course.textContent = page.courseTitle;
    els.notebook.textContent = page.notebookTitle;
    els.title.textContent = page.title;
    els.prev.disabled = !data.prevId;
    els.next.disabled = !data.nextId;
    setStatus(S.saved, "saved");
    rememberPage(id);
    onPageLoaded(page.doc, page);
  }

  // ---------- breadcrumb controls ----------

  els.prev.addEventListener("click", () => nav.prevId && (location.hash = `#/p/${nav.prevId}`));
  els.next.addEventListener("click", () => nav.nextId && (location.hash = `#/p/${nav.nextId}`));
  els.add.addEventListener("click", async () => {
    if (!pageId) return;
    try {
      await flush();
      const { page } = await api(`/api/notebooks/${nav.notebookId}/pages`, { method: "POST", body: { after: pageId } });
      location.hash = `#/p/${page.id}`;
    } catch (err) {
      onMessage(err.message);
    }
  });

  async function commitTitle() {
    if (!pageId) return;
    const title = els.title.textContent.trim().slice(0, 120);
    els.title.textContent = title;
    if (title === savedTitle) return;
    try {
      await api(`/api/pages/${pageId}`, { method: "PATCH", body: { title } });
      savedTitle = title;
    } catch (err) {
      els.title.textContent = savedTitle;
      onMessage(err.message);
    }
  }
  els.title.addEventListener("blur", commitTitle);
  els.title.addEventListener("keydown", (e) => {
    e.stopPropagation(); // tool shortcuts (P, E, ...) must not fire while typing the title
    if (e.key === "Enter") {
      e.preventDefault();
      els.title.blur();
    } else if (e.key === "Escape") {
      els.title.textContent = savedTitle;
      els.title.blur();
    }
  });
  els.title.addEventListener("paste", (e) => {
    // Titles are plain text; do not let the page-level paste handler treat this as an image paste.
    e.stopPropagation();
    e.preventDefault();
    const text = (e.clipboardData?.getData("text/plain") || "").replace(/\s+/g, " ");
    document.execCommand("insertText", false, text);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save({ keepalive: true });
  });
  window.addEventListener("pagehide", () => save({ keepalive: true }));

  return { open, leave, flush, markDirty, getCourseId: () => courseId, getPageId: () => pageId };
}
