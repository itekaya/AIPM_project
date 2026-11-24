// "Check my work": segments the circled (or pending) handwriting into lines, asks the server, and draws the marks on the page.
import { api } from "./api.js";
import { S } from "./strings.js";
import { segmentLines } from "./strokeLines.js";
import * as R from "./render.js";

const MAX_LINES = 40;

// deps: { board, getPageId, getText, showMessage, onBusy(busy), onResult(item), markDirty }
export function createReviewMode({ board, getPageId, getText, showMessage, onBusy, onResult, markDirty }) {
  let busy = false;

  const strokesToCheck = () => (board.selection ? board.strokesInSelection(board.selection) : board.pendingInk());

  // Whether there is something to check (used to enable the button).
  const available = () => strokesToCheck().length > 0;

  function marksFor(result, solution) {
    const list = [];
    const minX = solution.x + solution.w + 16;
    let seed = 11;
    for (const step of result.steps) {
      const box = step.box;
      const add = (type, color, text = "", note = false) => {
        const annotation = R.buildAnnotation(board.ctx, { type, box, text, color, seed: (seed += 17) });
        list.push({
          annotation, content: { reviewId: result.reviewId, stepIndex: step.lineIds[0], type, status: step.status },
          margin: note ? { minX, anchor: { x: box.x + box.w, y: box.y, w: 0, h: box.h }, solution } : null
        });
      };
      if (step.status === "ok" && step.method === "numeric") add("tick", R.COLORS.green);
      else if (step.status === "error") {
        add("underline", R.COLORS.red);
        if (step.explanation) add("margin_note", R.COLORS.red, step.explanation, true);
      } else if (step.status === "unsure") {
        add("circle", R.COLORS.orange);
        if (step.explanation) add("margin_note", R.COLORS.orange, step.explanation, true);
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
    const byId = new Map(strokes.map((s) => [s.id, s]));
    const body = {
      pageId: getPageId(),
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
      const { items, durationMs } = board.addAnnotations(marksFor(result, solution));
      const errors = result.steps.filter((s) => s.status === "error" || s.status === "unsure").length;
      const anyMark = items.length > 0;
      showMessage(errors ? S.checkWorkDone(result.steps.filter((s) => s.status !== "skip").length, errors) : S.checkWorkAllGood);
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
      showMessage(e.message, "error");
    } finally {
      busy = false;
      onBusy(false);
    }
  }

  return { run, available, isBusy: () => busy };
}
