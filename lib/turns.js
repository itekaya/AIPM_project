// Conversation turns, stored per notebook so the tutor remembers across the pages of a notebook.
import { newId } from "./ids.js";

export function addTurn(db, { notebookId, pageId = null, mode = "ask", sessionId = null, student, tutor, hadDiagram = false, sources = [] }) {
  const id = newId("u");
  db.prepare(`INSERT INTO turns (id, notebook_id, page_id, mode, session_id, student, tutor, had_diagram, sources, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, notebookId, pageId, mode, sessionId, student, tutor, hadDiagram ? 1 : 0, JSON.stringify(sources), Date.now());
  return id;
}

// The latest turns of a mode, oldest first: [{ student, tutor, had_diagram }].
export function recentTurns(db, notebookId, { mode = "ask", limit = 30 } = {}) {
  const rows = db.prepare("SELECT student, tutor, had_diagram FROM turns WHERE notebook_id = ? AND mode = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(notebookId, mode, limit);
  return rows.reverse().map((r) => ({ student: r.student, tutor: r.tutor, had_diagram: Boolean(r.had_diagram) }));
}
