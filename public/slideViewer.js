// Modal course reader: one page of a course document (or a Moodle document's lecture notes), with ‹ › paging,
// AI notes and "Insert on page". Built on the shared course reader so Moodle documents never 404.
import { S } from "./strings.js";
import { h } from "./ui.js";
import { createCourseReader } from "./courseReader.js";

// getCourseId(): current course; onInsert({ sha, url, naturalW, naturalH, source }) (optional); onAsk(ref) (optional).
export function createSlideViewer({ getCourseId, onInsert = null, onAsk = null }) {
  let overlay = null;
  let reader = null;

  function close() {
    overlay?.remove();
    overlay = null;
    reader = null;
    document.removeEventListener("keydown", onKey, true);
  }
  function onKey(e) {
    if (!overlay) return;
    if (e.key === "Escape") { e.stopPropagation(); close(); }
    else if (e.key === "ArrowRight") reader?.next();
    else if (e.key === "ArrowLeft") reader?.prev();
  }

  // ref: { documentId, page } (exercise refs carry their first page).
  async function open(ref) {
    close();
    reader = createCourseReader({
      getCourseId,
      onAsk: onAsk ? (r) => { close(); onAsk(r); } : null,
      onPin: onInsert ? (img) => { onInsert(img); close(); } : null,
      onClose: close
    });
    overlay = h("div", { class: "modal-backdrop", onclick: (e) => e.target === overlay && close() },
      h("div", { class: "modal viewer reader-modal", role: "dialog", "aria-label": S.openSlide }, reader.el));
    document.body.append(overlay);
    document.addEventListener("keydown", onKey, true);
    await reader.open({ documentId: ref.documentId, page: ref.page || 1 });
  }

  return { open, close };
}
