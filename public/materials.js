// Interactive Materials Library ("Luminous Swiss Instrument" split-studio):
// Left: upload drop zone, debounced hybrid course search (POST /search -> renderHits), segmented filter
//       (All | Lectures | Slides | Moodle | Exercises), clickable document list with fingerprint-guarded
//       keyed polling (zero DOM shredding!), and Integrated Exercises Browser with 1-click Solve on Whiteboard.
// Right: docked Course Reader (createCourseReader) handling both PDF slides (+ AI Notes) and Moodle Markdown
//        lecture notes with zero 404s.
import { setError, errorHint } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";
import { h, led, eyebrow, segmented, flash, launchWhiteboard } from "./ui.js";
import { createCourseReader, renderHits, openHit, forgetDocuments } from "./courseReader.js";

const TYPES = [
  "slides",
  "exercises",
  "solutions",
  "exercises_with_solutions",
  "past_exam",
  "past_exam_solutions",
  "notes",
  "other"
];
const POLL_MS = 2000;

const SOURCE_LABELS = {
  past_exam: "Past exam",
  past_exam_solutions: "Past exam",
  exercises: "Exercise sheet",
  exercises_with_solutions: "Exercise sheet",
  solutions: "Solutions",
  slides: "Slides",
  notes: "Notes"
};

function statusText(d) {
  if (d.status === "ready") {
    if (d.source === "moodle") return `Moodle · ${d.pageCount || 1} section${d.pageCount === 1 ? "" : "s"}`;
    return S.docReady(d.pageCount);
  }
  if (d.status === "failed") return S.docFailed(d.error || "");
  const j = d.job;
  const pages = d.pagesDone ?? 0;
  if (j?.stage === "prepare" || !j) return S.stagePrepare;
  if (j.stage === "render") return S.stageRender(pages, d.pageCount);
  if (j.stage === "classify") return S.stageClassify;
  if (j.stage === "extract") return S.stageExtract(pages, d.pageCount);
  return S.stagePrepare;
}

function docFingerprint(d) {
  return [
    d.id,
    d.status,
    d.pageCount ?? "",
    d.pagesDone ?? "",
    d.job?.stage ?? "",
    d.type || "",
    d.title || "",
    d.source || "",
    d.unreadPages ?? 0,
    d.error || ""
  ].join(":");
}

function listFingerprint(docs) {
  return docs.map(docFingerprint).join("|");
}

function matchesFilter(d, filter) {
  if (filter === "all") return true;
  if (filter === "moodle") return d.source === "moodle";
  if (filter === "slides") return d.type === "slides";
  if (filter === "lectures") return d.type === "notes" || (d.source === "moodle" && d.type !== "exercises");
  if (filter === "exercises") return /exercise|solution|exam/.test(d.type || "");
  return true;
}

function formatPages(pages) {
  if (!Array.isArray(pages) || !pages.length) return "";
  const nums = [...new Set(pages.map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  if (!nums.length) return "";
  if (nums.length === 1) return `p. ${nums[0]}`;
  return `pp. ${nums[0]}–${nums[nums.length - 1]}`;
}

export function renderMaterials(courseId, { go = null, openWhiteboard = null } = {}) {
  const root = h("section", { class: "materials" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const listEl = h("ul", { class: "doc-list" });
  const emptyNote = h("p", { class: "view-note" }, S.noMaterials);
  const exercisesSection = h("section", { class: "mat-exercises", hidden: true });
  const searchResultsEl = h("div", { class: "mat-search-results lt-card", hidden: true });

  let timer = null;
  let uploading = 0;
  let currentDocs = [];
  let currentExercises = [];
  let activeFilter = "all";
  let lastListFp = null;
  let lastReadyKey = null;
  let lastFilterKey = null;
  let selectedDocId = null;
  let searchTimer = 0;
  let searchSeq = 0;

  // Keyed per-document row cache so live progress updates never shred open <select> menus or delete confirms.
  const rowCache = new Map(); // docId -> { el, structureKey, statusEl, progressEl, updateStatus(d), setSelected(bool) }

  const showError = (e) => setError(errorEl, e);

  // ---------- Right Docked Course Reader ----------
  const readerPane = h("aside", { class: "mat-reader-pane lt-card", hidden: true, "aria-label": S.lt.reader.eyebrow });

  function closeReader() {
    selectedDocId = null;
    readerPane.hidden = true;
    studio.classList.remove("reader-open");
    for (const entry of rowCache.values()) entry.setSelected(false);
  }

  const reader = createCourseReader({
    getCourseId: () => courseId,
    onAsk: (ref) => launchWhiteboard({
      courseId,
      prompt: ref.kind === "slide"
        ? `Help me understand "${ref.documentTitle || "this slide"}" (p. ${ref.page}${ref.title ? `: ${ref.title}` : ""}) step by step without giving away any final exercise answers.`
        : `Help me understand the key concepts in "${ref.documentTitle || ref.title || "these lecture notes"}" step by step.`,
      mode: "ask",
      from: "materials",
      openWhiteboard,
      go
    }),
    onClose: closeReader
  });
  readerPane.append(reader.el);

  function syncSelectedRows() {
    for (const [id, entry] of rowCache.entries()) {
      entry.setSelected(id === selectedDocId);
    }
  }

  function openReaderDoc(d, page = 1) {
    if (!d) return;
    if (d.status !== "ready") {
      flash(d.status === "failed" ? S.docFailed(d.error || "") : "Still processing — preview opens once ready.");
      return;
    }
    selectedDocId = d.id;
    readerPane.hidden = false;
    studio.classList.add("reader-open");
    syncSelectedRows();
    reader.open({ documentId: d.id, page, documentTitle: d.title || d.filename });
  }

  function openReaderHit(hit) {
    selectedDocId = hit?.ref?.documentId || null;
    readerPane.hidden = false;
    studio.classList.add("reader-open");
    syncSelectedRows();
    openHit(reader, hit);
  }

  // Keyboard navigation while docked reader is visible (auto-detaches when panel unmounts).
  const onKey = (e) => {
    if (!root.isConnected) {
      window.removeEventListener("keydown", onKey);
      return;
    }
    if (readerPane.hidden) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "Escape") {
      closeReader();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      reader.next();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      reader.prev();
    }
  };
  window.addEventListener("keydown", onKey);

  // ---------- Hybrid Course Search Bar ----------
  const searchClearBtn = h("button", {
    type: "button",
    class: "icon-btn small mat-search-clear",
    hidden: true,
    "aria-label": S.ui.close,
    onclick: () => {
      searchInput.value = "";
      searchClearBtn.hidden = true;
      searchResultsEl.hidden = true;
      searchSeq++;
      searchInput.focus();
    }
  }, "×");

  const searchInput = h("input", {
    type: "search",
    class: "text-input mat-search-input",
    placeholder: S.lt.reader.searchPlaceholder || S.searchPlaceholder,
    "aria-label": S.search
  });

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    searchClearBtn.hidden = !q;
    if (q.length < 2) {
      searchSeq++;
      searchResultsEl.hidden = true;
      return;
    }
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      searchResultsEl.hidden = false;
      searchResultsEl.replaceChildren(
        h("div", { class: "mat-search-head" }, eyebrow("HYBRID COURSE SEARCH"), h("span", { class: "muted" }, "Searching…"))
      );
      try {
        const { results = [] } = await api(`/api/courses/${encodeURIComponent(courseId)}/search`, {
          method: "POST",
          body: { query: q, k: 12 }
        });
        if (seq !== searchSeq || !root.isConnected) return;
        searchResultsEl.replaceChildren(
          h(
            "div",
            { class: "mat-search-head" },
            eyebrow(`HYBRID SEARCH · ${results.length} HIT${results.length === 1 ? "" : "S"}`),
            h("span", { class: "muted" }, "Click any result to open in the Course Reader")
          ),
          renderHits(results, (hit) => openReaderHit(hit))
        );
      } catch (err) {
        if (seq !== searchSeq || !root.isConnected) return;
        searchResultsEl.replaceChildren(h("p", { class: "view-error" }, err.message));
      }
    }, 220);
  });

  const searchBar = h(
    "div",
    { class: "mat-search-bar" },
    h("span", { class: "mat-search-glyph", "aria-hidden": "true" }, "⌕"),
    searchInput,
    searchClearBtn
  );

  // ---------- Segmented Filter Bar ----------
  const filterSlot = h("div", { class: "mat-filters" });

  function renderFilters({ force = false } = {}) {
    const counts = {
      all: currentDocs.length,
      lectures: currentDocs.filter((d) => matchesFilter(d, "lectures")).length,
      slides: currentDocs.filter((d) => matchesFilter(d, "slides")).length,
      moodle: currentDocs.filter((d) => matchesFilter(d, "moodle")).length,
      exercises: currentExercises.length || currentDocs.filter((d) => matchesFilter(d, "exercises")).length
    };
    const key = `${activeFilter}:${counts.all}:${counts.lectures}:${counts.slides}:${counts.moodle}:${counts.exercises}`;
    if (!force && key === lastFilterKey) return;
    lastFilterKey = key;
    const seg = segmented(
      [
        { value: "all", label: "All", badge: counts.all },
        { value: "lectures", label: "Lectures", badge: counts.lectures || null },
        { value: "slides", label: "Slides", badge: counts.slides || null },
        { value: "moodle", label: "Moodle", badge: counts.moodle || null },
        { value: "exercises", label: "Exercises", badge: counts.exercises || null }
      ],
      activeFilter,
      (v) => {
        activeFilter = v;
        lastFilterKey = null;
        renderDocsFiltered();
        renderExercisesBrowser();
      },
      { label: "Filter course materials", className: "mat-seg" }
    );
    filterSlot.replaceChildren(seg);
  }

  // ---------- Document Rows (Keyed, Zero DOM Shredding) ----------
  function buildDocRow(d) {
    const typeSelect = h(
      "select",
      {
        class: "doc-type",
        "aria-label": S.docType,
        onclick: (e) => e.stopPropagation(),
        onchange: async (e) => {
          e.stopPropagation();
          try {
            await api(`/api/documents/${encodeURIComponent(d.id)}`, { method: "PATCH", body: { type: e.target.value } });
            forgetDocuments(courseId);
            flash("Document type updated.");
            refresh({ force: true });
          } catch (err) {
            showError(err);
          }
        }
      },
      TYPES.map((t) => h("option", { value: t, selected: t === d.type }, S.docTypes[t]))
    );

    const del = h("span", { class: "more", onclick: (e) => e.stopPropagation() });
    const delBtn = h(
      "button",
      {
        type: "button",
        class: "icon-btn small",
        "aria-label": S.delete,
        onclick: (e) => {
          e.stopPropagation();
          del.replaceChildren(
            h(
              "span",
              { class: "confirm" },
              S.confirmDeleteDoc(d.title || d.filename),
              " ",
              h(
                "button",
                {
                  type: "button",
                  class: "btn danger small",
                  onclick: async (ev) => {
                    ev.stopPropagation();
                    try {
                      await api(`/api/documents/${encodeURIComponent(d.id)}`, { method: "DELETE" });
                      forgetDocuments(courseId);
                      if (selectedDocId === d.id) closeReader();
                      flash("Document deleted.");
                      refresh({ force: true });
                    } catch (err) {
                      showError(err);
                    }
                  }
                },
                S.delete
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn small",
                  onclick: (ev) => {
                    ev.stopPropagation();
                    del.replaceChildren(delBtn);
                  }
                },
                S.cancel
              )
            )
          );
        }
      },
      "×"
    );
    del.append(delBtn);

    const retryBtn = h(
      "button",
      {
        type: "button",
        class: "btn small",
        onclick: async (e) => {
          e.stopPropagation();
          try {
            await api(`/api/documents/${encodeURIComponent(d.id)}/retry`, { method: "POST" });
            forgetDocuments(courseId);
            refresh({ force: true });
          } catch (err) {
            showError(err);
          }
        }
      },
      S.retry
    );

    const busy = d.status === "queued" || d.status === "processing";
    const isMoodle = d.source === "moodle";
    const ext = isMoodle
      ? "MDL"
      : (String(d.filename || "").match(/\.([a-z0-9]{2,5})$/i)?.[1] || "DOC").toUpperCase();

    const statusEl = h("span", { class: "doc-status" }, statusText(d));
    const progressEl = busy
      ? h("progress", { max: d.pageCount || 1, value: d.pagesDone ?? 0, hidden: !d.pageCount })
      : null;

    const previewBtn = d.status === "ready"
      ? h("span", { class: "doc-open-cue", "aria-hidden": "true" }, "Read →")
      : null;

    const el = h(
      "li",
      {
        class: `doc-row ${d.status}${isMoodle ? " is-moodle" : ""}${d.status === "ready" ? " clickable" : ""}${selectedDocId === d.id ? " selected" : ""}`,
        tabindex: d.status === "ready" ? "0" : null,
        "aria-current": selectedDocId === d.id ? "true" : null,
        onclick: () => openReaderDoc(d),
        onkeydown: (e) => {
          if (e.target !== el) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openReaderDoc(d);
          }
        }
      },
      h("span", { class: `doc-badge${isMoodle ? " moodle" : ""}`, "aria-hidden": "true" }, ext),
      h(
        "div",
        { class: "doc-main" },
        h(
          "div",
          { class: "doc-title-line" },
          h("span", { class: "doc-name", title: d.filename }, d.title || d.filename),
          isMoodle ? h("span", { class: "mat-source-chip moodle" }, led("cobalt"), S.lt.reader.moodle) : null
        ),
        statusEl,
        d.status === "failed" && errorHint(d.error)
          ? h("span", { class: "doc-warn" }, "What to do: ", errorHint(d.error))
          : null,
        d.status === "ready" && d.unreadPages
          ? h(
              "span",
              { class: "doc-warn" },
              `⚠ ${d.unreadPages} of ${d.pageCount} pages could not be read by the AI; only their plain text is used.`,
              d.readError ? ` Reason: ${d.readError}` : ""
            )
          : null,
        progressEl
      ),
      previewBtn,
      typeSelect,
      d.status === "failed" || (d.status === "ready" && d.unreadPages) ? retryBtn : null,
      del
    );

    const structureKey = `${d.status}|${d.type}|${d.title}|${d.source}|${d.unreadPages}|${d.error || ""}`;
    return {
      el,
      structureKey,
      statusEl,
      progressEl,
      updateProgress(nextDoc) {
        statusEl.textContent = statusText(nextDoc);
        if (progressEl) {
          progressEl.max = nextDoc.pageCount || 1;
          progressEl.value = nextDoc.pagesDone ?? 0;
          progressEl.hidden = !nextDoc.pageCount;
        }
      },
      setSelected(on) {
        el.classList.toggle("selected", on);
        if (on) el.setAttribute("aria-current", "true");
        else el.removeAttribute("aria-current");
      }
    };
  }

  function renderDocsFiltered() {
    const visible = currentDocs.filter((d) => matchesFilter(d, activeFilter));
    const activeIds = new Set(currentDocs.map((d) => d.id));
    for (const id of rowCache.keys()) {
      if (!activeIds.has(id)) rowCache.delete(id);
    }

    const nodes = visible.map((d) => {
      const nextStructureKey = `${d.status}|${d.type}|${d.title}|${d.source}|${d.unreadPages}|${d.error || ""}`;
      const existing = rowCache.get(d.id);
      if (existing && existing.structureKey === nextStructureKey) {
        existing.updateProgress(d);
        existing.setSelected(d.id === selectedDocId);
        return existing.el;
      }
      const created = buildDocRow(d);
      rowCache.set(d.id, created);
      return created.el;
    });

    // Reconcile list children in order without unnecessarily detaching unchanged DOM nodes.
    let sameOrder = listEl.children.length === nodes.length;
    if (sameOrder) {
      for (let i = 0; i < nodes.length; i++) {
        if (listEl.children[i] !== nodes[i]) {
          sameOrder = false;
          break;
        }
      }
    }
    if (!sameOrder) listEl.replaceChildren(...nodes);

    if (!currentDocs.length) {
      emptyNote.textContent = S.noMaterials;
      emptyNote.hidden = false;
    } else if (!visible.length && activeFilter !== "exercises") {
      emptyNote.textContent = `No documents in "${activeFilter}" yet.`;
      emptyNote.hidden = false;
    } else {
      emptyNote.hidden = true;
    }
  }

  // ---------- Integrated Exercises Browser ----------
  function renderExercisesBrowser() {
    const show = activeFilter === "exercises" || (activeFilter === "all" && currentExercises.length > 0);
    exercisesSection.hidden = !show;
    if (!show) return;

    const docById = new Map(currentDocs.map((d) => [d.id, d]));

    const cards = currentExercises.map((ex) => {
      const doc = ex.documentId ? docById.get(ex.documentId) : null;
      const pagesLabel = formatPages(ex.pages);
      const srcLabel = SOURCE_LABELS[ex.sourceType] || S.docTypes[ex.sourceType] || "Exercise";
      const snippet = String(ex.statementMd || "").trim();
      const previewMd = snippet.length > 360 ? `${snippet.slice(0, 360).trimEnd()}…` : snippet;

      const solveOnWhiteboard = () => launchWhiteboard({
        courseId,
        prompt: snippet
          ? `Help me solve ${ex.label || "this exercise"} step by step without giving away the final answer:\n\n${snippet.slice(0, 700)}`
          : `Help me solve ${ex.label || "this exercise"}${doc ? ` from "${doc.title || doc.filename}"` : ""} step by step without giving away the final answer.`,
        mode: "ask",
        from: "materials",
        openWhiteboard,
        go
      });

      const viewSource = doc
        ? h("button", {
            type: "button",
            class: "btn small ghost",
            onclick: () => openReaderDoc(doc, ex.pages?.[0] || 1)
          }, "Preview source")
        : null;

      return h(
        "article",
        { class: "mat-ex-card lt-card" },
        h(
          "div",
          { class: "mat-ex-head" },
          h(
            "div",
            { class: "mat-ex-title-wrap" },
            h("strong", { class: "mat-ex-label" }, ex.label || "Exercise"),
            h("span", { class: "mat-ex-pill" }, srcLabel),
            pagesLabel ? h("span", { class: "mat-ex-pill num" }, pagesLabel) : null,
            ex.hasSolution ? h("span", { class: "mat-ex-pill solution" }, led("emerald"), "Solution") : null
          ),
          doc ? h("span", { class: "mat-ex-doc muted" }, doc.title || doc.filename) : null
        ),
        previewMd ? h("div", { class: "mat-ex-statement md", html: renderMarkdown(previewMd) }) : null,
        h(
          "div",
          { class: "mat-ex-actions" },
          viewSource,
          h("button", {
            type: "button",
            class: "btn small primary instrument mat-ex-solve",
            onclick: solveOnWhiteboard
          }, "Solve on Whiteboard →")
        )
      );
    });

    exercisesSection.replaceChildren(
      h(
        "div",
        { class: "mat-ex-section-head" },
        h("div", {}, eyebrow("EXTRACTED EXERCISES"), h("h3", { class: "mat-subhead" }, `Exercises Browser (${currentExercises.length})`)),
        h("span", { class: "muted" }, "Launch any problem directly on your Whiteboard with Socratic coaching")
      ),
      cards.length
        ? h("div", { class: "mat-ex-grid" }, cards)
        : h("p", { class: "view-note" }, "No extracted exercises yet. Upload an exercise sheet or past exam PDF to extract individual problems.")
    );
  }

  async function refreshExercises() {
    try {
      const res = await api(`/api/courses/${encodeURIComponent(courseId)}/exercises`);
      if (!root.isConnected) return;
      currentExercises = Array.isArray(res?.exercises) ? res.exercises : [];
      renderFilters();
      renderExercisesBrowser();
    } catch {
      // Non-fatal: documents list still works even if exercises fail.
    }
  }

  // ---------- Fingerprint-Guarded Polling Loop ----------
  async function refresh({ force = false } = {}) {
    clearTimeout(timer);
    if (!root.isConnected) return;
    let docs;
    try {
      ({ documents: docs } = await api(`/api/courses/${encodeURIComponent(courseId)}/documents`));
    } catch (e) {
      showError(e);
      timer = setTimeout(() => refresh(), POLL_MS * 3);
      return;
    }
    if (!root.isConnected) return;

    const nextFp = listFingerprint(docs);
    const nextReadyKey = docs.filter((d) => d.status === "ready").map((d) => `${d.id}:${d.pageCount}`).join(",");

    if (force || nextFp !== lastListFp) {
      const hadReadyChange = nextReadyKey !== lastReadyKey;
      lastListFp = nextFp;
      currentDocs = docs;
      if (hadReadyChange) {
        lastReadyKey = nextReadyKey;
        forgetDocuments(courseId);
        refreshExercises();
      }
      renderFilters();
      renderDocsFiltered();
      renderExercisesBrowser();
    }

    if (uploading || docs.some((d) => d.status === "queued" || d.status === "processing")) {
      timer = setTimeout(() => refresh(), POLL_MS);
    }
  }

  // ---------- Drag & Drop Upload ----------
  async function upload(files) {
    errorEl.hidden = true;
    for (const file of files) {
      uploading++;
      try {
        await api(`/api/courses/${encodeURIComponent(courseId)}/documents`, {
          method: "POST",
          raw: file,
          headers: {
            "X-Filename": encodeURIComponent(file.name),
            "Content-Type": file.type || "application/octet-stream"
          }
        });
        forgetDocuments(courseId);
      } catch (e) {
        showError(new Error(`${file.name}: ${e.message}`));
      } finally {
        uploading--;
      }
      await refresh({ force: true });
    }
  }

  const input = h("input", {
    type: "file",
    multiple: true,
    hidden: true,
    accept: ".pdf,.png,.jpg,.jpeg,.pptx,.docx,.ppt,.doc,.odp,.odt",
    onchange: () => {
      upload([...input.files]);
      input.value = "";
    }
  });

  const drop = h(
    "div",
    { class: "drop-zone" },
    h("span", {}, S.dropFiles),
    h("button", { type: "button", class: "btn small", onclick: () => input.click() }, S.chooseFiles),
    input
  );
  for (const ev of ["dragenter", "dragover"]) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add("over");
    });
  }
  for (const ev of ["dragleave", "drop"]) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove("over");
    });
  }
  drop.addEventListener("drop", (e) => upload([...(e.dataTransfer?.files || [])]));

  // ---------- Split-Studio Assembly ----------
  const libraryCol = h(
    "div",
    { class: "mat-library" },
    h(
      "div",
      { class: "mat-top-bar" },
      searchBar,
      filterSlot
    ),
    searchResultsEl,
    drop,
    errorEl,
    listEl,
    emptyNote,
    exercisesSection
  );

  const studio = h("div", { class: "mat-studio" }, libraryCol, readerPane);
  root.append(studio);

  // Initial load after mount so root.isConnected is true.
  setTimeout(() => {
    refresh({ force: true });
  }, 0);

  return root;
}
