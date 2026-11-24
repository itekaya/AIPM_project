// Job handler "ingest_document": prepare -> render -> classify -> extract, then fallback notes and pairing.
// Every stage is resumable: finished pages are skipped when a task runs again after a restart or retry.
import path from "node:path";
import { putBlob, readBlob } from "../blobs.js";
import * as docs from "../documents.js";
import * as realPdf from "./pdf.js";
import * as realConvert from "./convert.js";
import { EXERCISE_TYPES } from "./detect.js";
import docClassify from "../../prompts/doc_classify.js";
import slideExtract from "../../prompts/slide_extract.js";
import slideExtractText from "../../prompts/slide_extract_text.js";

const TEXT_BATCH = 8;
const SOURCE_PROMPT = { vision: slideExtract, text: slideExtractText };

export const PDF_ERROR = "This PDF could not be opened. It may be encrypted or damaged.";
export const READ_ERROR = "The model could not read this document. Check the API keys and retry.";

// A page goes to the text-only path when it has a good text layer and no figures.
export function usesTextPath(page, ingest) {
  return Boolean(
    ingest.textOnlyFastPath && !page.hasImages && page.pathOps < ingest.figurePathOps &&
    String(page.textLayer || "").trim().length >= ingest.textOnlyMinChars
  );
}

// Is this note up to date for the current prompt versions (so extraction can skip the page)?
function isCurrent(note) {
  const prompt = note && SOURCE_PROMPT[note.source];
  return Boolean(prompt && note.promptVersion === prompt.version);
}

export function createIngestHandler({ config, getRunner, pdf = realPdf, convert = realConvert }) {
  const ingest = () => config.ingest || {};

  const sourceBuffer = (storage, doc) => readBlob(storage, doc.pdfSha || doc.blobSha);
  const sourceMime = (doc) => (doc.pdfSha || doc.mime === "application/pdf" ? "application/pdf" : doc.mime);

  async function prepare(ctx) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, ctx.payload.documentId);
    if (!doc) return { skipped: true };
    docs.updateDocument(db, doc.id, { status: "processing", error: null });
    try {
      let pdfSha = null;
      let pageCount = 1;
      if (doc.mime === "application/pdf") {
        pdfSha = doc.blobSha;
      } else if (doc.mime.startsWith("image/")) {
        pdfSha = null;
      } else {
        // PowerPoint / Word: convert once, keep the PDF.
        const soffice = convert.findSoffice(ingest());
        if (!soffice) throw new Error("To use PowerPoint or Word files, export them to PDF first (or install LibreOffice).");
        const ext = path.extname(doc.filename).slice(1).toLowerCase() || "pptx";
        const out = await convert.officeToPdf(readBlob(ctx.storage, doc.blobSha), ext, soffice);
        pdfSha = putBlob(ctx.storage, out, "application/pdf").sha;
      }
      // Opening the file proves it is readable; images are always one page.
      const info = await pdf.inspectPdf(sourceBuffer(ctx.storage, { ...doc, pdfSha }), sourceMime({ ...doc, pdfSha }));
      if (!doc.mime.startsWith("image/")) pageCount = info.pageCount;
      if (!pageCount) throw new Error(PDF_ERROR);
      docs.updateDocument(db, doc.id, { pdfSha, pageCount });
      return { pageCount };
    } catch (err) {
      const message = /LibreOffice|PowerPoint/.test(String(err?.message)) ? err.message : PDF_ERROR;
      docs.updateDocument(db, doc.id, { status: "failed", error: message });
      return { failed: true, error: message };
    }
  }

  function planRender(doc) {
    const chunk = Math.max(1, ingest().renderChunk || 20);
    const tasks = [];
    for (let from = 1; from <= doc.pageCount; from += chunk) {
      const to = Math.min(doc.pageCount, from + chunk - 1);
      tasks.push({ key: `render:${from}-${to}`, input: { from, to } });
    }
    return tasks;
  }

  async function render(ctx, task) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, ctx.payload.documentId);
    if (!doc) return { skipped: true };
    const { from, to } = task.input;
    const have = new Set(docs.listDocPages(db, doc.id).map((p) => p.page));
    let missing = false;
    for (let p = from; p <= to; p++) if (!have.has(p)) missing = true;
    if (!missing) return { skipped: true };

    const pages = await pdf.renderRange(sourceBuffer(ctx.storage, doc), from, to, {}, sourceMime(doc));
    for (const p of pages) {
      const { sha } = putBlob(ctx.storage, p.jpeg, "image/jpeg");
      docs.upsertDocPage(db, {
        documentId: doc.id, page: p.page, imageSha: sha, width: p.width, height: p.height,
        textLayer: p.text, hasImages: p.hasImages, pathOps: p.pathOps
      });
    }
    return { rendered: pages.length };
  }

  async function classify(ctx) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, ctx.payload.documentId);
    if (!doc || doc.typeSource !== "auto") return { skipped: true };
    const pages = docs.listDocPages(db, doc.id).slice(0, 2);
    const texts = pages.map((p) => p.textLayer);
    const input = { filename: doc.filename, pageCount: doc.pageCount, texts };
    if (!texts.some((t) => t.trim()) && pages[0]) {
      const img = readBlob(ctx.storage, pages[0].imageSha);
      if (img) input.imageUrl = `data:image/jpeg;base64,${img.toString("base64")}`;
    }
    const { value } = await ctx.llm.callJson(docClassify, input, { courseId: doc.courseId });
    // The user may have set the type while this ran.
    const fresh = docs.getDocument(db, doc.id);
    if (fresh && fresh.typeSource === "auto") {
      docs.updateDocument(db, doc.id, { type: value.type, typeSource: "model", ...(value.title && !fresh.title ? { title: value.title } : {}) });
    }
    return value;
  }

  function planExtract(ctx) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, ctx.payload.documentId);
    if (!doc || doc.status === "failed") return [];
    const noteBy = new Map(docs.getSlideNotes(db, doc.id).map((n) => [n.page, n]));
    const visionMax = ctx.pool?.roles?.vision_bulk?.[0]?.maxImages ?? 8;
    const visionSize = Math.max(1, Math.min(ingest().batchPages || 4, visionMax));

    const batches = [];
    let cur = null;
    for (const p of docs.listDocPages(db, doc.id)) {
      if (isCurrent(noteBy.get(p.page))) {
        cur = null;
        continue;
      }
      const mode = usesTextPath(p, ingest()) ? "t" : "v";
      const size = mode === "t" ? TEXT_BATCH : visionSize;
      if (!cur || cur.mode !== mode || cur.pages.length >= size || p.page !== cur.pages.at(-1) + 1) {
        cur = { mode, pages: [] };
        batches.push(cur);
      }
      cur.pages.push(p.page);
    }
    return batches.map((b) => ({ key: `extract:${b.mode}:${b.pages[0]}-${b.pages.at(-1)}`, input: { mode: b.mode, pages: b.pages } }));
  }

  async function extract(ctx, task) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, ctx.payload.documentId);
    if (!doc) return { skipped: true };
    const noteBy = new Map(docs.getSlideNotes(db, doc.id).map((n) => [n.page, n]));
    const wanted = task.input.pages.filter((n) => !isCurrent(noteBy.get(n)));
    if (!wanted.length) return { skipped: true };

    const vision = task.input.mode === "v";
    const pageRows = wanted.map((n) => docs.getDocPage(db, doc.id, n)).filter(Boolean);
    const neighbour = (n) => {
      const r = docs.getDocPage(db, doc.id, n);
      return r ? { page: n, textLayer: r.textLayer } : null;
    };
    const input = {
      docType: doc.type,
      filename: doc.filename,
      courseTitle: ctx.storage.db.prepare("SELECT title FROM courses WHERE id = ?").get(doc.courseId)?.title || "",
      pages: pageRows.map((p) => {
        const out = { page: p.page, textLayer: p.textLayer };
        if (vision) {
          const img = readBlob(ctx.storage, p.imageSha);
          if (img) out.imageUrl = `data:image/jpeg;base64,${img.toString("base64")}`;
        }
        return out;
      }),
      before: neighbour(wanted[0] - 1),
      after: neighbour(wanted.at(-1) + 1)
    };
    const prompt = vision ? slideExtract : slideExtractText;
    const { value, meta } = await ctx.llm.callJson(prompt, input, { courseId: doc.courseId });
    for (const n of value) {
      docs.upsertSlideNote(db, {
        documentId: doc.id, page: n.page, title: n.title, kind: n.kind, textMd: n.textMd, figures: n.figures,
        topics: n.topics, exerciseParts: n.exerciseParts, source: vision ? "vision" : "text", model: meta?.model ?? null, promptVersion: prompt.version
      });
    }
    return { pages: value.length };
  }

  async function finish(ctx) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, ctx.payload.documentId);
    if (!doc) return null;
    if (doc.status === "failed") return { failed: true };

    const rendered = docs.listDocPages(db, doc.id);
    if (rendered.length < doc.pageCount) {
      docs.updateDocument(db, doc.id, { status: "failed", error: "Some pages could not be rendered. Retry to continue." });
      return { failed: true };
    }

    const notes = new Map(docs.getSlideNotes(db, doc.id).map((n) => [n.page, n]));
    let fallbackPages = 0;
    let visionPages = 0;
    let textPages = 0;
    for (const p of rendered) {
      const n = notes.get(p.page);
      if (n && isCurrent(n)) {
        if (n.source === "vision") visionPages++;
        else textPages++;
        continue;
      }
      if (n && n.source === "text_layer_fallback") {
        fallbackPages++;
        continue;
      }
      docs.upsertSlideNote(db, {
        documentId: doc.id, page: p.page, title: String(p.textLayer || "").trim().split("\n")[0].slice(0, 80), kind: "content",
        textMd: p.textLayer, source: "text_layer_fallback"
      });
      fallbackPages++;
    }

    const extractTasks = db.prepare("SELECT status FROM tasks WHERE job_id = ? AND stage = 'extract'").all(ctx.job.id);
    const allFailed = extractTasks.length > 0 && extractTasks.every((t) => t.status === "failed");
    if (allFailed) {
      docs.updateDocument(db, doc.id, { status: "failed", error: READ_ERROR });
    } else {
      docs.updateDocument(db, doc.id, { status: "ready", error: null });
    }

    const hasExerciseDocs = db.prepare(`SELECT 1 FROM documents WHERE course_id = ? AND type IN (${EXERCISE_TYPES.map(() => "?").join(",")}) LIMIT 1`).get(doc.courseId, ...EXERCISE_TYPES);
    // pairing ends by queuing consolidation; without exercise files consolidation is queued here
    if (hasExerciseDocs) getRunner().enqueue("pair_exercises", { courseId: doc.courseId, payload: { dedupeKey: "pair" } });
    else getRunner().enqueue("consolidate_course", { courseId: doc.courseId, payload: { dedupeKey: "consolidate" } });
    return { pages: rendered.length, visionPages, textPages, fallbackPages };
  }

  return {
    group: "knowledge",
    role: "vision_bulk",
    stages: ["prepare", "render", "classify", "extract"],
    plan(ctx, stage) {
      const { db } = ctx.storage;
      const doc = docs.getDocument(db, ctx.payload.documentId);
      if (!doc) return [];
      if (stage === "prepare") return [{ key: "prepare" }];
      if (doc.status === "failed") return [];
      if (stage === "render") return planRender(doc);
      if (stage === "classify") return doc.typeSource === "auto" ? [{ key: "classify" }] : [];
      if (stage === "extract") return planExtract(ctx);
      return [];
    },
    run(ctx, task) {
      switch (task.stage) {
        case "prepare": return prepare(ctx);
        case "render": return render(ctx, task);
        case "classify": return classify(ctx);
        case "extract": return extract(ctx, task);
        default: return null;
      }
    },
    finish
  };
}
