// Preloads 1 real EPFL chapter PDF into local SQLite storage (data/app.db + data/files/)
// so course grounding, slide picker, and source chips work immediately during user tests and Demo Day.
//
// Usage:
//   node scripts/preload-course.js --pdf path/to/chapter.pdf --title "Analysis I (EPFL)" [--doc-type slides] [--fast-text-only] [--data data]
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import config from "../config.js";
import { openDeps } from "../eval/lib.js";
import { openStorage } from "../lib/storage.js";
import { createCourse, listCourses, getCourseTree } from "../lib/courses.js";
import { putBlob } from "../lib/blobs.js";
import * as docs from "../lib/documents.js";
import * as pdf from "../lib/ingest/pdf.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha = (s) => createHash("sha256").update(s).digest("hex");

function parseArgs(argv) {
  const opt = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  return {
    pdfPath: opt("pdf"),
    title: opt("title", "EPFL Course"),
    docType: opt("doc-type", "slides"),
    dataDir: opt("data", config.dataDir || "data"),
    fastTextOnly: argv.includes("--fast-text-only")
  };
}

function findOrCreateCourse(db, title) {
  const existing = listCourses(db).find((c) => c.title.toLowerCase() === title.toLowerCase());
  if (existing) {
    const tree = getCourseTree(db, existing.id);
    return { course: tree.course, pageId: tree.notebooks?.[0]?.pages?.[0]?.id || null, reused: true };
  }
  const created = createCourse(db, { title });
  return { course: created.course, pageId: created.page.id, reused: false };
}

// Offline zero-LLM preload: renders pages with mupdf, writes slide_notes + BM25 chunks + starter course map in <3s.
export async function preloadFastTextOnly({ storage, pdfBuffer, filename, courseTitle, docType = "slides" }) {
  const { db } = storage;
  const { course, pageId, reused } = findOrCreateCourse(db, courseTitle);
  const { sha: blobSha } = putBlob(storage, pdfBuffer, "application/pdf");

  let doc = docs.findByBlob(db, course.id, blobSha);
  if (!doc) {
    doc = docs.createDocument(db, {
      courseId: course.id,
      filename,
      blobSha,
      mime: "application/pdf",
      type: docType,
      typeSource: "user"
    });
  }

  const info = await pdf.inspectPdf(pdfBuffer, "application/pdf");
  const pageCount = info.pageCount || 0;
  if (!pageCount) throw new Error("PDF has 0 readable pages.");
  docs.updateDocument(db, doc.id, { pdfSha: blobSha, pageCount, status: "processing", error: null });

  const rendered = await pdf.renderRange(pdfBuffer, 1, pageCount, {}, "application/pdf");
  const now = Date.now();
  const upsertChunk = db.prepare(`INSERT OR REPLACE INTO chunks
    (id, course_id, level, document_id, page, page_to, exercise_id, title, text, topic_ids, content_hash, updated_at)
    VALUES (?, ?, 'slide', ?, ?, ?, NULL, ?, ?, '["t1"]', ?, ?)`);

  for (const p of rendered) {
    const { sha: imgSha } = putBlob(storage, p.jpeg, "image/jpeg");
    docs.upsertDocPage(db, {
      documentId: doc.id,
      page: p.page,
      imageSha: imgSha,
      width: p.width,
      height: p.height,
      textLayer: p.text,
      hasImages: p.hasImages,
      pathOps: p.pathOps
    });
    const cleanText = String(p.text || "").trim();
    const firstLine = (cleanText.split(/\r?\n/).find((l) => l.trim()) || `Page ${p.page}`).trim().slice(0, 80);
    docs.upsertSlideNote(db, {
      documentId: doc.id,
      page: p.page,
      title: firstLine,
      kind: "content",
      textMd: cleanText || `(Page ${p.page} image)`,
      figures: [],
      topics: [courseTitle],
      exerciseParts: [],
      source: "text_layer_fallback",
      model: null,
      promptVersion: 1
    });
    const chunkText = `${firstLine}\n${cleanText}`.trim();
    if (chunkText) {
      upsertChunk.run(`slide:${doc.id}:${p.page}:0`, course.id, doc.id, p.page, p.page, firstLine, chunkText, sha(chunkText), now);
    }
  }

  docs.updateDocument(db, doc.id, { status: "ready", title: path.basename(filename, path.extname(filename)) });

  // Ensure a starter course map exists so Course Map + Grounding work immediately.
  const mapRow = db.prepare("SELECT 1 FROM course_maps WHERE course_id = ?").get(course.id);
  if (!mapRow) {
    const starterMap = {
      topics: [{ id: "t1", name: courseTitle, summary: `Preloaded from ${filename} (${pageCount} pages).`, weight: 1, prerequisites: [], slideRefs: [{ documentId: doc.id, pages: rendered.map((p) => p.page) }] }],
      glossary: [],
      formulas: []
    };
    db.prepare("INSERT OR REPLACE INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, ?, ?)")
      .run(course.id, JSON.stringify(starterMap), sha(`${doc.id}:${pageCount}`), now);
  }

  return { courseId: course.id, pageId, documentId: doc.id, pages: pageCount, reused, mode: "fast-text-only" };
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  if (!cli.pdfPath) {
    console.error("Usage: node scripts/preload-course.js --pdf <chapter.pdf> --title \"Analysis I (EPFL)\" [--doc-type slides] [--fast-text-only]");
    process.exit(1);
  }
  const absPdf = path.resolve(process.cwd(), cli.pdfPath);
  if (!existsSync(absPdf)) {
    console.error(`PDF not found: ${absPdf}`);
    process.exit(1);
  }
  const pdfBuffer = readFileSync(absPdf);
  const filename = path.basename(absPdf);
  const absData = path.resolve(ROOT, cli.dataDir);

  if (cli.fastTextOnly) {
    const storage = openStorage({ dataDir: absData });
    const out = await preloadFastTextOnly({ storage, pdfBuffer, filename, courseTitle: cli.title, docType: cli.docType });
    console.log(`Preloaded "${cli.title}" (${out.pages} pages, fast-text-only, 0 LLM calls).`);
    console.log(`  courseId:   ${out.courseId}`);
    console.log(`  documentId: ${out.documentId}`);
    console.log(`  Open URL:   http://localhost:${config.port || 3000}/#/p/${out.pageId}`);
    return;
  }

  const deps = openDeps();
  const { course, pageId } = findOrCreateCourse(deps.storage.db, cli.title);
  const { sha: blobSha } = putBlob(deps.storage, pdfBuffer, "application/pdf");
  let doc = docs.findByBlob(deps.storage.db, course.id, blobSha);
  if (!doc) {
    doc = docs.createDocument(deps.storage.db, {
      courseId: course.id,
      filename,
      blobSha,
      mime: "application/pdf",
      type: cli.docType,
      typeSource: "user"
    });
  }
  deps.runner.enqueue("ingest_document", { courseId: course.id, payload: { documentId: doc.id, dedupeKey: doc.id } });
  console.log(`Ingesting "${filename}" into course "${cli.title}" (full pipeline)...`);
  await deps.runner.drain();
  const finalDoc = docs.getDocument(deps.storage.db, doc.id);
  console.log(`Done! status=${finalDoc?.status}, pages=${finalDoc?.pageCount}`);
  console.log(`  courseId:   ${course.id}`);
  console.log(`  documentId: ${doc.id}`);
  console.log(`  Open URL:   http://localhost:${config.port || 3000}/#/p/${pageId}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error("Preload failed:", err.message);
    process.exit(1);
  });
}
