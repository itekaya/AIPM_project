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
const MAX_NOTES = 200;
const MAX_NOTE_TEXT = 16000;
const MAX_NOTE_HTML = 32000;
const VALID_STROKE_TOOLS = new Set(["pen", "highlighter", "select"]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const RGB_COLOR_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/;
const SAFE_COLOR_NAMES = new Set([
  "transparent", "inherit", "black", "white", "red", "blue", "green", "yellow", "orange",
  "purple", "pink", "gray", "grey", "teal", "indigo", "amber", "rose", "emerald", "cyan",
  "violet", "slate", "crimson", "navy", "gold", "lime", "brown", "coral", "maroon", "olive",
  "silver", "aqua", "fuchsia"
]);
const SAFE_NOTE_TINTS = new Set([
  "transparent", "cream", "blush", "mint", "paper", "sand", "sky", "lavender", "lemon", "peach", "sage"
]);
const ALLOWED_NOTE_TAGS = new Set([
  "b", "strong", "i", "em", "u", "mark", "br", "div", "p", "ul", "ol", "li", "span", "code", "h3"
]);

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

// ---------- page document validation & live sync merge ----------

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function isSafeCssColor(val) {
  if (typeof val !== "string") return false;
  const v = val.trim();
  if (!v) return false;
  return HEX_COLOR_RE.test(v) || RGB_COLOR_RE.test(v) || SAFE_COLOR_NAMES.has(v.toLowerCase());
}

function sanitizeInlineStyle(rawStyle) {
  if (typeof rawStyle !== "string") return "";
  const cleaned = rawStyle.replace(/[\u0000-\u001f]/g, "");
  if (/[\\]|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|@import|behavior\s*:/i.test(cleaned)) {
    // Still salvage safe declarations by checking each part individually below, dropping dangerous ones.
  }
  const out = [];
  for (const part of cleaned.split(";")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    let prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (!val || /[\\]|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:/i.test(val)) continue;
    if (prop === "background") prop = "background-color";
    if (prop !== "color" && prop !== "background-color") continue;
    if (!isSafeCssColor(val)) continue;
    out.push(`${prop}: ${val}`);
  }
  return out.join("; ");
}

// Strips <script>, on*= handlers, javascript: URLs, and non-allowlisted tags from rich-text canvas notes.
// Keeps only safe inline formatting tags with safe color / background-color styles.
export function sanitizeNoteHtml(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.slice(0, MAX_NOTE_HTML);
  // Remove HTML comments and dangerous paired blocks (multi-pass against nested obfuscation).
  for (let pass = 0; pass < 4; pass++) {
    const prev = s;
    s = s
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<(script|style|iframe|object|embed|svg|math)\b[^>]*$/gi, "");
    if (s === prev) break;
  }
  // Allowlist tags and keep only sanitized style="color/background-color" on opening tags.
  s = s.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g, (_match, slash, rawTag, attrs) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_NOTE_TAGS.has(tag)) return "";
    if (tag === "br") return slash ? "" : "<br>";
    if (slash) return `</${tag}>`;
    const styleMatch = attrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawStyle = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? styleMatch[3] ?? "") : "";
    const safeStyle = sanitizeInlineStyle(rawStyle);
    return safeStyle ? `<${tag} style="${safeStyle}">` : `<${tag}>`;
  });
  // Neutralize any lingering javascript: / vbscript: protocol strings.
  s = s.replace(/j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/gi, "").replace(/v\s*b\s*s\s*c\s*r\s*i\s*p\s*t\s*:/gi, "");
  return s;
}

// Checks a page document from the browser and returns a copy with only the known top-level keys.
// With `storage`, image blobs must exist.
export function validatePageDoc(doc, storage = null, { kind = "free" } = {}) {
  const fail = (error) => ({ ok: false, error });
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return fail("The page document is missing.");
  if (doc.v !== 1) return fail("Unsupported page document version.");
  if (!Array.isArray(doc.strokes) || !Array.isArray(doc.images) || !Array.isArray(doc.items)) return fail("The page document is malformed.");
  if (doc.strokes.length > MAX_STROKES) return fail("The page has too many strokes. Erase or clear some ink.");
  const strokes = [];
  for (const s of doc.strokes) {
    if (!s || typeof s !== "object" || !Array.isArray(s.points)) return fail("A stroke is malformed.");
    if (s.points.length > MAX_POINTS) return fail("A stroke has too many points.");
    if (s.tool !== undefined && (typeof s.tool !== "string" || !VALID_STROKE_TOOLS.has(s.tool))) {
      return fail("A stroke tool is not supported.");
    }
    if (s.color !== undefined && s.color !== null && (typeof s.color !== "string" || !HEX_COLOR_RE.test(s.color))) {
      return fail("A stroke color is malformed.");
    }
    if (s.width !== undefined && (!isNum(s.width) || s.width < 1 || s.width > 48)) {
      return fail("A stroke width is out of range.");
    }
    if (s.opacity !== undefined && (!isNum(s.opacity) || s.opacity < 0.05 || s.opacity > 1)) {
      return fail("A stroke opacity is out of range.");
    }
    const clean = {};
    if (s.id !== undefined) clean.id = s.id;
    if (s.uid !== undefined && typeof s.uid === "string") clean.uid = s.uid.slice(0, 80);
    if (s.tool !== undefined) clean.tool = s.tool;
    if (s.color !== undefined && s.color !== null) clean.color = s.color;
    if (s.width !== undefined) clean.width = s.width;
    if (s.opacity !== undefined) clean.opacity = s.opacity;
    if (s.sent !== undefined) clean.sent = Boolean(s.sent);
    if (s.updatedAt !== undefined && isNum(s.updatedAt)) clean.updatedAt = s.updatedAt;
    if (s.clientId !== undefined && typeof s.clientId === "string") clean.clientId = s.clientId.slice(0, 80);
    clean.points = s.points;
    strokes.push(clean);
  }
  for (const im of doc.images) {
    if (!im || typeof im.blob !== "string" || !isNum(im.x) || !isNum(im.y) || !isNum(im.w) || !isNum(im.h)) return fail("An image is malformed.");
    if (storage && !blobPath(storage, im.blob)) return fail("An image on the page is not stored on the server. Paste it again.");
  }
  for (const it of doc.items) {
    if (!it || typeof it.kind !== "string" || !Array.isArray(it.ops)) return fail("A page item is malformed.");
  }
  const value = { v: 1, strokes, images: doc.images, items: doc.items };
  // Optional rich-text canvas notes (validated & XSS-sanitized). Accepts string or finite numeric id, and hex/rgb/named tints for bg.
  if (doc.notes !== undefined) {
    if (!Array.isArray(doc.notes) || doc.notes.length > MAX_NOTES) return fail("The page has too many text notes.");
    value.notes = [];
    for (const n of doc.notes) {
      const validStrId = typeof n?.id === "string" && n.id.trim().length > 0 && n.id.length <= 80;
      const validNumId = typeof n?.id === "number" && Number.isFinite(n.id) && n.id >= 0;
      if (!n || typeof n !== "object" || (!validStrId && !validNumId)) {
        return fail("A text note is malformed.");
      }
      if (!isNum(n.x) || !isNum(n.y) || !isNum(n.w) || n.w <= 0 || n.w > 5000) {
        return fail("A text note position is malformed.");
      }
      if (n.h !== undefined && (!isNum(n.h) || n.h <= 0 || n.h > 10000)) {
        return fail("A text note height is malformed.");
      }
      if (n.text !== undefined && (typeof n.text !== "string" || n.text.length > MAX_NOTE_TEXT)) {
        return fail("A text note is too long.");
      }
      if (n.html !== undefined && (typeof n.html !== "string" || n.html.length > MAX_NOTE_HTML)) {
        return fail("A text note is too long.");
      }
      if (
        n.bg !== undefined && n.bg !== null && n.bg !== ""
        && (typeof n.bg !== "string" || (!isSafeCssColor(n.bg) && !SAFE_NOTE_TINTS.has(n.bg.trim().toLowerCase())))
      ) {
        return fail("A text note background color is malformed.");
      }
      if (n.updatedAt !== undefined && !isNum(n.updatedAt)) {
        return fail("A text note timestamp is malformed.");
      }
      const cleanNote = { id: validStrId ? n.id.trim() : n.id, x: n.x, y: n.y, w: n.w };
      if (n.h !== undefined) cleanNote.h = n.h;
      if (n.text !== undefined) cleanNote.text = n.text;
      if (n.html !== undefined) cleanNote.html = sanitizeNoteHtml(n.html);
      if (n.bg !== undefined && n.bg !== null && n.bg !== "") cleanNote.bg = n.bg.trim();
      if (n.updatedAt !== undefined) cleanNote.updatedAt = n.updatedAt;
      value.notes.push(cleanNote);
    }
  }
  if (doc.camera !== undefined) {
    const c = doc.camera;
    if (!c || typeof c !== "object" || !isNum(c.x) || !isNum(c.y) || !isNum(c.zoom) || c.zoom <= 0 || c.zoom > 10) {
      return fail("The camera state is malformed.");
    }
    value.camera = { x: c.x, y: c.y, zoom: c.zoom };
  }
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

function sameStrokeOrigin(a, b) {
  const p0 = a?.points?.[0];
  const q0 = b?.points?.[0];
  if (!p0 || !q0) return false;
  return p0.x === q0.x && p0.y === q0.y && p0.t === q0.t;
}

// Merges two validated page documents when concurrent edits arrive from iPad & Laptop.
export function mergePageDocs(currentDoc, incomingDoc) {
  const cur = currentDoc && typeof currentDoc === "object" ? currentDoc : EMPTY_DOC;
  const inc = incomingDoc && typeof incomingDoc === "object" ? incomingDoc : EMPTY_DOC;

  // Merge strokes: preserve unique strokes from both devices, resolving colliding numeric IDs safely.
  const mergedStrokes = [...(Array.isArray(cur.strokes) ? cur.strokes : [])];
  let maxNumericId = mergedStrokes.reduce((m, s) => (typeof s?.id === "number" && Number.isFinite(s.id) ? Math.max(m, s.id) : m), 0);
  for (const s of (Array.isArray(inc.strokes) ? inc.strokes : [])) {
    if (s.uid) {
      const idx = mergedStrokes.findIndex((x) => x.uid === s.uid);
      if (idx >= 0) { mergedStrokes[idx] = s; continue; }
    }
    if (s.id !== undefined) {
      const idx = mergedStrokes.findIndex((x) => x.id === s.id);
      if (idx >= 0) {
        if (sameStrokeOrigin(mergedStrokes[idx], s) || typeof s.id === "string") {
          mergedStrokes[idx] = s;
        } else {
          // Concurrent numeric ID collision (e.g. both devices drew stroke #3): keep both!
          maxNumericId += 1;
          mergedStrokes.push({ ...s, id: maxNumericId });
        }
        continue;
      }
      if (typeof s.id === "number" && Number.isFinite(s.id)) maxNumericId = Math.max(maxNumericId, s.id);
    }
    mergedStrokes.push(s);
  }
  if (mergedStrokes.length > MAX_STROKES) mergedStrokes.splice(0, mergedStrokes.length - MAX_STROKES);

  // Merge images by id (or blob+position).
  const imgKey = (im) => (im?.id !== undefined ? `id:${im.id}` : `${im.blob}:${im.x}:${im.y}`);
  const imgMap = new Map();
  for (const im of (Array.isArray(cur.images) ? cur.images : [])) imgMap.set(imgKey(im), im);
  for (const im of (Array.isArray(inc.images) ? inc.images : [])) imgMap.set(imgKey(im), im);

  // Merge tutor items by id.
  const itemKey = (it, i) => (it?.id !== undefined ? `id:${it.id}` : `idx:${i}:${it.kind}:${it.x}:${it.y}`);
  const itemMap = new Map();
  (Array.isArray(cur.items) ? cur.items : []).forEach((it, i) => itemMap.set(itemKey(it, i), it));
  (Array.isArray(inc.items) ? inc.items : []).forEach((it, i) => itemMap.set(itemKey(it, i), it));

  const out = {
    v: 1,
    strokes: mergedStrokes,
    images: [...imgMap.values()],
    items: [...itemMap.values()]
  };

  // Merge rich-text notes by id, preferring the newer updatedAt (or incoming on tie).
  if (Array.isArray(cur.notes) || Array.isArray(inc.notes)) {
    const noteMap = new Map();
    for (const n of (Array.isArray(cur.notes) ? cur.notes : [])) noteMap.set(String(n.id), n);
    for (const n of (Array.isArray(inc.notes) ? inc.notes : [])) {
      const key = String(n.id);
      const prev = noteMap.get(key);
      if (!prev || (n.updatedAt ?? Infinity) >= (prev.updatedAt ?? 0)) {
        noteMap.set(key, n);
      }
    }
    out.notes = [...noteMap.values()].slice(0, MAX_NOTES);
  }

  if (inc.camera !== undefined) out.camera = inc.camera;
  else if (cur.camera !== undefined) out.camera = cur.camera;

  if (inc.exam !== undefined) out.exam = inc.exam;
  else if (cur.exam !== undefined) out.exam = cur.exam;

  if (Array.isArray(cur.history) || Array.isArray(inc.history)) {
    const ch = Array.isArray(cur.history) ? cur.history : [];
    const ih = Array.isArray(inc.history) ? inc.history : [];
    out.history = ih.length >= ch.length ? ih : ch;
  }

  return out;
}

// Live real-time sync save (never throws 409): merges concurrent edits when baseRev lags cur.rev,
// otherwise saves directly so intentional erasures/edits stick cleanly, and always bumps rev.
export function syncPage(db, id, { doc, title, baseRev = null }) {
  return tx(db, () => {
    const now = Date.now();
    const cur = db.prepare("SELECT doc, title, rev, notebook_id FROM pages WHERE id = ?").get(id);
    if (!cur) return { ok: false, notFound: true };
    let curDoc = EMPTY_DOC;
    try {
      curDoc = JSON.parse(cur.doc);
    } catch {
      curDoc = { ...EMPTY_DOC };
    }
    const merged = Number.isInteger(baseRev) && baseRev < cur.rev;
    const finalDoc = merged ? mergePageDocs(curDoc, doc) : doc;
    const finalTitle = title !== undefined ? title : cur.title;
    const nextRev = cur.rev + 1;
    if (title === undefined) {
      db.prepare("UPDATE pages SET doc = ?, rev = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(finalDoc), nextRev, now, id);
    } else {
      db.prepare("UPDATE pages SET doc = ?, title = ?, rev = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(finalDoc), finalTitle, nextRev, now, id);
    }
    const nb = db.prepare("SELECT course_id FROM notebooks WHERE id = ?").get(cur.notebook_id);
    if (nb) touchCourse(db, nb.course_id, now);
    return { ok: true, rev: nextRev, doc: finalDoc, title: finalTitle, merged };
  });
}
