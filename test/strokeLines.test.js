// Stroke line segmentation on synthetic handwriting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { segmentLines } from "../public/strokeLines.js";

let id = 0;
// A stroke covering the given box (a short diagonal-ish scribble across it).
const stroke = (x, y, w, h) => ({ id: ++id, points: [{ x, y }, { x: x + w / 2, y: y + h }, { x: x + w, y }] });
// A row of n letters, each 14 wide and `h` tall, at row top y.
const row = (x0, y, n, h = 24) => Array.from({ length: n }, (_, i) => stroke(x0 + i * 20, y, 14, h));

test("three rows of writing become three lines, top to bottom", () => {
  const strokes = [...row(40, 200, 6), ...row(40, 40, 6), ...row(40, 120, 6)];
  const lines = segmentLines(strokes);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => Math.round(l.box.y)), [40, 120, 200]);
  assert.ok(lines.every((l) => l.strokeIds.length === 6));
});

test("an exponent written high stays with its line", () => {
  const strokes = [...row(40, 100, 3), stroke(100, 94, 8, 10), ...row(40, 200, 3)];
  const lines = segmentLines(strokes);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].strokeIds.length, 4);
});

test("a fraction (bar between numerator and denominator) is one line", () => {
  const strokes = [stroke(40, 100, 14, 22), stroke(60, 100, 14, 22), stroke(36, 126, 44, 1), stroke(40, 130, 14, 22), stroke(60, 130, 14, 22)];
  const lines = segmentLines(strokes);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].strokeIds.length, 5);
});

test("a wide horizontal gap splits two columns of work on the same row", () => {
  const strokes = [...row(40, 100, 3), ...row(600, 100, 3)];
  const lines = segmentLines(strokes);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].box.x < lines[1].box.x);
});

test("no strokes, no lines", () => {
  assert.deepEqual(segmentLines([]), []);
});
