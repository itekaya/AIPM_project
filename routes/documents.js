// Course documents: upload, list, change type, delete, retry, page images and notes, exercises.
import express from "express";
import path from "node:path";
import { putBlob, blobUrl } from "../lib/blobs.js";
import * as docs from "../lib/documents.js";
import { getCourse } from "../lib/courses.js";
import { DOC_TYPES, detectFromFilename } from "../lib/ingest/detect.js";
import { findSoffice as realFindSoffice } from "../lib/ingest/convert.js";

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const BY_EXT = {
  pdf: { mime: "application/pdf" },
  png: { mime: "image/png" }, jpg: { mime: "image/jpeg" }, jpeg: { mime: "image/jpeg" },
  pptx: { mime: PPTX, office: true }, ppt: { mime: PPTX, office: true }, odp: { mime: PPTX, office: true },
  docx: { mime: DOCX, office: true }, doc: { mime: DOCX, office: true }, odt: { mime: DOCX, office: true }
};

export function documentsRouter({ storage, runner, config, findSoffice = realFindSoffice }) {
  const { db } = storage;
  const r = express.Router();
  const maxMb = config.ingest?.maxUploadMb || 300;

  const bad = (res, error, status = 400) => res.status(status).json({ error });
  const notFound = (res, what) => bad(res, `${what} not found. Reload the course and try again.`, 404);
  const pairJob = (courseId) => runner.enqueue("pair_exercises", { courseId, payload: { dedupeKey: "pair" } });

  function startIngest(doc) {
    const jobId = runner.enqueue("ingest_document", { courseId: doc.courseId, payload: { documentId: doc.id, dedupeKey: doc.id } });
    return docs.updateDocument(db, doc.id, { jobId, status: "queued", error: null });
  }

  r.post("/api/courses/:id/documents", express.raw({ type: () => true, limit: `${maxMb}mb` }), (req, res) => {
    const course = getCourse(db, req.params.id);
    if (!course) return notFound(res, "Course");

    let filename = "";
    try {
      filename = decodeURIComponent(String(req.get("x-filename") || ""));
    } catch {
      filename = String(req.get("x-filename") || "");
    }
    filename = path.basename(filename.replace(/\\/g, "/")).slice(0, 200);
    if (!filename) return bad(res, "The file name is missing. Upload the file again.");

    const kind = BY_EXT[path.extname(filename).slice(1).toLowerCase()];
    if (!kind) return bad(res, "This file type is not supported. Upload PDF, PNG, JPG, PPTX or DOCX.", 415);
    if (kind.office && !findSoffice(config.ingest)) {
      return bad(res, "To use PowerPoint or Word files, export them to PDF first (or install LibreOffice).", 415);
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) return bad(res, "The file is empty.");

    const given = String(req.get("x-doc-type") || "").trim();
    if (given && !DOC_TYPES.includes(given)) return bad(res, "Unknown document type.");

    const { sha } = putBlob(storage, req.body, kind.mime);
    const existing = docs.findByBlob(db, course.id, sha);
    if (existing) return res.json({ document: present(existing), jobId: null, duplicate: true });

    const guess = detectFromFilename(filename);
    const doc = docs.createDocument(db, {
      courseId: course.id, filename, blobSha: sha, mime: kind.mime,
      type: given || guess.type, typeSource: given ? "user" : guess.confident ? "filename" : "auto"
    });
    const started = startIngest(doc);
    res.status(201).json({ document: present(started), jobId: started.jobId });
  });

  r.get("/api/courses/:id/documents", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    res.json({ documents: docs.listDocuments(db, req.params.id).map(present) });
  });

  r.patch("/api/documents/:id", express.json({ limit: "20kb" }), (req, res) => {
    const doc = docs.getDocument(db, req.params.id);
    if (!doc) return notFound(res, "Document");
    const patch = {};
    if (req.body?.type !== undefined) {
      if (!DOC_TYPES.includes(req.body.type)) return bad(res, "Unknown document type.");
      patch.type = req.body.type;
      patch.typeSource = "user";
    }
    if (req.body?.title !== undefined) {
      if (typeof req.body.title !== "string" || req.body.title.length > 120) return bad(res, "The title must be at most 120 characters.");
      patch.title = req.body.title.trim();
    }
    const updated = docs.updateDocument(db, doc.id, patch);
    if (patch.type) pairJob(doc.courseId);
    res.json({ document: present(updated) });
  });

  r.delete("/api/documents/:id", (req, res) => {
    const doc = docs.getDocument(db, req.params.id);
    if (!doc) return notFound(res, "Document");
    if (doc.jobId) runner.cancel(doc.jobId);
    docs.deleteDocument(db, doc.id);
    pairJob(doc.courseId);
    res.json({ ok: true });
  });

  r.post("/api/documents/:id/retry", (req, res) => {
    const doc = docs.getDocument(db, req.params.id);
    if (!doc) return notFound(res, "Document");
    if (doc.status === "queued" || doc.status === "processing") return bad(res, "This document is still being processed.", 409);
    const started = startIngest(doc);
    res.json({ document: present(started), jobId: started.jobId });
  });

  r.get("/api/documents/:id/pages/:n", (req, res) => {
    const doc = docs.getDocument(db, req.params.id);
    if (!doc) return notFound(res, "Document");
    const n = Number(req.params.n);
    const page = Number.isInteger(n) ? docs.getDocPage(db, doc.id, n) : null;
    if (!page) return notFound(res, "Page");
    const note = docs.getSlideNote(db, doc.id, n);
    res.json({
      page: n, imageUrl: blobUrl(page.imageSha), width: page.width, height: page.height,
      notes: note && { title: note.title, kind: note.kind, textMd: note.textMd, figures: note.figures, topics: note.topics }
    });
  });

  r.get("/api/courses/:id/exercises", (req, res) => {
    if (!getCourse(db, req.params.id)) return notFound(res, "Course");
    res.json({
      exercises: docs.listExercises(db, req.params.id).map((e) => ({
        id: e.id, documentId: e.documentId, label: e.label, sourceType: e.sourceType, hasSolution: Boolean(e.solutionMd), pages: e.pages,
        // Additive: a short statement for the Materials exercise browser ("Solve on whiteboard").
        statementMd: String(e.statementMd || "").slice(0, 1200)
      }))
    });
  });

  return r;
}

function present(d) {
  return {
    id: d.id, filename: d.filename, title: d.title, type: d.type, typeSource: d.typeSource, status: d.status,
    pageCount: d.pageCount, error: d.error, job: d.job ?? null, pagesDone: d.pagesDone ?? null,
    unreadPages: d.unreadPages ?? 0, readError: d.readError ?? null,
    // Additive: Moodle-synced documents have no page images; the UI opens their lecture notes instead.
    source: String(d.blobSha || "").startsWith("moodle:") ? "moodle" : "upload"
  };
}
