// Worker thread: renders PDF / image pages with mupdf so WASM work never blocks the HTTP server.
// Messages in: { id, op: "inspect" | "render", buffer, mime, from, to, maxSide, dpi, jpegQuality }
// Messages out: { id, ok: true, result } or { id, ok: false, error }
import { parentPort } from "node:worker_threads";
import * as mupdf from "mupdf";

const IMAGE_AREA_FRACTION = 0.02;   // an image block covering at least this share of the page counts as a figure

function open(buffer, mime) {
  return mupdf.Document.openDocument(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer), mime || "application/pdf");
}

function renderPage(doc, index, opts) {
  const page = doc.loadPage(index);
  try {
    const [x0, y0, x1, y1] = page.getBounds();
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    const scale = Math.min(opts.dpi / 72, opts.maxSide / Math.max(w, h));
    const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const jpeg = pixmap.asJPEG(opts.jpegQuality);
    const result = { page: index + 1, jpeg: Uint8Array.from(jpeg), width: pixmap.getWidth(), height: pixmap.getHeight(), text: "", hasImages: false, pathOps: 0 };

    const st = page.toStructuredText("preserve-images");
    result.text = st.asText();
    try {
      const blocks = JSON.parse(st.asJSON()).blocks || [];
      result.hasImages = blocks.some((b) => b.type === "image" && b.bbox && (b.bbox.w * b.bbox.h) / (w * h) >= IMAGE_AREA_FRACTION);
    } catch {
      // keep false
    }

    // Count vector drawing operations: TikZ-style figures are paths, not images.
    let ops = 0;
    const device = new mupdf.Device({ fillPath() { ops++; }, strokePath() { ops++; } });
    try {
      page.runPageContents(device, mupdf.Matrix.identity);
    } finally {
      device.close?.();
    }
    result.pathOps = ops;
    return result;
  } finally {
    page.destroy?.();
  }
}

parentPort.on("message", (msg) => {
  const { id, op } = msg;
  try {
    const doc = open(msg.buffer, msg.mime);
    if (op === "inspect") {
      parentPort.postMessage({ id, ok: true, result: { pageCount: doc.countPages() } });
      return;
    }
    const count = doc.countPages();
    const from = Math.max(1, msg.from || 1);
    const to = Math.min(count, msg.to || count);
    const pages = [];
    const transfer = [];
    for (let p = from; p <= to; p++) {
      const r = renderPage(doc, p - 1, msg);
      pages.push(r);
      transfer.push(r.jpeg.buffer);
    }
    parentPort.postMessage({ id, ok: true, result: pages }, transfer);
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
});
