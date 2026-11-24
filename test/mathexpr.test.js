// mathexpr: single-variable graphs stay unchanged; multi-variable expressions and relations for checking work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compileFormula, compileExpression, parseRelation } from "../public/mathexpr.js";

test("compileFormula is unchanged for graph formulas", () => {
  assert.ok(Math.abs(compileFormula("y = 2sin(x) + x^2")(1) - (2 * Math.sin(1) + 1)) < 1e-12);
  assert.equal(compileFormula("sqrt(1 - x^2)")(0.6), 0.8);
  assert.ok(Math.abs(compileFormula("xsin x")(1) - Math.sin(1)) < 1e-12);
  assert.equal(compileFormula("f(x) = x(x + 1)")(2), 6);
  assert.equal(compileFormula("y"), null);          // only x is a variable here
  assert.equal(compileFormula("x +"), null);
  assert.equal(compileFormula("constructor(x)"), null);
});

test("compileExpression reads several variables, greek words and superscripts", () => {
  const a = compileExpression("2ab + c");
  assert.deepEqual(a.vars, ["a", "b", "c"]);
  assert.equal(a.fn({ a: 1, b: 2, c: 3 }), 7);
  assert.deepEqual(compileExpression("x_1 + x2").vars, ["x2", "x_1"]);
  const t = compileExpression("theta^2");
  assert.deepEqual(t.vars, ["theta"]);
  assert.equal(t.fn({ theta: 3 }), 9);
  assert.deepEqual(compileExpression("e^x").vars, ["x"]);   // e stays a constant
  assert.equal(compileExpression("x²+1").fn({ x: 3 }), 10);
  assert.deepEqual(compileExpression("xsin(x)").vars, ["x"]);
  assert.equal(compileExpression("x +"), null);
  assert.equal(compileExpression("x".repeat(400)), null);
});

test("parseRelation splits at the single = and rejects two", () => {
  const r = parseRelation("(x+1)^2 = x^2 + 2x + 1");
  assert.deepEqual([r.lhsText, r.rhsText], ["(x+1)^2", "x^2 + 2x + 1"]);
  assert.ok(r.lhs && r.rhs);
  assert.equal(parseRelation("a = b = c"), null);
  assert.equal(parseRelation("no equals here"), null);
  const lead = parseRelation("= 2x");
  assert.equal(lead.lhs, null);
  assert.ok(lead.rhs);
  assert.ok(parseRelation("a ≡ b").rhs);
});
