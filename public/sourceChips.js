// Source chips: a row of buttons under each tutor reply that cites course material. DOM elements live in
// #overlay (document coordinates), so they scroll with the page. sync() is cheap: it diffs by item id.
const CHIP_ROW = 30;   // must match canvas.js

const shorten = (s, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function chipLabel(src) {
  if (src.level === "exercise") return src.title || "Exercise";
  return `${shorten(src.documentTitle || "Slide")} · p. ${src.page ?? "?"}`;
}

export function createSourceChips({ board, overlayEl, onOpen, tooltip = "" }) {
  const rows = new Map();   // item id -> { el, key }

  function sync() {
    const live = new Set();
    for (const item of board.tutorItems) {
      const sources = item.content?.sources;
      if (!sources?.length || board.isWriting(item)) continue;
      live.add(item.id);
      const key = `${item.x}|${item.y}|${item.h}|${sources.map((s) => `${s.documentId}:${s.page}:${s.exerciseId}`).join(",")}`;
      const row = rows.get(item.id);
      if (row && row.key === key) continue;
      row?.el.remove();
      const el = document.createElement("div");
      el.className = "source-row";
      el.style.left = `${item.x}px`;
      el.style.top = `${item.y + item.h - CHIP_ROW + 4}px`;
      for (const src of sources) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "source-chip";
        b.textContent = chipLabel(src);
        b.title = tooltip;
        b.addEventListener("click", () => onOpen(src));
        el.append(b);
      }
      overlayEl.append(el);
      rows.set(item.id, { el, key });
    }
    for (const [id, row] of rows) {
      if (!live.has(id)) {
        row.el.remove();
        rows.delete(id);
      }
    }
  }

  return { sync };
}
