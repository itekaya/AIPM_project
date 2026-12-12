// Conversation turns, stored per notebook so the tutor remembers across the pages of a notebook.
import { newId } from "./ids.js";

export function addTurn(db, {
  notebookId,
  pageId = null,
  mode = "ask",
  sessionId = null,
  student,
  tutor,
  hadDiagram = false,
  sources = [],
  hintLevel = 0,
  turnStage = null,
  inputMode = null,
  callId = null
}) {
  const id = newId("u");
  db.prepare(`INSERT INTO turns
    (id, notebook_id, page_id, mode, session_id, student, tutor, had_diagram, sources, hint_level, turn_stage, input_mode, call_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, notebookId, pageId, mode, sessionId, student, tutor, hadDiagram ? 1 : 0, JSON.stringify(sources), hintLevel, turnStage, inputMode, callId, Date.now());
  return id;
}

// The latest turns of a mode, oldest first: [{ student, tutor, had_diagram, hint_level, turn_stage }].
export function recentTurns(db, notebookId, { mode = "ask", limit = 30 } = {}) {
  const rows = db.prepare("SELECT student, tutor, had_diagram, hint_level, turn_stage, page_id FROM turns WHERE notebook_id = ? AND mode = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(notebookId, mode, limit);
  return rows.reverse().map((r) => ({
    student: r.student,
    tutor: r.tutor,
    had_diagram: Boolean(r.had_diagram),
    hint_level: Number.isInteger(r.hint_level) ? r.hint_level : 0,
    turn_stage: r.turn_stage || null,
    page_id: r.page_id || null
  }));
}
