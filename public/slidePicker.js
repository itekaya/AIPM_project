// Side panel to browse the slides of the course and open one in the viewer.
import { api } from "./api.js";
import { S } from "./strings.js";

export function createSlidePicker({ panelEl, getCourseId, viewer, onOpen = null }) {
  const select = panelEl.querySelector("select");
  const grid = panelEl.querySelector(".thumbs");
  const note = panelEl.querySelector(".picker-note");
  let loadedFor = null;

  async function loadDocuments() {
    const courseId = getCourseId();
    if (!courseId || loadedFor === courseId) return;
    loadedFor = courseId;
    note.textContent = "…";
    grid.replaceChildren();
    select.replaceChildren();
    try {
      const { documents } = await api(`/api/courses/${courseId}/slides`);
      note.textContent = documents.length ? "" : S.noSlides;
      for (const d of documents) select.append(new Option(`${d.title} (${d.pageCount})`, d.id));
      if (documents.length) await loadPages();
    } catch (e) {
      note.textContent = e.message;
      loadedFor = null;
    }
  }

  async function loadPages() {
    const documentId = select.value;
    if (!documentId) return;
    const { pages } = await api(`/api/courses/${getCourseId()}/slides?documentId=${encodeURIComponent(documentId)}`);
    grid.replaceChildren(...pages.map((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "thumb";
      b.title = p.title || `p. ${p.page}`;
      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = p.imageUrl;
      img.alt = p.title || "";
      const cap = document.createElement("span");
      cap.textContent = p.page;
      b.append(img, cap);
      b.addEventListener("click", () => viewer.open({ documentId, page: p.page }));
      return b;
    }));
  }

  select.addEventListener("change", () => loadPages().catch((e) => (note.textContent = e.message)));

  function close() {
    panelEl.hidden = true;
  }

  return {
    toggle() {
      const willOpen = panelEl.hidden;
      panelEl.hidden = !willOpen;
      if (willOpen) {
        onOpen?.();
        loadDocuments();
      }
    },
    close,
    isOpen: () => !panelEl.hidden,
    // The page changed: reload the list the next time the panel opens.
    reset() {
      loadedFor = null;
      panelEl.hidden = true;
    }
  };
}
