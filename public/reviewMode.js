// "Check my work": segments the circled (or pending) handwriting into lines, asks the server,
// guards against stale page-switch responses, clears previous check highlights so glows never
// stack, and stamps emerald "✓ Numerically verified" / concrete counterexample marks on the page.
import { api } from "./api.js";
import { S } from "./strings.js";
import { segmentLines } from "./strokeLines.js";
import * as R from "./render.js";

const MAX_LINES = 40;

// deps: { board, getPageId, getText, showMessage, onBusy(busy), onResult(item), markDirty }
export function createReviewMode({ board, getPageId, getText, showMessage, onBusy, onResult, markDirty }) {
  let busy = false;
  let runToken = 0;

  const strokesToCheck = () => (board.selection ? board.strokesInSelection(board.selection) : board.pendingInk());
  const available = () => strokesToCheck().length > 0;

  // Cancels any in-flight check when switching or clearing pages (called by app.js onPageLoaded).
  function abort() {
    runToken++;
    if (busy) {
      busy = false;
      onBusy(false);
    }
  }

  // Removes previous Check My Work annotations overlapping the re-checked strokes or region so glows never stack.
  function clearPreviousHighlights(solution, checkedStrokeIds) {
    if (!Array.isArray(board.tutorItems) || !board.tutorItems.length) return;
    const staleReviewIds = new Set();
    const directRemove = new Set();

    for (const item of board.tutorItems) {
      if (item.kind !== "annotation") continue;
      const c = item.content || {};
      const sharesStroke = Array.isArray(c.strokeIds) && c.strokeIds.some((id) => checkedStrokeIds.has(id));
      const overlapsBox = R.rectsOverlap(item, solution, 24);
      if (sharesStroke || overlapsBox) {
        directRemove.add(item);
        if (c.reviewId) staleReviewIds.add(c.reviewId);
      }
    }

    if (!directRemove.size && !staleReviewIds.size) return;
    board.tutorItems = board.tutorItems.filter((item) => {
      if (item.kind !== "annotation") return true;
      if (directRemove.has(item)) return false;
      if (item.content?.reviewId && staleReviewIds.has(item.content.reviewId)) return false;
      return true;
    });
    board.requestRender();
  }

  function formatCounterexampleHint(step) {
    const base = String(step.explanation || "").trim();
    const detail = String(step.detail || step.code?.detail || "").trim();
    const isNumeric = step.method === "numeric";

    let text = base;
    if (detail && !text.toLowerCase().includes(detail.toLowerCase())) {
      text = text ? `${text} (${detail})` : detail;
    }
    if (!text) return "";
    if (isNumeric && !/^numeric|^counterexample/i.test(text)) {
      const looksLikeCounter = /\bvs\b|^at\s+[a-z]\s*=|lost|added|derivative/i.test(text);
      return looksLikeCounter ? `Counterexample: ${text}` : `Numeric check: ${text}`;
    }
    return text;
  }

  function marksFor(result, solution, lines) {
    const list = [];
    const minX = solution.x + solution.w + 16;
    let seed = 11;

    for (const step of result.steps || []) {
      const box = step.box;
      if (!box) continue;
      const lineIds = Array.isArray(step.lineIds) ? step.lineIds : [];
      const stepStrokeIds = lineIds.flatMap((lid) => lines[lid]?.strokeIds || []);
      const isNumeric = step.method === "numeric";

      const add = (type, color, text = "", note = false) => {
        const annotation = R.buildAnnotation(board.ctx, { type, box, text, color, seed: (seed += 17) });
        list.push({
          annotation,
          content: {
            reviewId: result.reviewId,
            stepIndex: lineIds[0],
            strokeIds: stepStrokeIds,
            method: step.method || "model",
            type,
            status: step.status
          },
          margin: note ? { minX, anchor: { x: box.x + box.w, y: box.y, w: 0, h: box.h }, solution } : null
        });
      };

      if (step.status === "ok") {
        add("tick", R.COLORS.green);
        if (isNumeric) {
          add("margin_note", R.COLORS.green, "✓ Numerically verified", true);
        }
      } else if (step.status === "error") {
        add("underline", R.COLORS.red);
        const hint = formatCounterexampleHint(step);
        if (hint) add("margin_note", R.COLORS.red, hint, true);
      } else if (step.status === "unsure") {
        add("circle", R.COLORS.orange);
        const hint = formatCounterexampleHint(step);
        if (hint) add("margin_note", R.COLORS.orange, hint, true);
      }
    }
    return list;
  }

  async function run() {
    if (busy) return;
    const strokes = strokesToCheck();
    if (!strokes.length) {
      showMessage(S.checkWorkHint);
      return;
    }
    const lines = segmentLines(strokes);
    if (lines.length > MAX_LINES) {
      showMessage(S.checkWorkTooMany(MAX_LINES), "error");
      return;
    }
    const startPageId = getPageId();
    const token = ++runToken;
    const byId = new Map(strokes.map((s) => [s.id, s]));
    const checkedStrokeIds = new Set(strokes.map((s) => s.id));
    const body = {
      pageId: startPageId,
      text: getText(),
      lines: lines.map((l, i) => ({
        id: i,
        box: l.box,
        image: R.renderInkCrop(l.strokeIds.map((id) => byId.get(id)).filter(Boolean), 900).dataUrl
      }))
    };
    const solution = R.unionRects(lines.map((l) => l.box));

    busy = true;
    onBusy(true);
    try {
      const result = await api("/api/review", { method: "POST", body });
      // Page-switch abort guard: ignore stale responses if pageId changed or abort() ran mid-flight!
      if (token !== runToken || getPageId() !== startPageId) return;

      clearPreviousHighlights(solution, checkedStrokeIds);
      const { items, durationMs } = board.addAnnotations(marksFor(result, solution, lines));
      const steps = Array.isArray(result.steps) ? result.steps : [];
      const errors = steps.filter((s) => s.status === "error" || s.status === "unsure").length;
      const checkedCount = steps.filter((s) => s.status !== "skip").length;
      const numericVerified = steps.filter((s) => s.status === "ok" && s.method === "numeric").length;
      const anyMark = items.length > 0;

      const numericSuffix = numericVerified > 0 ? ` · ${numericVerified} ✓ Numerically verified` : "";
      showMessage(errors
        ? `${S.checkWorkDone(checkedCount, errors)}${numericSuffix}`
        : `${S.checkWorkAllGood}${numericSuffix}`);

      if (result.comment) {
        const anchor = { x: solution.x, y: solution.y, w: solution.w, h: solution.h };
        const reply = board.addTutorReply({ text: result.comment, diagram: null, sources: [] }, "", anchor, { mode: "review" });
        onResult(reply);
      } else if (anyMark) {
        onResult(items[items.length - 1]);
      }
      markDirty();
      return durationMs;
    } catch (e) {
      if (token !== runToken || getPageId() !== startPageId) return;
      showMessage(e.message, "error");
    } finally {
      if (token === runToken) {
        busy = false;
        onBusy(false);
      }
    }
  }

  return { run, abort, available, isBusy: () => busy };
}
