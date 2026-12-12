// Page view glue: loads a page into the Board, autosaves it, drives the breadcrumb
// (course > notebook > page title, previous/next/new page, save status), and maintains a
// real-time SSE live-sync channel (GET /api/pages/:id/stream + POST /api/pages/:id/sync)
// so iPad Companion strokes and Laptop Prof Hoo replies mirror live (<180ms) with zero 409 conflicts.
import { api, getCompanionToken as readApiCompanionToken } from "./api.js";
import { accessHeaders } from "./access.js";
import { S } from "./strings.js";
import { rememberPage } from "./shell.js";

const SAVE_DELAY_MS = 1500;
const SYNC_DELAY_MS = 180;
const RETRY_MS = 5000;
const KEEPALIVE_MAX = 60 * 1024; // browsers reject keepalive bodies above ~64 KB

function makeClientId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `lt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// getExtra() returns top-level doc keys saved with the page (e.g. exam state).
// onPageLoaded(doc, page) lets the app restore extra state.
// onPresence({ deviceCount, ipadCount }) updates the topbar live-companion badge.
// onRemoteDoc(doc, meta) fires whenever another device pushes a live SSE update.
export function createPageView({
  board,
  getExtra = () => ({}),
  onPageLoaded = () => {},
  onMessage = () => {},
  onPresence = () => {},
  onRemoteDoc = () => {},
  isCanvasOnly: isCanvasOnlyOpt = null,
  companion: companionOpt = null
}) {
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

  const clientId = makeClientId();
  let onPresenceCb = onPresence;
  let onRemoteDocCb = onRemoteDoc;

  let pageId = null;
  let courseId = null;
  let rev = 0;
  let nav = { prevId: null, nextId: null, notebookId: null };
  let savedTitle = "";
  let dirty = false;
  let inFlight = null;
  let saveTimer = 0;
  let retryTimer = 0;

  let es = null;
  let reconnectTimer = 0;
  let reconnectAttempt = 0;
  let syncSupported = true;
  let presence = { deviceCount: 0, ipadCount: 0 };

  const getUrlParams = () => new URLSearchParams(location.search);

  function getCompanionToken() {
    if (typeof companionOpt === "string" && companionOpt) return companionOpt;
    const fromApi = typeof readApiCompanionToken === "function" ? readApiCompanionToken() : "";
    if (fromApi) return fromApi;
    const fromUrl = getUrlParams().get("companion");
    if (fromUrl) return fromUrl;
    try {
      return sessionStorage.getItem("lt-companion-token") || "";
    } catch {
      return "";
    }
  }

  function isCanvasOnly() {
    if (typeof isCanvasOnlyOpt === "boolean") return isCanvasOnlyOpt;
    const params = getUrlParams();
    return (
      params.get("canvasOnly") === "1" ||
      params.get("device") === "ipad" ||
      Boolean(getCompanionToken()) ||
      document.body.classList.contains("canvas-only") ||
      document.body.classList.contains("companion-mode")
    );
  }

  function isLiveSyncActive() {
    return presence.deviceCount > 1 || isCanvasOnly();
  }

  function withCompanion(path) {
    const token = getCompanionToken();
    if (!token) return { path, headers: {} };
    const sep = path.includes("?") ? "&" : "?";
    return {
      path: `${path}${sep}companion=${encodeURIComponent(token)}`,
      headers: { "X-Companion-Token": token }
    };
  }

  const setStatus = (text, state = "") => {
    if (!els.status) return;
    els.status.textContent = text;
    els.status.dataset.state = state;
  };

  function emitPresence(next) {
    const normalized = {
      deviceCount: Math.max(0, Number(next?.deviceCount) || 0),
      ipadCount: Math.max(0, Number(next?.ipadCount) || 0)
    };
    const changed = normalized.deviceCount !== presence.deviceCount || normalized.ipadCount !== presence.ipadCount;
    presence = normalized;
    if (changed || normalized.deviceCount > 0) {
      try { onPresenceCb?.({ ...presence }); } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent("lt:presence", { detail: { pageId, ...presence } }));
    }
  }

  // ---------- SSE Live Sync Stream ----------

  function disconnectStream() {
    clearTimeout(reconnectTimer);
    reconnectTimer = 0;
    reconnectAttempt = 0;
    if (es) {
      try { es.close(); } catch { /* ignore */ }
      es = null;
    }
  }

  function connectStream(id) {
    disconnectStream();
    if (!id || typeof EventSource !== "function") return;

    const device = isCanvasOnly() ? "ipad" : "laptop";
    const q = new URLSearchParams({ clientId, device });
    const comp = getCompanionToken();
    if (comp) {
      q.set("companion", comp);
    } else {
      const code = accessHeaders()["X-Access-Code"];
      if (code) q.set("accessCode", code);
    }
    const streamUrl = `/api/pages/${encodeURIComponent(id)}/stream?${q.toString()}`;

    const stream = new EventSource(streamUrl);
    es = stream;

    stream.addEventListener("open", () => {
      if (es !== stream || pageId !== id) return;
      reconnectAttempt = 0;
    });

    stream.addEventListener("presence", (ev) => {
      if (es !== stream || pageId !== id) return;
      try {
        const data = JSON.parse(ev.data || "{}");
        emitPresence(data);
      } catch {
        // Ignore malformed event payload.
      }
    });

    stream.addEventListener("doc", (ev) => {
      if (es !== stream || pageId !== id) return;
      let payload;
      try {
        payload = JSON.parse(ev.data || "{}");
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object") return;
      if (payload.sourceClientId && payload.sourceClientId === clientId) return;
      if (Number.isFinite(payload.rev) && payload.rev < rev) return;

      if (Number.isFinite(payload.rev)) rev = payload.rev;
      if (typeof payload.title === "string" && payload.title !== savedTitle) {
        savedTitle = payload.title;
        if (els.title && document.activeElement !== els.title) {
          els.title.textContent = payload.title;
        }
      }
      if (payload.doc && typeof payload.doc === "object") {
        if (typeof board.applyRemoteDoc === "function") board.applyRemoteDoc(payload.doc);
        else board.load(payload.doc);
        try { onRemoteDocCb?.(payload.doc, payload); } catch { /* ignore */ }
        window.dispatchEvent(new CustomEvent("lt:remote-doc", { detail: { pageId: id, ...payload } }));
      }
    });

    stream.onerror = () => {
      if (es !== stream) return;
      try { stream.close(); } catch { /* ignore */ }
      es = null;
      if (pageId !== id) return;
      const delay = Math.min(10_000, Math.round(1000 * Math.pow(1.6, reconnectAttempt++)));
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (pageId === id) connectStream(id);
      }, delay);
    };
  }

  // ---------- autosave & live sync push ----------

  function markDirty() {
    if (!pageId) return;
    dirty = true;
    setStatus(S.saving, "saving");
    clearTimeout(saveTimer);
    const delay = isLiveSyncActive() ? SYNC_DELAY_MS : SAVE_DELAY_MS;
    saveTimer = setTimeout(() => save(), delay);
  }

  // Sends the document if it changed. Uses fast conflict-free POST /sync when paired/live,
  // falling back cleanly to PUT /api/pages/:id when solo or if /sync is unavailable.
  async function save({ keepalive = false } = {}) {
    if (!pageId || !dirty || inFlight) return inFlight;
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    const id = pageId;
    dirty = false;

    const useSync = isLiveSyncActive() && syncSupported;
    const doc = board.serialize(getExtra());
    const payload = useSync
      ? { doc, title: savedTitle, clientId, rev }
      : { rev, doc };
    const json = JSON.stringify(payload);
    const reqTarget = withCompanion(useSync ? `/api/pages/${id}/sync` : `/api/pages/${id}`);

    const request = api(reqTarget.path, {
      method: useSync ? "POST" : "PUT",
      raw: json,
      headers: {
        "Content-Type": "application/json",
        "X-Client-Id": clientId,
        ...reqTarget.headers
      },
      keepalive: keepalive && json.length < KEEPALIVE_MAX
    });

    inFlight = request
      .then((res) => {
        if (pageId !== id) return;
        if (Number.isFinite(res?.rev)) rev = res.rev;
        if (res?.presence) emitPresence(res.presence);
        if (res?.merged && res?.doc && typeof res.doc === "object") {
          if (typeof board.applyRemoteDoc === "function") board.applyRemoteDoc(res.doc);
          try { onRemoteDocCb?.(res.doc, { rev, merged: true, sourceClientId: "merge" }); } catch { /* ignore */ }
        }
        if (!dirty) setStatus(S.saved, "saved");
      })
      .catch((err) => {
        if (pageId !== id) return;
        if (useSync && (err.status === 404 || err.status === 405)) {
          // Graceful fallback when /sync endpoint is absent.
          syncSupported = false;
          dirty = true;
          saveTimer = setTimeout(() => save(), 50);
          return;
        }
        if (!useSync && err.status === 409) {
          if (isLiveSyncActive() && syncSupported) {
            dirty = true;
            saveTimer = setTimeout(() => save(), 50);
            return;
          }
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
        if (dirty && pageId === id && !retryTimer) {
          saveTimer = setTimeout(() => save(), isLiveSyncActive() ? SYNC_DELAY_MS : 300);
        }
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
    disconnectStream();
    pageId = null;
    courseId = null;
    dirty = false;
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    emitPresence({ deviceCount: 0, ipadCount: 0 });
  }

  async function open(id, { skipFlush = false } = {}) {
    if (!skipFlush) await flush();
    disconnectStream();
    pageId = null; // edits while loading must not mark anything dirty
    dirty = false;
    clearTimeout(saveTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;

    const reqTarget = withCompanion(`/api/pages/${id}`);
    const data = await api(reqTarget.path, { headers: reqTarget.headers });
    const page = data.page;
    board.resize();
    board.load(page.doc);
    pageId = id;
    courseId = page.courseId;
    rev = page.rev;
    nav = { prevId: data.prevId, nextId: data.nextId, notebookId: page.notebookId };
    savedTitle = page.title;
    if (els.back) els.back.href = `#/c/${page.courseId}/notebooks`;
    if (els.course) els.course.textContent = page.courseTitle;
    if (els.notebook) els.notebook.textContent = page.notebookTitle;
    if (els.title) els.title.textContent = page.title;
    if (els.prev) els.prev.disabled = !data.prevId;
    if (els.next) els.next.disabled = !data.nextId;
    setStatus(S.saved, "saved");
    rememberPage(id);
    connectStream(id);
    onPageLoaded(page.doc, page);
  }

  // ---------- breadcrumb controls ----------

  els.prev?.addEventListener("click", () => nav.prevId && (location.hash = `#/p/${nav.prevId}`));
  els.next?.addEventListener("click", () => nav.nextId && (location.hash = `#/p/${nav.nextId}`));
  els.add?.addEventListener("click", async () => {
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
    if (!pageId || !els.title) return;
    const title = els.title.textContent.trim().slice(0, 120);
    els.title.textContent = title;
    if (title === savedTitle) return;
    try {
      const reqTarget = withCompanion(`/api/pages/${pageId}`);
      await api(reqTarget.path, { method: "PATCH", body: { title }, headers: reqTarget.headers });
      savedTitle = title;
      if (isLiveSyncActive()) markDirty();
    } catch (err) {
      els.title.textContent = savedTitle;
      onMessage(err.message);
    }
  }
  els.title?.addEventListener("blur", commitTitle);
  els.title?.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      els.title.blur();
    } else if (e.key === "Escape") {
      els.title.textContent = savedTitle;
      els.title.blur();
    }
  });
  els.title?.addEventListener("paste", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const text = (e.clipboardData?.getData("text/plain") || "").replace(/\s+/g, " ");
    document.execCommand("insertText", false, text);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save({ keepalive: true });
  });
  window.addEventListener("pagehide", () => {
    save({ keepalive: true });
    disconnectStream();
  });

  return {
    open,
    leave,
    flush,
    markDirty,
    getCourseId: () => courseId,
    getPageId: () => pageId,
    getClientId: () => clientId,
    getPresence: () => ({ ...presence }),
    setOnPresence: (fn) => { onPresenceCb = fn; },
    setOnRemoteDoc: (fn) => { onRemoteDocCb = fn; }
  };
}
