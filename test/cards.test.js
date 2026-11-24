// Flashcards: generation job, dedupe, queue, review and spoken grading.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCourse } from "../lib/courses.js";
import * as repo from "../lib/exams/repo.js";
import * as cards from "../lib/cards.js";
import { listMastery } from "../lib/mastery.js";
import { startApp, mockFetch, chatResponse } from "./helpers.js";

const config = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [], cards: { newPerDay: 3, retention: 0.9, maxIntervalDays: 365, perTopic: 8 }
};

function seed(storage) {
  const { course } = createCourse(storage.db, { title: "Analysis" });
  const map = {
    topics: [{ id: "t1", name: "Limits", summary: "Limits of sequences", weight: 0.6, prerequisites: [], slideRefs: [] },
      { id: "t2", name: "Series", summary: "Convergence of series", weight: 0.4, prerequisites: [], slideRefs: [] }],
    glossary: [{ term: "limit", definition: "the value a sequence approaches", topicId: "t1" }], formulas: []
  };
  storage.db.prepare("INSERT INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, 'h', 1)").run(course.id, JSON.stringify(map));
  return course;
}

const base = (courseId, front, extra = {}) => ({ courseId, topicId: "t1", topicName: "Limits", front, back: "answer", kind: "concept", language: "en", origin: "course", ...extra });

test("createCards skips near-duplicate fronts, also within a batch", async () => {
  const t = await startApp({ config });
  try {
    const course = seed(t.storage);
    const made = cards.createCards(t.storage.db, [base(course.id, "What is the limit of a convergent sequence?"), base(course.id, "What is the limit of a convergent sequence"), base(course.id, "State the squeeze theorem")]);
    assert.equal(made.length, 2);
    assert.equal(cards.createCards(t.storage.db, [base(course.id, "What is the limit of a convergent sequence?")]).length, 0);
  } finally {
    t.close();
  }
});

test("job cards_generate inserts course cards and mistake cards mapped to topics by name", async () => {
  const seen = { topic: 0, mistakes: 0 };
  const fetchImpl = mockFetch((url, init) => {
    const sys = JSON.parse(init.body).messages[0].content;
    if (sys.includes("You write flashcards")) {
      seen.topic++;
      return chatResponse({ cards: [{ front: `Question number ${seen.topic} about topic`, back: "Answer", kind: "definition", spoken: "spoken question" }] });
    }
    if (sys.includes("turn a student's mistakes")) {
      seen.mistakes++;
      return chatResponse({ cards: [{ front: "When does the ratio test fail?", back: "When the ratio tends to 1.", topic: "series", spoken: "when does the ratio test fail" }] });
    }
    return new Response("{}", { status: 500 });
  });
  const t = await startApp({ config, fetchImpl });
  try {
    const course = seed(t.storage);
    const post = (path, body) => fetch(`${t.base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post(`/api/courses/${course.id}/cards/generate`, {})).status, 202);
    await t.runner.drain();
    let list = cards.listCards(t.storage.db, course.id);
    assert.equal(list.length, 2);
    assert.equal(list[0].origin, "course");
    assert.equal(list[0].spoken, "spoken question");

    // a graded attempt with a mistake
    const db = t.storage.db;
    const exam = repo.createExam(db, { courseId: course.id, title: "E", preset: "full", options: {} });
    const qid = repo.saveQuestion(db, exam.id, {
      position: 1, slot: { label: "Question 1" }, topicId: "t2", topicName: "Series", points: 4, minutes: 10, type: "computation", difficulty: 3,
      statementMd: "Study $\sum 1/n$", subparts: [], solutionMd: "diverges", finalAnswers: [], markingScheme: [], verification: {}
    });
    db.prepare("INSERT INTO exam_attempts (id, exam_id, course_id, status, started_at, graded_at) VALUES ('a1', ?, ?, 'graded', 1, ?)").run(exam.id, course.id, Date.now());
    db.prepare("INSERT INTO attempt_answers (id, attempt_id, question_id, max_points, status, mistakes) VALUES ('r1', 'a1', ?, 4, 'graded', ?)")
      .run(qid, JSON.stringify([{ description: "used the ratio test when the ratio is 1", topic: "Series" }]));
    assert.equal((await post(`/api/courses/${course.id}/cards/generate`, { fromMistakes: true })).status, 202);
    await t.runner.drain();
    list = cards.listCards(t.storage.db, course.id);
    const m = list.find((c) => c.origin === "mistake");
    assert.ok(m);
    assert.equal(m.topicId, "t2");
    assert.equal(m.kind, "mistake");
    assert.equal(seen.mistakes, 1);
  } finally {
    t.close();
  }
});

test("dueQueue: due first, mistakes first among new, daily new limit since local midnight, interleaving", async () => {
  const t = await startApp({ config });
  try {
    const db = t.storage.db;
    const course = seed(t.storage);
    const now = Date.now();
    const made = cards.createCards(db, [
      ...[1, 2, 3, 4, 5].map((i) => base(course.id, `alpha${i} bravo${i} charlie${i}`, { topicId: "t2", topicName: "Series" })),
      base(course.id, "delta echo foxtrot golf", { origin: "mistake", kind: "mistake" })
    ]);
    // five cards already reviewed and due; the sixth is the mistake card (new)
    const ids = made.map((c) => c.id);
    for (let i = 0; i < 5; i++) db.prepare("UPDATE cards SET state = 'review', stability = 3, difficulty = 5, due_at = ?, last_review_at = ?, reps = 1 WHERE id = ?").run(now - (10 - i) * 1000, now - 3 * 86400000, ids[i]);
    const extra = cards.createCards(db, [1, 2, 3].map((i) => base(course.id, `hotel${i} india${i} juliet${i}`, { topicId: "t1" })));
    const q = cards.dueQueue(db, course.id, now, { newPerDay: 3 });
    assert.equal(q.due, 5);
    assert.equal(q.newAvailable, 3);
    assert.equal(q.cards[0].id, ids[0]);
    assert.equal(q.cards[4].origin, "mistake");   // after 4 due cards comes one new card, the mistake first
    assert.equal(q.cards.length, 8);
    assert.ok(extra.length === 3);

    // reviewing a new card today uses up one of the 3 daily new cards
    cards.reviewCard(db, q.cards[4].id, 3, { now });
    assert.equal(cards.dueQueue(db, course.id, now, { newPerDay: 3 }).newAvailable, 2);
  } finally {
    t.close();
  }
});

test("reviewCard logs the review, schedules the card and updates mastery with alpha 0.1", async () => {
  const t = await startApp({ config });
  try {
    const db = t.storage.db;
    const course = seed(t.storage);
    const [c] = cards.createCards(db, [base(course.id, "unique front text here")]);
    const now = Date.now();
    const done = cards.reviewCard(db, c.id, 3, { now });
    assert.equal(done.state, "review");
    assert.ok(done.dueAt > now);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM card_reviews WHERE card_id = ?").get(c.id).n, 1);
    assert.equal(listMastery(db, course.id)[0].score, 1);
    cards.reviewCard(db, c.id, 1, { now: now + 1000 });
    assert.ok(Math.abs(listMastery(db, course.id)[0].score - 0.9) < 1e-9);   // 0.1 * 0 + 0.9 * 1
  } finally {
    t.close();
  }
});

test("API: review preview changes nothing, train grade skips the model on an empty answer", async () => {
  let modelCalls = 0;
  const fetchImpl = mockFetch(() => {
    modelCalls++;
    return chatResponse({ verdict: "correct", rating: 3, feedback: "Right." });
  });
  const t = await startApp({ config, fetchImpl });
  try {
    const course = seed(t.storage);
    const [c] = cards.createCards(t.storage.db, [base(course.id, "front text for api")]);
    const post = (path, body) => fetch(`${t.base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
    const pv = await (await post(`/api/cards/${c.id}/review?preview=1`)).json();
    assert.equal(pv.outcomes.length, 4);
    assert.equal(cards.getCard(t.storage.db, c.id).reps, 0);
    assert.equal(t.storage.db.prepare("SELECT COUNT(*) AS n FROM card_reviews").get().n, 0);

    const empty = await (await post("/api/train/grade", { cardId: c.id, answer: "  " })).json();
    assert.deepEqual([empty.verdict, empty.rating, modelCalls], ["wrong", 1, 0]);
    const ok = await (await post("/api/train/grade", { cardId: c.id, answer: "it is the limit" })).json();
    assert.deepEqual([ok.verdict, ok.rating, modelCalls], ["correct", 3, 1]);

    const summary = await (await fetch(`${t.base}/api/review/summary`)).json();
    assert.equal(summary.courses[0].newAvailable, 1);
    assert.equal((await post(`/api/cards/${c.id}/review`, { rating: 9 })).status, 400);
    const rev = await (await post(`/api/cards/${c.id}/review`, { rating: 4, mode: "train", answer: "x" })).json();
    assert.equal(rev.card.reps, 1);
  } finally {
    t.close();
  }
});
