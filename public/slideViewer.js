// Modal that shows one page of a course document, with previous/next and "Insert on page".
import { api } from "./api.js";
import { S } from "./strings.js";

const shaOf = (url) => url.split("/").pop();

// getCourseId(): current course; onInsert({ sha, url, naturalW, naturalH, source }).
export function createSlideViewer({ getCourseId, onInsert }) {
  let overlay = null;
  let state = null;   // { documentId, page, docTitle, count, data }

  function close() {
    overlay?.remove();
    overlay = null;
    document.removeEventListener("keydown", onKey);
  }
  function onKey(e) {
    if (e.key === "Escape") close();
  }

  async function show(documentId, page) {
    const body = overlay.querySelector(".viewer-body");
    const title = overlay.querySelector(".viewer-title");
    try {
      const data = await api(`/api/documents/${documentId}/pages/${page}`);
      state = { ...state, documentId, page, data };
      title.textContent = `${state.docTitle} · p. ${page}${data.notes?.title ? ` — ${data.notes.title}` : ""}`;
      const img = new Image();
      img.alt = data.notes?.title || "";
      img.src = data.imageUrl;
      body.replaceChildren(img);
      overlay.querySelector(".viewer-prev").disabled = page <= 1;
      overlay.querySelector(".viewer-next").disabled = state.count ? page >= state.count : false;
    } catch (e) {
      body.textContent = e.message;
    }
  }

  // ref: { documentId, page } (exercise refs carry their first page).
  async function open(ref) {
    close();
    const el = document.createElement("div");
    el.className = "modal-backdrop";
    el.innerHTML = `<div class="modal viewer" role="dialog"><div class="viewer-head"><strong class="viewer-title"></strong>
      <span class="viewer-actions"><button type="button" class="btn small viewer-prev" aria-label="${S.prevPage}">‹</button>
      <button type="button" class="btn small viewer-next" aria-label="${S.nextPage}">›</button>
      <button type="button" class="btn small primary viewer-insert">${S.insertSlide}</button>
      <button type="button" class="icon-btn small viewer-close" aria-label="${S.cancel}">×</button></span></div>
      <div class="viewer-body">…</div></div>`;
    el.addEventListener("click", (e) => e.target === el && close());
    el.querySelector(".viewer-close").addEventListener("click", close);
    el.querySelector(".viewer-prev").addEventListener("click", () => show(state.documentId, state.page - 1));
    el.querySelector(".viewer-next").addEventListener("click", () => show(state.documentId, state.page + 1));
    el.querySelector(".viewer-insert").addEventListener("click", () => {
      const d = state?.data;
      if (!d) return;
      onInsert({ sha: shaOf(d.imageUrl), url: d.imageUrl, naturalW: d.width, naturalH: d.height, source: { documentId: state.documentId, page: state.page } });
      close();
    });
    document.body.append(el);
    overlay = el;
    document.addEventListener("keydown", onKey);
    state = { documentId: ref.documentId, page: ref.page, docTitle: "", count: 0 };
    try {
      const { documents } = await api(`/api/courses/${getCourseId()}/slides`);
      const d = documents.find((x) => x.id === ref.documentId);
      state.docTitle = d?.title || "";
      state.count = d?.pageCount || 0;
    } catch {
      // the viewer still works without the title and page count
    }
    await show(ref.documentId, ref.page || 1);
  }

  return { open, close };
}
