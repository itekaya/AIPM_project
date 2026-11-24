// Exam slot planning: deterministic, budgets, presets, weighting, difficulty, prerequisites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planSlots } from "../lib/exams/slots.js";
import { defaultProfile } from "../prompts/exam_profile.js";

const profile = { ...defaultProfile("fr"), durationMinutes: 180, totalPoints: 60, questionCount: { min: 4, max: 6 }, difficultyMean: 3, subpartsTypical: 3 };
const topics = (n, weights = []) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, name: `Topic ${i + 1}`, weight: weights[i] ?? 1 / n, prerequisites: [] }));
const sum = (a, k) => a.reduce((x, s) => x + s[k], 0);

test("planSlots is deterministic for a seed and different across seeds", () => {
  const map = { topics: topics(8) };
  const a = planSlots({ profile, map, seed: "e1" });
  assert.deepEqual(a, planSlots({ profile, map, seed: "e1" }));
  assert.notDeepEqual(a.map((s) => s.topicId), planSlots({ profile, map, seed: "e2" }).map((s) => s.topicId));
});

test("full exam: question count, points and minutes match the budgets; labels follow the language", () => {
  const slots = planSlots({ profile, map: { topics: topics(8) }, seed: "x" });
  assert.equal(slots.length, 5);
  assert.equal(sum(slots, "points"), 60);
  assert.equal(sum(slots, "minutes"), 180);
  assert.deepEqual(slots.map((s) => s.label), ["Exercice 1", "Exercice 2", "Exercice 3", "Exercice 4", "Exercice 5"]);
  assert.equal(new Set(slots.map((s) => s.topicId)).size, 5);   // no repeats while topics remain
  assert.equal(planSlots({ profile: { ...profile, language: "en" }, map: { topics: topics(8) }, seed: "x" })[0].label, "Question 1");
  const short = planSlots({ profile, map: { topics: topics(8) }, minutes: 90, seed: "x" });
  assert.equal(sum(short, "minutes"), 90);
  assert.equal(short.length, 3);
});

test("structure entries drive type, difficulty, subparts and the point split", () => {
  const structure = [
    { label: "Exercice 1", type: "proof", points: 30, subparts: 4, difficulty: 5, minutes: 120 },
    { label: "Exercice 2", type: "computation", points: 10, subparts: 2, difficulty: 2, minutes: 20 },
    { label: "Exercice 3", type: "conceptual", points: 20, subparts: 1, difficulty: 3, minutes: 40 }
  ];
  const p = { ...profile, structure, questionCount: { min: 3, max: 3 } };
  const slots = planSlots({ profile: p, map: { topics: topics(5) }, seed: "s" });
  assert.deepEqual(slots.map((s) => s.type), ["proof", "computation", "conceptual"]);
  assert.deepEqual(slots.map((s) => s.points), [30, 10, 20]);
  assert.deepEqual(slots.map((s) => s.subparts), [4, 2, 1]);
  const easy = planSlots({ profile: p, map: { topics: topics(5) }, difficulty: "easier", seed: "s" });
  assert.deepEqual(easy.map((s) => s.difficulty), [4, 1, 2]);
  const hard = planSlots({ profile: p, map: { topics: topics(5) }, difficulty: "harder", seed: "s" });
  assert.deepEqual(hard.map((s) => s.difficulty), [5, 3, 4]);   // clamped at 5
});

test("topic preset uses one topic; quiz is small, one sub-question each, restricted types", () => {
  const map = { topics: topics(5) };
  const t = planSlots({ profile, map, preset: "topic", topicId: "t3", seed: "a" });
  assert.equal(t.length, 3);
  assert.ok(t.every((s) => s.topicId === "t3"));
  assert.equal(sum(t, "points"), 30);
  assert.equal(sum(t, "minutes"), 45);
  const q = planSlots({ profile: { ...profile, typeMix: { proof: 0.5, computation: 0.3, conceptual: 0.2 } }, map, preset: "quiz", seed: "b" });
  assert.equal(q.length, 4);
  assert.ok(q.every((s) => s.subparts === 1 && ["conceptual", "computation", "multiple_choice"].includes(s.type)));
  assert.deepEqual(q.map((s) => s.label), ["Q1", "Q2", "Q3", "Q4"]);
  assert.equal(sum(q, "minutes"), 15);
});

test("heavy topics are sampled more often", () => {
  const map = { topics: topics(4, [0.85, 0.05, 0.05, 0.05]) };
  let heavy = 0;
  for (let i = 0; i < 200; i++) if (planSlots({ profile, map, preset: "quiz", seed: `seed${i}` })[0].topicId === "t1") heavy++;
  assert.ok(heavy > 120, `heavy topic first in ${heavy}/200`);
});

test("prerequisites come first and topics repeat only when there are too few", () => {
  const map = { topics: [
    { id: "t1", name: "Advanced", weight: 0.9, prerequisites: ["t2"] },
    { id: "t2", name: "Basics", weight: 0.1, prerequisites: [] }
  ] };
  for (let i = 0; i < 20; i++) {
    const slots = planSlots({ profile: { ...profile, questionCount: { min: 2, max: 2 } }, map, seed: `p${i}` });
    assert.deepEqual(slots.map((s) => s.topicId), ["t2", "t1"]);
  }
  const many = planSlots({ profile, map, seed: "r" });
  assert.equal(many.length, 5);
});
