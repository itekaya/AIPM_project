// Numeric checks of worked solutions: steps, chains, equations, derivatives, low confidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSteps } from "../lib/review/steps.js";
import { runChecks, checkIdentity, checkEquationStep } from "../lib/review/check.js";
import { compileExpression } from "../public/mathexpr.js";

const L = (formula, relation = "identity", confidence = 1) => ({ id: formula, box: { x: 0, y: 0, w: 10, h: 10 }, text: formula, formula, relation, confidence });
const run = (lines) => runChecks(buildSteps(lines));
const E = (t) => compileExpression(t);

test("identity: expansion ok, wrong expansion is an error", () => {
  assert.equal(checkIdentity(E("(x+1)^2"), E("x^2 + 2x + 1")).status, "ok");
  const bad = checkIdentity(E("(x+1)^2"), E("x^2 + 1"));
  assert.equal(bad.status, "error");
  assert.match(bad.detail, /x = /);
});

test("a chain with = continuation is checked link by link", () => {
  const [a, b, c] = run([L("(x+1)^2 - (x-1)^2"), L("= x^2 + 2x + 1 - x^2 + 2x - 1"), L("= 4x")]);
  assert.equal(a.status, "unchecked");   // no relation to check on its own
  assert.equal(b.status, "ok");
  assert.equal(c.status, "ok");
  const wrong = run([L("(x+1)^2 - (x-1)^2"), L("= 2x")]);
  assert.equal(wrong[1].status, "error");
});

test("equation steps: equivalent ok, lost root error, added root unsure", () => {
  const eq = (t) => ({ lhs: E(t.split("=")[0]), rhs: E(t.split("=")[1]) });
  assert.equal(checkEquationStep(eq("2x + 4 = 0"), eq("x = -2")).status, "ok");
  const lost = checkEquationStep(eq("x^2 = 4"), eq("x = 2"));
  assert.equal(lost.status, "error");
  assert.match(lost.detail, /lost/);
  const added = checkEquationStep(eq("x = 2"), eq("x^2 = 4"));
  assert.equal(added.status, "unsure");
  const steps = run([L("2x + 4 = 0", "equation"), L("2x = -4", "equation"), L("x = -2", "equation")]);
  assert.deepEqual(steps.map((s) => s.status), ["unchecked", "ok", "ok"]);
  assert.equal(run([L("x + 1 = 3", "equation"), L("x = 3", "equation")])[1].status, "error");
});

test("derivative claims are compared with a numeric derivative", () => {
  const ok = run([L("f(x) = sin(x^2)"), L("f'(x) = 2x*cos(x^2)")]);
  assert.equal(ok[1].status, "ok");
  assert.equal(ok[1].method, "numeric");
  const bad = run([L("f(x) = sin(x^2)"), L("f'(x) = cos(x^2)")]);
  assert.equal(bad[1].status, "error");
  assert.match(bad[1].detail, /derivative/);
});

test("too few valid samples are left unchecked", () => {
  assert.equal(checkIdentity(E("sqrt(-x^2 - 1)"), E("sqrt(-x^2 - 1)")).status, "unchecked");
});

test("a low-confidence reading turns an error into unsure", () => {
  const [r] = run([L("(x+1)^2 = x^2 + 1", "identity", 0.4)]);
  assert.equal(r.status, "unsure");
  assert.match(r.detail, /misread/);
});

test("text-only lines are unchecked", () => {
  assert.equal(run([{ id: 1, box: {}, text: "Therefore", formula: null, relation: "none", confidence: 1 }])[0].status, "unchecked");
});
