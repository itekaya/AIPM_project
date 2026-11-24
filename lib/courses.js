// Repository for courses -> notebooks -> pages. All functions take the db first and return
// camelCase objects. Refusals come back as { ok: false, error }.
import { newId } from "./ids.js";
import { tx } from "./db.js";
import { blobPath } from "./blobs.js";

export const EMPTY_DOC = { v: 1, strokes: [], images: [], items: [] };
const MAX_STROKES = 5000;
const MAX_POINTS = 20000;
const MAX_HISTORY = 200;
const MAX_HISTORY_TEXT = 8000;

const courseRow = (r) => r && { id: r.id, title: r.title, language: r.language, createdAt: r.created_at, updatedAt: r.updated_at };
const notebookRow = (r) => r && { id: r.id, courseId: r.course_id, title: r.title, position: r.position, createdAt: r.created_at, updatedAt: r.updated_at };

// Trimmed title of 1-120 characters (or empty when allowed); null when invalid.
export function cleanTitle(title, { allowEmpty = false } = {}) {
  if (typeof title !== "string") return null;
  const t = title.trim();
  if (t.length > 120) return null;
  if (!t && !allowEmpty) return null;
  return t;
}

// ---------- courses ----------

export function listCourses(db) {
  return db
    .prepare(
      `SELECT c.id, c.title, c.updated_at,
         (SELECT COUNT(*) FROM notebooks n WHERE n.course_id = c.id) AS notebook_count,
         (SELECT COUNT(*) FROM pages p JOIN notebooks n ON n.id = p.notebook_id WHERE n.course_id = c.id) AS page_count
       FROM courses c ORDER BY c.updated_at DESC`
    )
    .all()
    .map((r) => ({ id: r.id, title: r.title, notebookCount: r.notebook_count, pageCount: r.page_count, updatedAt: r.updated_at }));
}

export function createCourse(db, { title }) {
  return tx(db, () => {
    const now = Date.now();
    const id = newId("c");
    db.prepare("INSERT INTO courses (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, now, now);
    const { notebook, page } = insertNotebook(db, id, "Notebook 1", 0, now);
    return { course: getCourse(db, id), notebook, page };
  });
}

export function getCourse(db, id) {
  return courseRow(db.prepare("SELECT * FROM courses WHERE id = ?").get(id));
}

export function renameCourse(db, id, title) {
  return db.prepare("UPDATE courses SET title = ?, updated_at = ? WHERE id = ?").run(title, Date.now(), id).changes > 0;
}

export function deleteCourse(db, id) {
  return db.prepare("DELETE FROM courses WHERE id = ?").run(id).changes > 0;
}

// Course with its notebooks, each with its pages (without documents).
export function getCourseTree(db, id) {
  const course = getCourse(db, id);
  if (!course) return null;
  const notebooks = db.prepare("SELECT * FROM notebooks WHERE course_id = ? ORDER BY position, created_at").all(id).map(notebookRow);
  const pages = db
    .prepare(
      `SELECT p.id, p.notebook_id, p.title, p.position, p.kind, p.updated_at FROM pages p
       JOIN notebooks n ON n.id = p.notebook_id WHERE n.course_id = ? ORDER BY p.position, p.created_at`
    )
    .all(id);
  for (const n of notebooks) {
    n.pages = pages
      .filter((p) => p.notebook_id === n.id)
      .map((p) => ({ id: p.id, title: p.title, position: p.position, kind: p.kind, updatedAt: p.updated_at }));
  }
  return { course, notebooks };
}

function touchCourse(db, courseId, now = Date.now()) {
  db.prepare("UPDATE courses SET updated_at = ? WHERE id = ?").run(now, courseId);
}

// ---------- notebooks ----------

function insertNotebook(db, courseId, title, position, now) {
  const id = newId("n");
  db.prepare("INSERT INTO notebooks (id, course_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, courseId, title, position, now, now);
  const page = insertPage(db, id, "", 0, now);
  return { notebook: notebookRow(db.prepare("SELECT * FROM notebooks WHERE id = ?").get(id)), page };
}

export function createNotebook(db, courseId, { title }) {
  return tx(db, () => {
    if (!getCourse(db, courseId)) return null;
    const now = Date.now();
    const pos = db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM notebooks WHERE course_id = ?").get(courseId).p;
    const result = insertNotebook(db, courseId, title, pos, now);
    touchCourse(db, courseId, now);
    return result;
  });
}

// The course's notebook with this title, created (with its first empty page) when missing.
// Returns { notebookId, firstPageId } where firstPageId is set only for a newly created notebook.
export function findOrCreateNotebook(db, courseId, title) {
  const nb = db.prepare("SELECT id FROM notebooks WHERE course_id = ? AND title = ?").get(courseId, title);
  if (nb) return { notebookId: nb.id, firstPageId: null };
  const created = createNotebook(db, courseId, { title });
  return { notebookId: created.notebook.id, firstPageId: created.page.id };
}

export function getNotebook(db, id) {
  return notebookRow(db.prepare("SELECT * FROM notebooks WHERE id = ?").get(id));
}

export function renameNotebook(db, id, title) {
  return db.prepare("UPDATE notebooks SET title = ?, updated_at = ? WHERE id = ?").run(title, Date.now(), id).changes > 0;
}

export function deleteNotebook(db, id) {
  const nb = getNotebook(db, id);
  if (!nb) return { ok: false, notFound: true, error: "Notebook not found." };
  const count = db.prepare("SELECT COUNT(*) AS c FROM notebooks WHERE course_id = ?").get(nb.courseId).c;
  if (count <= 1) return { ok: false, error: "A course keeps at least one notebook. Create another one first, or delete the whole course." };
  db.prepare("DELETE FROM notebooks WHERE id = ?").run(id);
  touchCourse(db, nb.courseId);
  return { ok: true };
}

// ---------- pages ----------

function insertPage(db, notebookId, title, position, now) {
  const id = newId("p");
  db.prepare("INSERT INTO pages (id, notebook_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, notebookId, title, position, now, now);
  return { id, notebookId, title, position, kind: "free", mode: "ask", rev: 0, updatedAt: now };
}

// New page after the page `after` (a page id in the same notebook), else at the end.
export function createPage(db, notebookId, { after } = {}) {
  return tx(db, () => {
    const nb = getNotebook(db, notebookId);
    if (!nb) return null;
    const now = Date.now();
    let position = db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM pages WHERE notebook_id = ?").get(notebookId).p;
    const ref = after ? db.prepare("SELECT position FROM pages WHERE id = ? AND notebook_id = ?").get(after, notebookId) : null;
    if (ref) {
      position = ref.position + 1;
      db.prepare("UPDATE pages SET position = position + 1 WHERE notebook_id = ? AND position >= ?").run(notebookId, position);
    }
    const page = insertPage(db, notebookId, "", position, now);
    touchCourse(db, nb.courseId, now);
    return page;
  });
}

export function getPage(db, id) {
  const r = db
    .prepare(
      `SELECT p.*, n.title AS notebook_title, n.course_id, c.title AS course_title
       FROM pages p JOIN notebooks n ON n.id = p.notebook_id JOIN courses c ON c.id = n.course_id WHERE p.id = ?`
    )
    .get(id);
  if (!r) return null;
  const siblings = db.prepare("SELECT id FROM pages WHERE notebook_id = ? ORDER BY position, created_at").all(r.notebook_id).map((x) => x.id);
  const i = siblings.indexOf(id);
  let doc;
  try {
    doc = JSON.parse(r.doc);
  } catch {
    doc = { ...EMPTY_DOC };
  }
  return {
    page: {
      id: r.id, notebookId: r.notebook_id, courseId: r.course_id, courseTitle: r.course_title, notebookTitle: r.notebook_title,
      title: r.title, kind: r.kind, mode: r.mode, rev: r.rev, doc
    },
    prevId: i > 0 ? siblings[i - 1] : null,
    nextId: i >= 0 && i < siblings.length - 1 ? siblings[i + 1] : null
  };
}

// Stores the document if `rev` is the stored revision; otherwise reports a conflict.
export function savePage(db, id, { rev, doc, title }) {
  return tx(db, () => {
    const now = Date.now();
    const cur = db.prepare("SELECT rev, notebook_id FROM pages WHERE id = ?").get(id);
    if (!cur) return { ok: false, notFound: true };
    if (cur.rev !== rev) return { ok: false, conflict: true, rev: cur.rev };
    if (title === undefined) db.prepare("UPDATE pages SET doc = ?, rev = rev + 1, updated_at = ? WHERE id = ?").run(JSON.stringify(doc), now, id);
    else db.prepare("UPDATE pages SET doc = ?, title = ?, rev = rev + 1, updated_at = ? WHERE id = ?").run(JSON.stringify(doc), title, now, id);
    const nb = db.prepare("SELECT course_id FROM notebooks WHERE id = ?").get(cur.notebook_id);
    touchCourse(db, nb.course_id, now);
    return { ok: true, rev: cur.rev + 1 };
  });
}

export function updatePageMeta(db, id, { title, mode }) {
  if (!db.prepare("SELECT id FROM pages WHERE id = ?").get(id)) return false;
  if (title !== undefined) db.prepare("UPDATE pages SET title = ?, updated_at = ? WHERE id = ?").run(title, Date.now(), id);
  if (mode !== undefined) db.prepare("UPDATE pages SET mode = ? WHERE id = ?").run(mode, id);
  return true;
}

export function deletePage(db, id) {
  const p = db.prepare("SELECT notebook_id FROM pages WHERE id = ?").get(id);
  if (!p) return { ok: false, notFound: true, error: "Page not found." };
  const count = db.prepare("SELECT COUNT(*) AS c FROM pages WHERE notebook_id = ?").get(p.notebook_id).c;
  if (count <= 1) return { ok: false, error: "A notebook keeps at least one page. Add another page first, or clear this one." };
  db.prepare("DELETE FROM pages WHERE id = ?").run(id);
  return { ok: true };
}

// ---------- page document validation ----------

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// Checks a page document from the browser and returns a copy with only the known top-level keys.
// With `storage`, image blobs must exist.
export function validatePageDoc(doc, storage = null, { kind = "free" } = {}) {
  const fail = (error) => ({ ok: false, error });
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return fail("The page document is missing.");
  if (doc.v !== 1) return fail("Unsupported page document version.");
  if (!Array.isArray(doc.strokes) || !Array.isArray(doc.images) || !Array.isArray(doc.items)) return fail("The page document is malformed.");
  if (doc.strokes.length > MAX_STROKES) return fail("The page has too many strokes. Erase or clear some ink.");
  for (const s of doc.strokes) {
    if (!s || !Array.isArray(s.points)) return fail("A stroke is malformed.");
    if (s.points.length > MAX_POINTS) return fail("A stroke has too many points.");
  }
  for (const im of doc.images) {
    if (!im || typeof im.blob !== "string" || !isNum(im.x) || !isNum(im.y) || !isNum(im.w) || !isNum(im.h)) return fail("An image is malformed.");
    if (storage && !blobPath(storage, im.blob)) return fail("An image on the page is not stored on the server. Paste it again.");
  }
  for (const it of doc.items) {
    if (!it || typeof it.kind !== "string" || !Array.isArray(it.ops)) return fail("A page item is malformed.");
  }
  const value = { v: 1, strokes: doc.strokes, images: doc.images, items: doc.items };
  // The exam attempt state (zones of a mock exam page) is only valid on pages of kind "exam".
  if (kind === "exam" && doc.exam && typeof doc.exam === "object") {
    const e = doc.exam;
    if (typeof e.attemptId !== "string" || typeof e.examId !== "string" || !Array.isArray(e.zones) || e.zones.length > 40) return fail("The exam page state is malformed.");
    if (!e.zones.every((z) => z && typeof z.questionId === "string" && isNum(z.y0) && isNum(z.y1))) return fail("The exam answer zones are malformed.");
    value.exam = { attemptId: e.attemptId, examId: e.examId, laidOut: Boolean(e.laidOut), zones: e.zones.map((z) => ({ questionId: z.questionId, y0: z.y0, y1: z.y1 })) };
  }
  if (doc.history !== undefined) {
    if (!Array.isArray(doc.history) || doc.history.length > MAX_HISTORY) return fail("The conversation history is too long.");
    value.history = [];
    for (const h of doc.history) {
      if (!h || typeof h.student !== "string" || typeof h.tutor !== "string") return fail("The conversation history is malformed.");
      if (h.student.length > MAX_HISTORY_TEXT || h.tutor.length > MAX_HISTORY_TEXT) return fail("The conversation history is too long.");
      value.history.push({ student: h.student, tutor: h.tutor, had_diagram: Boolean(h.had_diagram) });
    }
  }
  return { ok: true, value };
}
