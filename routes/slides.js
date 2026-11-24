// Slide browsing for the page view: documents of a course and the page images of one document.
import express from "express";
import * as docs from "../lib/documents.js";
import { getCourse } from "../lib/courses.js";
import { blobUrl } from "../lib/blobs.js";

export function slidesRouter({ storage }) {
  const { db } = storage;
  const r = express.Router();

  r.get("/api/courses/:id/slides", (req, res) => {
    if (!getCourse(db, req.params.id)) return res.status(404).json({ error: "Course not found. Reload and try again." });
    const documentId = typeof req.query.documentId === "string" ? req.query.documentId : "";
    if (!documentId) {
      const documents = docs.listDocuments(db, req.params.id)
        .filter((d) => d.status === "ready")
        .map((d) => ({ id: d.id, title: d.title || d.filename, filename: d.filename, type: d.type, pageCount: d.pageCount }));
      return res.json({ documents });
    }
    const doc = docs.getDocument(db, documentId);
    if (!doc || doc.courseId !== req.params.id) return res.status(404).json({ error: "Document not found. Reload and try again." });
    const notes = new Map(docs.getSlideNotes(db, doc.id).map((n) => [n.page, n]));
    res.json({
      pages: docs.listDocPages(db, doc.id).map((p) => ({ page: p.page, imageUrl: blobUrl(p.imageSha), width: p.width, height: p.height, title: notes.get(p.page)?.title || "" }))
    });
  });

  return r;
}
