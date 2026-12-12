// Course Reference drawer for the whiteboard (the #slide-picker element, docked on the right beside the canvas).
// Browse: document list (slides, Moodle notes, exercises, exams) + page thumbnails + live hybrid course search.
// Reader: the shared course reader (slide image / AI notes / Moodle lecture notes) with ←/→ paging,
// "Ask Prof Hoo about this" (pins the slide to the next message in Laptop AND Stylus mode) and "Pin to canvas".
// The width is resizable (persisted) and the drawer is locked shut during closed-book exams.
import { api } from "./api.js";
import { S } from "./strings.js";
import { h } from "./ui.js";
import { createCourseReader, courseDocuments, forgetDocuments, renderHits, openHit } from "./courseReader.js";

const WIDTH_KEY = "lt-ref-width";
const C = () => S.lt.reader;

export function createSlidePicker({ panelEl, getCourseId, viewer = null, onOpen = null, onAsk = null, onPin = null, onToggle = null }) {
  let loadedFor = null;
  let docs = [];
  let currentDoc = null;
  let mode = "browse";   // browse | reader
  let locked = false;
  let searchTimer = 0;
  let searchSeq = 0;

  const reader = createCourseReader({
    getCourseId,
    onAsk: (ref) => onAsk?.(ref),
    onPin: (img) => onPin?.(img)
  });

  const searchInput = h("input", { type: "search", class: "text-input ref-search", placeholder: C().searchPlaceholder, "aria-label": S.search });
  const docList = h("div", { class: "ref-docs", role: "tablist" });
  const note = h("p", { class: "picker-note muted" });
  const grid = h("div", { class: "thumbs" });
  const results = h("div", { class: "ref-results", hidden: true });
  const backBtn = h("button", { type: "button", class: "btn small ghost", onclick: () => setMode("browse") }, "← ", C().allSources);
  const browse = h("div", { class: "ref-browse" }, docList, note, results, grid);
  const readerWrap = h("div", { class: "ref-reader", hidden: true }, backBtn, reader.el);
  const closeBtn = h("button", { type: "button", class: "icon-btn small", id: "slide-picker-close", "aria-label": S.ui.close }, "×");
  const handle = h("div", { class: "ref-resize", role: "separator", "aria-orientation": "vertical", "aria-label": C().resize });

  panelEl.classList.add("ref-drawer");
  panelEl.replaceChildren(handle,
    h("div", { class: "ref-head" },
      h("div", {}, h("span", { class: "eyebrow" }, C().eyebrow), h("h2", {}, S.ui.courseSlides)),
      closeBtn),
    searchInput, browse, readerWrap);

  // ---- width (resizable, persisted) ----
  const applyWidth = (w) => {
    const clamped = Math.round(Math.max(320, Math.min(window.innerWidth * 0.5, w)));
    document.documentElement.style.setProperty("--ref-w", `${clamped}px`);
    return clamped;
  };
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved > 0) applyWidth(saved);
  } catch {
    // default width from CSS
  }
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => applyWidth(window.innerWidth - ev.clientX);
    const up = (ev) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      try { localStorage.setItem(WIDTH_KEY, String(applyWidth(window.innerWidth - ev.clientX))); } catch { /* ignore */ }
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });

  function setMode(m) {
    mode = m;
    browse.hidden = m !== "browse";
    readerWrap.hidden = m !== "reader";
  }

  function paintDocs() {
    const groups = [["slides", C().groupSlides], ["notes", C().groupNotes], ["exercise", C().groupExercises], ["exam", C().groupExams], ["other", C().groupOther]];
    const groupOf = (d) => (d.source === "moodle" ? "notes" : d.type === "slides" ? "slides" : d.type === "notes" ? "notes" : /exercise|solution/.test(d.type || "") ? "exercise" : /exam/.test(d.type || "") ? "exam" : "other");
    docList.replaceChildren(...groups.flatMap(([g, label]) => {
      const list = docs.filter((d) => groupOf(d) === g);
      if (!list.length) return [];
      return [h("span", { class: "ref-group" }, label), ...list.map((d) => h("button", {
        type: "button", class: `ref-doc${currentDoc?.id === d.id ? " on" : ""}`, role: "tab", "aria-selected": String(currentDoc?.id === d.id),
        onclick: () => pickDoc(d)
      }, h("span", { class: "rd-name" }, d.title), h("span", { class: "rd-count num" }, d.source === "moodle" ? C().moodle : d.pageCount ? `${d.pageCount} p.` : "")))];
    }));
  }

  async function loadDocuments() {
    const courseId = getCourseId();
    if (!courseId || loadedFor === courseId) return;
    loadedFor = courseId;
    note.textContent = "…";
    grid.replaceChildren();
    try {
      forgetDocuments(courseId);
      docs = await courseDocuments(courseId, { fresh: true });
      note.textContent = docs.length ? "" : S.noSlides;
      currentDoc = docs.find((d) => d.hasPages) || docs[0] || null;
      paintDocs();
      if (currentDoc) await pickDoc(currentDoc);
    } catch (e) {
      note.textContent = e.message;
      loadedFor = null;
    }
  }

  async function pickDoc(d) {
    currentDoc = d;
    paintDocs();
    if (d.source === "moodle" || d.hasPages === false) {
      grid.replaceChildren();
      setMode("reader");
      await reader.open({ documentId: d.id, page: 1 });
      return;
    }
    try {
      const { pages } = await api(`/api/courses/${getCourseId()}/slides?documentId=${encodeURIComponent(d.id)}`);
      if (currentDoc !== d) return;
      grid.replaceChildren(...pages.map((p) => h("button", {
        type: "button", class: "thumb", title: p.title || `p. ${p.page}`,
        onclick: () => openPage(d.id, p.page)
      }, h("img", { loading: "lazy", src: p.imageUrl, alt: p.title || "" }), h("span", { class: "num" }, String(p.page)))));
      if (!pages.length) {
        setMode("reader");
        await reader.open({ documentId: d.id, page: 1 });
      }
    } catch (e) {
      note.textContent = e.message;
    }
  }

  async function openPage(documentId, page) {
    setMode("reader");
    await reader.open({ documentId, page });
  }

  // ---- live hybrid search ----
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q.length < 2) {
      results.hidden = true;
      grid.hidden = false;
      return;
    }
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      results.hidden = false;
      grid.hidden = true;
      setMode("browse");
      results.replaceChildren(h("p", { class: "muted" }, "…"));
      try {
        const { results: hits } = await api(`/api/courses/${getCourseId()}/search`, { method: "POST", body: { query: q, k: 10 } });
        if (seq !== searchSeq) return;
        results.replaceChildren(renderHits(hits, (r) => { setMode("reader"); openHit(reader, r); }));
      } catch (e) {
        if (seq === searchSeq) results.replaceChildren(h("p", { class: "muted" }, e.message));
      }
    }, 220);
  });

  function setOpen(open) {
    if (open && locked) return;
    panelEl.hidden = !open;
    document.body.classList.toggle("ref-open", open);
    onToggle?.(open);
    if (open) {
      onOpen?.();
      loadDocuments();
    }
  }

  closeBtn.addEventListener("click", () => setOpen(false));

  return {
    toggle() {
      setOpen(panelEl.hidden);
    },
    open: () => setOpen(true),
    close: () => setOpen(false),
    isOpen: () => !panelEl.hidden,
    // Opens a specific page (source chips, ⌘K, slide links).
    async show(ref) {
      if (locked) return viewer?.open(ref);
      setOpen(true);
      setMode("reader");
      await reader.open(ref);
      return null;
    },
    showHit(r) {
      setOpen(true);
      setMode("reader");
      openHit(reader, r);
    },
    // ←/→ paging while the reader is visible.
    handleKey(e) {
      if (panelEl.hidden || mode !== "reader") return false;
      if (e.key === "ArrowRight") { reader.next(); return true; }
      if (e.key === "ArrowLeft") { reader.prev(); return true; }
      if (e.key.toLowerCase() === "p" && !e.metaKey && !e.ctrlKey) {
        const ref = reader.current();
        if (ref) onAsk?.(ref);
        return true;
      }
      return false;
    },
    setLocked(v) {
      locked = Boolean(v);
      if (locked) setOpen(false);
    },
    focusSearch() {
      setOpen(true);
      setTimeout(() => searchInput.focus(), 50);
    },
    // The page changed: reload the list the next time the drawer opens (it stays open across pages of a course).
    reset() {
      const cid = getCourseId();
      if (cid !== loadedFor) {
        loadedFor = null;
        if (!panelEl.hidden) loadDocuments();
      }
    }
  };
}
