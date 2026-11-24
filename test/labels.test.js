// Exercise label normalization and filename-based document type detection.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeLabel } from "../lib/ingest/labels.js";
import { detectFromFilename } from "../lib/ingest/detect.js";

test("normalizeLabel reduces labels to a key, main number and sub part", () => {
  const cases = [
    ["Exercice 3 b)", { key: "ex 3", main: 3, sub: "b" }],
    ["Problem 12", { key: "ex 12", main: 12, sub: "" }],
    ["Q4", { key: "ex 4", main: 4, sub: "" }],
    ["Exercise 3(a)", { key: "ex 3", main: 3, sub: "a" }],
    ["EXERCICE 10", { key: "ex 10", main: 10, sub: "" }],
    ["Q 4.2", { key: "ex 4", main: 4, sub: "2" }],
    ["Exercice 1 :", { key: "ex 1", main: 1, sub: "" }],
    ["Exo 3 bonus", { key: "ex 3", main: 3, sub: "" }],
    ["Bonus", { key: "ex ?bonus", main: null, sub: "" }]
  ];
  for (const [label, want] of cases) assert.deepEqual(normalizeLabel(label), want, label);
  assert.equal(normalizeLabel("Exercice 3").key, normalizeLabel("exercise 3 a)").key);
});

test("detectFromFilename follows the rules in order", () => {
  const cases = [
    ["Serie_03_corrige.pdf", "solutions", true],
    ["Examen final 2022.pdf", "past_exam", true],
    ["Exam_2022_solutions.pdf", "past_exam_solutions", true],
    ["midterm-corrige.pdf", "past_exam_solutions", true],
    ["Série 4.pdf", "exercises", true],
    ["problem_set_2.pdf", "exercises", true],
    ["HW3.pdf", "exercises", true],
    ["Lecture05_Bayes.pdf", "slides", true],
    ["Chapitre 2 - Intégrales.pdf", "slides", true],
    ["week5_solutions.pdf", "solutions", true],
    ["cheatsheet.pdf", "notes", false],
    ["Formulaire.pdf", "notes", false],
    ["scan.pdf", "other", false]
  ];
  for (const [name, type, confident] of cases) assert.deepEqual(detectFromFilename(name), { type, confident }, name);
});
