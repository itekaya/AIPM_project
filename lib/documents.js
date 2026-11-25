// Repository for course documents, their rendered pages, per-page notes and exercises.
// Rows are mapped to camelCase objects; JSON columns are parsed here.
import { newId } from "./ids.js";
import { tx } from "./db.js";

function parse(s, fallback) {
  try {
    return s == null ? fallback : JSON.parse(s);
  } catch {
    return fallback;
  }
}

function docRow(r) {
  return r && {
    id: r.id, courseId: r.course_id, filename: r.filename, title: r.title, blobSha: r.blob_sha, pdfSha: r.pdf_sha,
    mime: r.mime, type: r.type, typeSource: r.type_source, status: r.status, pageCount: r.page_count,
    error: r.error, jobId: r.job_id, createdAt: r.created_at, updatedAt: r.updated_at
  };
}

export function createDocument(db, { courseId, filename, blobSha, mime, type = "other", typeSource = "auto" }) {
  const id = newId("d");
  const t = Date.now();
  db.prepare(`INSERT INTO documents (id, course_id, filename, title, blob_sha, mime, type, type_source, status, created_at, updated_at)
    VALUES (?, ?, ?, '', ?, ?, ?, ?, 'queued', ?, ?)`).run(id, courseId, filename, blobSha, mime, type, typeSource, t, t);
  return getDocument(db, id);
}

export function getDocument(db, id) {
  return docRow(db.prepare("SELECT * FROM documents WHERE id = ?").get(id));
}

export function findByBlob(db, courseId, sha) {
  return docRow(db.prepare("SELECT * FROM documents WHERE course_id = ? AND blob_sha = ?").get(courseId, sha));
}

const COLUMNS = {
  title: "title", type: "type", typeSource: "type_source", status: "status", pageCount: "page_count",
  error: "error", jobId: "job_id", pdfSha: "pdf_sha"
};

// patch: any of title, type, typeSource, status, pageCount, error, jobId, pdfSha.
export function updateDocument(db, id, patch) {
  const sets = [];
  const args = [];
  for (const [k, col] of Object.entries(COLUMNS)) {
    if (patch[k] !== undefined) {
      sets.push(`${col} = ?`);
      args.push(patch[k]);
    }
  }
  if (!sets.length) return getDocument(db, id);
  db.prepare(`UPDATE documents SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...args, Date.now(), id);
  return getDocument(db, id);
}

// Cascades to pages, notes and exercises; blobs stay on disk.
export function deleteDocument(db, id) {
  return db.prepare("DELETE FROM documents WHERE id = ?").run(id).changes > 0;
}

// Documents of a course with the progress of their ingestion job (null when it is no longer active).
export function listDocuments(db, courseId) {
  const rows = db.prepare("SELECT * FROM documents WHERE course_id = ? ORDER BY created_at, id").all(courseId);
  const job = db.prepare("SELECT status, stage, done, failed, total FROM jobs WHERE id = ?");
  return rows.map((r) => {
    const d = docRow(r);
    const j = d.jobId ? job.get(d.jobId) : null;
    d.job = j && (j.status === "queued" || j.status === "running") ? { status: j.status, stage: j.stage, done: j.done, failed: j.failed, total: j.total } : null;
    // Page-level progress for the render and extract stages (task counts are batches, not pages).
    d.pagesDone = null;
    if (d.job?.stage === "render") d.pagesDone = db.prepare("SELECT COUNT(*) AS c FROM doc_pages WHERE document_id = ?").get(d.id).c;
    if (d.job?.stage === "extract") d.pagesDone = db.prepare("SELECT COUNT(*) AS c FROM slide_notes WHERE document_id = ? AND source != 'text_layer_fallback'").get(d.id).c;
    // Pages the model never delivered (only the raw text layer was kept), and why.
    d.unreadPages = db.prepare("SELECT COUNT(*) AS c FROM slide_notes WHERE document_id = ? AND source = 'text_layer_fallback'").get(d.id).c;
    d.readError = d.unreadPages && d.jobId
      ? db.prepare("SELECT error FROM tasks WHERE job_id = ? AND status = 'failed' AND error IS NOT NULL ORDER BY updated_at DESC LIMIT 1").get(d.jobId)?.error ?? null
      : null;
    return d;
  });
}

export function upsertDocPage(db, { documentId, page, imageSha, width, height, textLayer = "", hasImages = false, pathOps = 0 }) {
  db.prepare(`INSERT OR REPLACE INTO doc_pages (document_id, page, image_sha, width, height, text_layer, has_images, path_ops)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(documentId, page, imageSha, width, height, textLayer, hasImages ? 1 : 0, pathOps);
}

function pageRow(r) {
  return r && {
    documentId: r.document_id, page: r.page, imageSha: r.image_sha, width: r.width, height: r.height,
    textLayer: r.text_layer, hasImages: Boolean(r.has_images), pathOps: r.path_ops
  };
}

export function getDocPage(db, documentId, page) {
  return pageRow(db.prepare("SELECT * FROM doc_pages WHERE document_id = ? AND page = ?").get(documentId, page));
}

export function listDocPages(db, documentId) {
  return db.prepare("SELECT * FROM doc_pages WHERE document_id = ? ORDER BY page").all(documentId).map(pageRow);
}

export function upsertSlideNote(db, { documentId, page, title = "", kind = "content", textMd = "", figures = [], topics = [], exerciseParts = [], source, model = null, promptVersion = null }) {
  db.prepare(`INSERT OR REPLACE INTO slide_notes
    (document_id, page, title, kind, text_md, figures, topics, exercise_parts, source, model, prompt_version, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    documentId, page, title, kind, textMd, JSON.stringify(figures), JSON.stringify(topics), JSON.stringify(exerciseParts),
    source, model, promptVersion, Date.now()
  );
}

function noteRow(r) {
  return r && {
    documentId: r.document_id, page: r.page, title: r.title, kind: r.kind, textMd: r.text_md,
    figures: parse(r.figures, []), topics: parse(r.topics, []), exerciseParts: parse(r.exercise_parts, []),
    source: r.source, model: r.model, promptVersion: r.prompt_version
  };
}

export function getSlideNote(db, documentId, page) {
  return noteRow(db.prepare("SELECT * FROM slide_notes WHERE document_id = ? AND page = ?").get(documentId, page));
}

export function getSlideNotes(db, documentId) {
  return db.prepare("SELECT * FROM slide_notes WHERE document_id = ? ORDER BY page").all(documentId).map(noteRow);
}

function exerciseRow(r) {
  return r && {
    id: r.id, courseId: r.course_id, documentId: r.document_id, sourceType: r.source_type, label: r.label,
    labelKey: r.label_key, position: r.position, statementMd: r.statement_md, pages: parse(r.pages, []),
    solutionMd: r.solution_md, solutionDocumentId: r.solution_document_id, solutionPages: parse(r.solution_pages, []),
    pairMethod: r.pair_method, knowledge: parse(r.knowledge, null), knowledgeHash: r.knowledge_hash, topicId: r.topic_id
  };
}

export function listExercises(db, courseId) {
  return db.prepare(`SELECT e.* FROM exercises e JOIN documents d ON d.id = e.document_id
    WHERE e.course_id = ? ORDER BY d.created_at, d.id, e.position`).all(courseId).map(exerciseRow);
}

export function listExercisesOfDocument(db, documentId) {
  return db.prepare("SELECT * FROM exercises WHERE document_id = ? ORDER BY position").all(documentId).map(exerciseRow);
}

// Replaces all exercises of a document. rows: { sourceType, label, labelKey, position, statementMd, pages, solutionMd?, solutionDocumentId?, solutionPages?, pairMethod? }
export function replaceExercises(db, courseId, documentId, rows) {
  tx(db, () => {
    db.prepare("DELETE FROM exercises WHERE document_id = ?").run(documentId);
    const ins = db.prepare(`INSERT INTO exercises
      (id, course_id, document_id, source_type, label, label_key, position, statement_md, pages, solution_md, solution_document_id, solution_pages, pair_method, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const t = Date.now();
    for (const r of rows) {
      ins.run(newId("x"), courseId, documentId, r.sourceType, r.label, r.labelKey, r.position, r.statementMd, JSON.stringify(r.pages || []),
        r.solutionMd ?? null, r.solutionDocumentId ?? null, JSON.stringify(r.solutionPages || []), r.pairMethod ?? null, t, t);
    }
  });
}

export function setExercisePairing(db, exerciseId, { solutionMd, solutionDocumentId, solutionPages = [], pairMethod }) {
  db.prepare(`UPDATE exercises SET solution_md = ?, solution_document_id = ?, solution_pages = ?, pair_method = ?, updated_at = ? WHERE id = ?`)
    .run(solutionMd ?? null, solutionDocumentId ?? null, JSON.stringify(solutionPages), pairMethod ?? null, Date.now(), exerciseId);
}

// Clears pairing made across documents (keeps same-document solutions) so pairing can be recomputed.
export function clearCrossPairing(db, courseId) {
  db.prepare(`UPDATE exercises SET solution_md = NULL, solution_document_id = NULL, solution_pages = '[]', pair_method = NULL, updated_at = ?
    WHERE course_id = ? AND (pair_method IS NULL OR pair_method != 'same_doc')`).run(Date.now(), courseId);
}

export function getExercisesByIds(db, ids) {
  if (!ids.length) return [];
  return db.prepare(`SELECT * FROM exercises WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids).map(exerciseRow);
}

export function setExerciseKnowledge(db, id, knowledge, hash) {
  db.prepare("UPDATE exercises SET knowledge = ?, knowledge_hash = ? WHERE id = ?").run(JSON.stringify(knowledge), hash, id);
}

export function setExerciseTopic(db, id, topicId) {
  db.prepare("UPDATE exercises SET topic_id = ? WHERE id = ?").run(topicId ?? null, id);
}
