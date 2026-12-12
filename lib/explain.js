// Explain mode: the student teaches a topic and an AI "classmate" who does not know it asks pointed questions.
// Each turn uses separate model calls with separated knowledge: the hidden analysis sees the course material, the
// classmate never does, and a leak check compares the classmate's reply with the hidden facts.
import { newId } from "./ids.js";
import { getPage } from "./courses.js";
import { addTurn } from "./turns.js";
import { updateMastery } from "./mastery.js";
import { retrieve } from "./search/retrieve.js";
import { getCourseMap } from "./knowledge/courseMap.js";
import { detectLanguage } from "./exams/profile.js";
import tutorQuery from "../prompts/tutor_query.js";
import analyzePrompt from "../prompts/explain_analyze.js";
import classmatePrompt from "../prompts/explain_classmate.js";
import leakPrompt from "../prompts/explain_leak_check.js";
import summaryPrompt from "../prompts/explain_summary.js";

const MAX_MATERIAL = 10;
const MATERIAL_CHARS = 9000;

export class ExplainError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const parse = (s, d) => {
  try {
    return s ? JSON.parse(s) : d;
  } catch {
    return d;
  }
};
const emptyState = () => ({ materialChunkIds: [], covered: [], gaps: [], errors: [], beliefs: [], understanding: 0, turns: 0, lastProbe: null });

function sessionRow(r) {
  return r && {
    id: r.id, pageId: r.page_id, notebookId: r.notebook_id, courseId: r.course_id, topicId: r.topic_id, topicText: r.topic_text,
    language: r.language, state: { ...emptyState(), ...parse(r.state, {}) }, status: r.status, summary: r.summary
  };
}

export function getSession(db, id) {
  return sessionRow(db.prepare("SELECT * FROM explain_sessions WHERE id = ?").get(id));
}

export function getActiveSession(db, pageId) {
  return sessionRow(db.prepare("SELECT * FROM explain_sessions WHERE page_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(pageId));
}

function saveState(db, session) {
  db.prepare("UPDATE explain_sessions SET state = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(session.state), Date.now(), session.id);
}

// Finishes any active session of the page (without a summary), then opens a new one.
export function startSession(deps, { pageId, topicId = null, topicText }) {
  const { db } = deps.storage;
  const page = getPage(db, pageId);
  if (!page) throw new ExplainError("This page no longer exists. Go back to the course and open it again.", 404);
  const topic = typeof topicText === "string" ? topicText.trim().slice(0, 200) : "";
  if (!topic) throw new ExplainError("Pick a topic to explain first.");
  const now = Date.now();
  const id = newId("s");
  db.transaction(() => {
    db.prepare("UPDATE explain_sessions SET status = 'finished', updated_at = ? WHERE page_id = ? AND status = 'active'").run(now, pageId);
    db.prepare(`INSERT INTO explain_sessions (id, page_id, notebook_id, course_id, topic_id, topic_text, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, pageId, page.page.notebookId, page.page.courseId, topicId, topic, JSON.stringify(emptyState()), now, now);
  })();
  return getSession(db, id);
}

// Non-spoiler progress for the live Feynman bar: never includes corrections, gap concepts or the probe's answer.
export function sessionProgress(state = {}) {
  const open = (list) => (Array.isArray(list) ? list.filter((x) => !x.addressed).length : 0);
  const understanding = Number(state.understanding);
  return {
    understanding: Number.isFinite(understanding) ? Math.max(0, Math.min(1, understanding)) : 0,
    covered: Array.isArray(state.covered) ? state.covered.slice(0, 24) : [],
    openGapsCount: open(state.gaps),
    openErrorsCount: open(state.errors),
    turns: Number(state.turns) || 0,
    readyToFinish: (Number(state.turns) || 0) >= 1 && state.lastProbe?.strategy === "wrap_up"
  };
}

// Merges a new analysis into the state: ids are kept, new items continue the numbering, and a belief is resolved
// as soon as the item it targets is addressed.
export function mergeState(state, analysis) {
  const next = { ...state, gaps: [...state.gaps], errors: [...state.errors], beliefs: state.beliefs.map((b) => ({ ...b })) };
  const num = (list, prefix) => list.reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, "")) || 0), 0);
  const mergeList = (list, incoming, prefix, fields) => {
    let n = num(list, prefix);
    for (const item of incoming) {
      const i = item.id ? list.findIndex((x) => x.id === item.id) : -1;
      if (i >= 0) list[i] = { ...list[i], ...item, addressed: list[i].addressed || item.addressed };
      else list.push({ ...item, id: item.id && !list.some((x) => x.id === item.id) && new RegExp(`^${prefix}\\d+$`).test(item.id) ? item.id : `${prefix}${++n}` });
    }
  };
  mergeList(next.gaps, analysis.gaps, "g");
  mergeList(next.errors, analysis.errors, "e");
  next.covered = [...new Set([...state.covered, ...analysis.covered])];
  next.understanding = analysis.understanding;
  next.turns = (state.turns || 0) + 1;
  next.lastProbe = analysis.next_probe;
  const addressed = new Set([...next.gaps, ...next.errors].filter((x) => x.addressed).map((x) => x.id));
  for (const b of next.beliefs) if (addressed.has(b.targetId)) b.resolved = true;
  return next;
}

export function templateQuestion(probe, language) {
  return language === "en"
    ? `Wait, I'm not sure I get it: ${probe.questionFocus}?`
    : `Attends, je ne suis pas sûr de comprendre : ${probe.questionFocus} ?`;
}

function conversationOf(db, sessionId, limit = 12) {
  const rows = db.prepare("SELECT student, tutor FROM turns WHERE session_id = ? ORDER BY created_at, rowid").all(sessionId);
  return rows.flatMap((r) => [{ who: "They", text: r.student }, { who: "You", text: r.tutor }]).slice(-limit);
}

function studentMessages(db, sessionId) {
  return db.prepare("SELECT student FROM turns WHERE session_id = ? ORDER BY created_at, rowid").all(sessionId).map((r) => r.student);
}

// Material the analysis may see: remembered chunks plus fresh retrieval, at most 10 chunks and 9000 characters.
async function materialFor(deps, session, query, first) {
  const { db } = deps.storage;
  let ids = [...session.state.materialChunkIds];
  if (first) {
    const map = getCourseMap(db, session.courseId);
    const summary = session.topicId ? map?.map.topics.find((t) => t.id === session.topicId)?.summary || "" : "";
    const q = `${session.topicText} ${summary}`;
    let found = await retrieve(deps, session.courseId, { query: q, k: 8, topicIds: session.topicId ? [session.topicId] : undefined });
    if (found.length < 3) found = await retrieve(deps, session.courseId, { query: q, k: 8 });
    ids = found.map((f) => f.chunkId);
  } else if (query.trim()) {
    ids.push(...(await retrieve(deps, session.courseId, { query, k: 3 })).map((f) => f.chunkId));
  }
  ids = [...new Set(ids)].slice(0, MAX_MATERIAL);
  const material = [];
  let used = 0;
  for (const id of ids) {
    const c = db.prepare("SELECT title, text FROM chunks WHERE id = ?").get(id);
    if (!c) continue;
    if (used + c.text.length > MATERIAL_CHARS && material.length) break;
    used += c.text.length;
    material.push({ label: `M${material.length + 1}`, title: c.title, text: c.text, id });
  }
  session.state.materialChunkIds = material.map((m) => m.id);
  return material;
}

const labelsOf = (diagram) => (diagram?.elements || []).filter((e) => e.type === "label" || e.label).map((e) => e.text || e.label);

// deps: { storage, llm, pool, logger, config }; input: { pageId, text, inkImage }.
export async function explainTurn(deps, { pageId, text, inkImage }) {
  const { db } = deps.storage;
  const session = getActiveSession(db, pageId);
  if (!session) throw new ExplainError("Pick a topic to explain first.");
  const { courseId } = session;

  let reading = "";
  if (inkImage) {
    try {
      const { value } = await deps.llm.callJson(tutorQuery, { text, inkImage, regionImage: null }, { role: "fast", feature: "query", courseId });
      reading = value.ink_reading;
    } catch (err) {
      deps.logger?.error?.("[explain] could not read the handwriting:", err?.message);
    }
  }
  const studentText = [typeof text === "string" ? text.trim() : "", reading].filter(Boolean).join("\n");
  if (!studentText) throw new ExplainError("Write or type your explanation first.");
  const language = session.language !== "auto" ? session.language : detectLanguage(`${session.topicText} ${studentText}`);

  const first = session.state.turns === 0;
  const material = await materialFor(deps, session, studentText, first);
  const explanation = [...studentMessages(db, session.id), studentText].join("\n");
  const conversation = conversationOf(db, session.id);
  const previous = session.state.turns ? session.state : null;

  const allowDiagram = deps.config?.enableFreehandDiagram === true;

  // 1. hidden analysis: sees the true material
  const { value: analysis } = await deps.llm.callJson(analyzePrompt, { topic: session.topicText, material, explanation, conversation, previous, _enableFreehandDiagram: allowDiagram },
    { role: "reasoning", temperature: 0.2, cache: false, feature: "explain", courseId });
  session.state = mergeState(session.state, analysis);
  const probe = analysis.next_probe;

  // 2. the classmate: never sees material or corrections
  const beliefs = session.state.beliefs.filter((b) => !b.resolved);
  const askClassmate = async (avoid) => (await deps.llm.callJson(classmatePrompt, { topicText: session.topicText, conversation: [...conversation, { who: "They", text: studentText }], beliefs, probe, avoid, _enableFreehandDiagram: allowDiagram },
    { role: "tutor", temperature: 0.8, maxTokens: allowDiagram ? 2500 : 1200, cache: false, feature: "explain", courseId })).value;
  let reply = await askClassmate();

  // 3. leak check
  const hidden = [
    ...session.state.errors.filter((e) => !e.addressed && e.correction).map((e) => e.correction),
    ...session.state.gaps.filter((g) => !g.addressed).map((g) => g.concept), probe.correctAnswer
  ].filter(Boolean);
  if (hidden.length) {
    const said = [...studentMessages(db, session.id), studentText].slice(-2);
    const check = async (r) => (await deps.llm.callJson(leakPrompt, { hidden, said, text: r.text, labels: labelsOf(r.diagram) },
      { role: "fast", temperature: 0, cache: false, feature: "explain", courseId })).value;
    let leak = await check(reply);
    if (leak.leaks) {
      reply = await askClassmate(leak.what);
      leak = await check(reply);
      if (leak.leaks) reply = { text: templateQuestion(probe, language), diagram: null };
    }
  }

  if (probe.strategy === "wrong_drawing" && reply.diagram) {
    const n = session.state.beliefs.length + 1;
    session.state.beliefs.push({ id: `b${n}`, targetId: probe.targetId, belief: probe.misconception, resolved: false });
  } else if (probe.misconception && probe.targetId && !session.state.beliefs.some((b) => b.targetId === probe.targetId && !b.resolved)) {
    session.state.beliefs.push({ id: `b${session.state.beliefs.length + 1}`, targetId: probe.targetId, belief: probe.misconception, resolved: false });
  }

  addTurn(db, { notebookId: session.notebookId, pageId, mode: "explain", sessionId: session.id, student: studentText, tutor: reply.text, hadDiagram: Boolean(reply.diagram) });
  saveState(db, session);
  return { result: { student_ink_reading: reading, reply: { text: reply.text, diagram: reply.diagram, sources: [] } }, sessionId: session.id, progress: sessionProgress(session.state) };
}

// Writes the teacher-voice summary, updates mastery and closes the session.
export async function finishSession(deps, sessionId) {
  const { db } = deps.storage;
  const session = getSession(db, sessionId);
  if (!session) throw new ExplainError("This explanation session no longer exists.", 404);
  if (session.status === "finished" && session.summary) {
    return { result: { student_ink_reading: "", reply: { text: session.summary, diagram: null, sources: [] } }, sessionId, score: session.state.finalScore ?? null, topicsToReview: session.state.topicsToReview ?? [] };
  }
  if (!session.state.turns) throw new ExplainError("Explain something first, then press Finish.");
  const material = await materialFor(deps, session, "", false);
  const { value } = await deps.llm.callJson(summaryPrompt, { topic: session.topicText, material, state: session.state, conversation: conversationOf(db, session.id, 30) },
    { role: "reasoning", temperature: 0.3, feature: "explain", courseId: session.courseId });
  // Kept so a repeated /finish returns the same scorecard.
  session.state.finalScore = value.score ?? null;
  session.state.topicsToReview = Array.isArray(value.topicsToReview) ? value.topicsToReview : [];
  db.prepare("UPDATE explain_sessions SET status = 'finished', summary = ?, state = ?, updated_at = ? WHERE id = ?")
    .run(value.text, JSON.stringify(session.state), Date.now(), session.id);
  if (session.topicId) updateMastery(db, session.courseId, session.topicId, session.topicText, value.score);
  addTurn(db, { notebookId: session.notebookId, pageId: session.pageId, mode: "explain", sessionId: session.id, student: "(finished)", tutor: value.text });
  return { result: { student_ink_reading: "", reply: { text: value.text, diagram: null, sources: [] } }, sessionId, score: value.score, topicsToReview: value.topicsToReview };
}
