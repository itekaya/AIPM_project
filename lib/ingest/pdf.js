// Main-thread API for PDF/image rendering. Work runs in one shared worker thread (pdfWorker.js),
// created on first use and terminated after 60 s without requests.
import { Worker } from "node:worker_threads";

const IDLE_MS = 60_000;
const DEFAULTS = { maxSide: 1600, dpi: 150, jpegQuality: 85 };

let worker = null;
let idleTimer = null;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  const w = new Worker(new URL("./pdfWorker.js", import.meta.url));
  w.on("message", (msg) => {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error));
    armIdle();
  });
  const fail = (err) => {
    for (const p of pending.values()) p.reject(err instanceof Error ? err : new Error(String(err)));
    pending.clear();
    if (worker === w) worker = null;
  };
  w.on("error", fail);
  w.on("exit", () => fail(new Error("The PDF worker stopped.")));
  worker = w;
  return w;
}

function armIdle() {
  clearTimeout(idleTimer);
  if (pending.size) return;
  worker?.unref();   // an idle worker must not keep the process alive
  idleTimer = setTimeout(() => {
    if (!pending.size && worker) {
      const w = worker;
      worker = null;
      w.terminate();
    }
  }, IDLE_MS);
  idleTimer.unref?.();
}

function call(message) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    clearTimeout(idleTimer);
    pending.set(id, { resolve, reject });
    try {
      const w = getWorker();
      w.ref();
      w.postMessage({ id, ...message });
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

// Image uploads are opened as one-page documents with their mime type.
export function inspectPdf(buffer, mime = "application/pdf") {
  return call({ op: "inspect", buffer, mime });
}

// Renders pages from..to (1-based, inclusive). Returns [{ page, jpeg: Buffer, width, height, text, hasImages, pathOps }].
export async function renderRange(buffer, from, to, opts = {}, mime = "application/pdf") {
  const pages = await call({ op: "render", buffer, mime, from, to, ...DEFAULTS, ...opts });
  return pages.map((p) => ({ ...p, jpeg: Buffer.from(p.jpeg.buffer, p.jpeg.byteOffset, p.jpeg.byteLength) }));
}

// For tests and shutdown.
export function stopPdfWorker() {
  clearTimeout(idleTimer);
  if (worker) {
    const w = worker;
    worker = null;
    w.terminate();
  }
}
