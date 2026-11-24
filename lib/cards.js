// Flashcards: repository, due queue and review (FSRS scheduling + mastery updates).
import { newId } from "./ids.js";
import { tokenize } from "./search/text.js";
import { jaccard } from "./exams/similarity.js";
import { schedule } from "./fsrs.js";
import { updateMastery } from "./mastery.js";
import { getCourseMap } from "./knowledge/courseMap.js";

export const KINDS = ["definition", "formula", "concept", "procedure", "mistake"];

const parse = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};

function cardOf(r) {
  const source = parse(r.source, {});
  return {
    id: r.id, courseId: r.course_id, topicId: r.topic_id, topicName: r.topic_name, front: r.front, back: r.back, kind: r.kind,
    language: r.language, origin: r.origin, source, spoken: source.spoken || "", suspended: Boolean(r.suspended), state: r.state,
    stability: r.stability, difficulty: r.difficulty, dueAt: r.due_at, lastReviewAt: r.last_review_at, reps: r.reps, lapses: r.lapses,
    createdAt: r.created_at
  };
}

const fsrsState = (c) => ({ state: c.state, stability: c.stability, difficulty: c.difficulty, dueAt: c.dueAt, lastReviewAt: c.lastReviewAt, reps: c.reps, lapses: c.lapses });

export function getCard(db, id) {
  const r = db.prepare("SELECT * FROM cards WHERE id = ?").get(id);
  return r ? cardOf(r) : null;
}

export function listCards(db, courseId, { topicId } = {}) {
  const rows = topicId
    ? db.prepare("SELECT * FROM cards WHERE course_id = ? AND topic_id = ? ORDER BY created_at, rowid").all(courseId, topicId)
    : db.prepare("SELECT * FROM cards WHERE course_id = ? ORDER BY topic_name, created_at, rowid").all(courseId);
  return rows.map(cardOf);
}

// rows: [{courseId, topicId?, topicName?, front, back, kind, language?, origin, source?}]. Skips near-duplicate fronts
// (Jaccard >= 0.7 on tokens) within the course, including duplicates inside the batch. Returns the inserted cards.
export function createCards(db, rows) {
  const out = [];
  const seen = new Map();   // courseId -> token lists of fronts
  const ins = db.prepare(`INSERT INTO cards (id, course_id, topic_id, topic_name, front, back, kind, language, origin, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const now = Date.now();
  db.transaction(() => {
    for (const r of rows) {
      if (!seen.has(r.courseId)) seen.set(r.courseId, db.prepare("SELECT front FROM cards WHERE course_id = ?").all(r.courseId).map((x) => tokenize(x.front)));
      const list = seen.get(r.courseId);
      const tokens = tokenize(r.front);
      if (list.some((t) => jaccard(tokens, t) >= 0.7)) continue;
      list.push(tokens);
      const id = newId("k");
      ins.run(id, r.courseId, r.topicId || null, r.topicName || "", r.front, r.back, KINDS.includes(r.kind) ? r.kind : "concept",
        r.language || "en", r.origin, JSON.stringify(r.source || {}), now, now);
      out.push(getCard(db, id));
    }
  })();
  return out;
}

export function updateCard(db, id, { front, back, suspended }) {
  const c = getCard(db, id);
  if (!c) return null;
  db.prepare("UPDATE cards SET front = ?, back = ?, suspended = ?, updated_at = ? WHERE id = ?")
    .run(front ?? c.front, back ?? c.back, suspended === undefined ? Number(c.suspended) : Number(Boolean(suspended)), Date.now(), id);
  return getCard(db, id);
}

export function deleteCard(db, id) {
  return db.prepare("DELETE FROM cards WHERE id = ?").run(id).changes > 0;
}

function localMidnight(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Cards first reviewed since local midnight (they used up the new-card budget of the day).
function newToday(db, courseId, now) {
  return db.prepare(`SELECT COUNT(*) AS n FROM (SELECT card_id, MIN(at) AS first FROM card_reviews GROUP BY card_id) x
    JOIN cards c ON c.id = x.card_id WHERE c.course_id = ? AND x.first >= ?`).get(courseId, localMidnight(now)).n;
}

// { cards, due, newAvailable }: due cards by due time, new cards (mistakes first, weakest topics first) interleaved one per 4 due.
export function dueQueue(db, courseId, now = Date.now(), { newPerDay = 20, limit = 50 } = {}) {
  const due = db.prepare("SELECT * FROM cards WHERE course_id = ? AND suspended = 0 AND state != 'new' AND due_at <= ? ORDER BY due_at").all(courseId, now).map(cardOf);
  const budget = Math.max(0, newPerDay - newToday(db, courseId, now));
  const mastery = new Map(db.prepare("SELECT topic_id, score FROM topic_mastery WHERE course_id = ?").all(courseId).map((r) => [r.topic_id, r.score]));
  const weights = new Map((getCourseMap(db, courseId)?.map.topics || []).map((t) => [t.id, t.weight || 0]));
  const fresh = db.prepare("SELECT * FROM cards WHERE course_id = ? AND suspended = 0 AND state = 'new'").all(courseId).map(cardOf)
    .sort((a, b) =>
      (b.origin === "mistake") - (a.origin === "mistake")
      || (mastery.get(a.topicId) ?? 0.5) - (mastery.get(b.topicId) ?? 0.5)
      || (weights.get(b.topicId) ?? 0) - (weights.get(a.topicId) ?? 0)
      || a.createdAt - b.createdAt);
  const news = fresh.slice(0, budget);
  const cards = [];
  let ni = 0;
  due.forEach((c, i) => {
    cards.push(c);
    if ((i + 1) % 4 === 0 && ni < news.length) cards.push(news[ni++]);
  });
  while (ni < news.length) cards.push(news[ni++]);
  return { cards: cards.slice(0, limit), due: due.length, newAvailable: news.length };
}

// Applies a rating: updates the card, logs the review and nudges topic mastery.
export function reviewCard(db, cardId, rating, { mode = "cards", answer = null, now = Date.now(), retention = 0.9, maxIntervalDays = 365 } = {}) {
  const c = getCard(db, cardId);
  if (!c) return null;
  const { card: n, log } = schedule(fsrsState(c), rating, now, { retention, maxIntervalDays });
  db.transaction(() => {
    db.prepare(`UPDATE cards SET state = ?, stability = ?, difficulty = ?, due_at = ?, last_review_at = ?, reps = ?, lapses = ?, updated_at = ? WHERE id = ?`)
      .run(n.state, n.stability, n.difficulty, n.dueAt, n.lastReviewAt, n.reps, n.lapses, now, cardId);
    db.prepare("INSERT INTO card_reviews (card_id, at, rating, elapsed_days, stability, difficulty, mode, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(cardId, now, rating, log.elapsedDays, log.stability, log.difficulty, mode, answer ? String(answer).slice(0, 1000) : null);
    if (c.topicId) updateMastery(db, c.courseId, c.topicId, c.topicName, rating >= 3 ? 1 : rating === 2 ? 0.6 : 0, { alpha: 0.1 });
  })();
  return getCard(db, cardId);
}

// The four possible outcomes of the next review, without saving anything: [{rating, dueAt, intervalMs}].
export function previewCard(db, cardId, now = Date.now(), { retention = 0.9, maxIntervalDays = 365 } = {}) {
  const c = getCard(db, cardId);
  if (!c) return null;
  return [1, 2, 3, 4].map((rating) => {
    const { card: n } = schedule(fsrsState(c), rating, now, { retention, maxIntervalDays });
    return { rating, dueAt: n.dueAt, intervalMs: n.dueAt - now };
  });
}

// Per course with cards: how many are due and how many new ones can be started today.
export function dueSummary(db, now = Date.now(), { newPerDay = 20 } = {}) {
  const courses = db.prepare("SELECT c.id, c.title FROM courses c WHERE EXISTS (SELECT 1 FROM cards k WHERE k.course_id = c.id) ORDER BY c.updated_at DESC").all();
  return courses.map((c) => {
    const q = dueQueue(db, c.id, now, { newPerDay, limit: 1 });
    return { courseId: c.id, title: c.title, due: q.due, newAvailable: q.newAvailable };
  });
}

// Heuristic language of a text: "fr" or "en".
export function detectLanguage(text) {
  const t = ` ${String(text).toLowerCase()} `;
  const count = (words) => words.reduce((a, w) => a + (t.split(` ${w} `).length - 1), 0);
  const fr = count(["le", "la", "les", "des", "est", "une", "un", "et", "du", "que", "pour", "dans", "sont"]) + (t.match(/[éèêàçùô]/g) || []).length * 0.5;
  const en = count(["the", "of", "is", "are", "and", "to", "that", "for", "in", "with", "what"]);
  return fr > en ? "fr" : "en";
}
