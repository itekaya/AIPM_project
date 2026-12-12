// Unit & HTTP tests for the deterministic, assertion-gated math & physics diagram engine
// (lib/diagrams.js, routes/diagrams.js, and tutor.js diagramSpec integration).
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDiagram, DIAGRAM_TEMPLATES, DiagramError } from "../lib/diagrams.js";
import { DIAGRAM_TYPES, sanitizeDiagram, validateTutorReply } from "../tutor.js";
import { compileFormula } from "../public/mathexpr.js";
import { startApp, mockFetch, chatResponse } from "./helpers.js";

function assertConformsToRenderSchema(diagram) {
  assert.ok(diagram && typeof diagram === "object");
  assert.ok(Number.isFinite(diagram.width) && diagram.width > 0 && diagram.width <= 1000);
  assert.ok(Number.isFinite(diagram.height) && diagram.height > 0 && diagram.height <= 1000);
  assert.ok(Array.isArray(diagram.elements) && diagram.elements.length > 0 && diagram.elements.length <= 90);
  for (const el of diagram.elements) {
    assert.ok(DIAGRAM_TYPES.includes(el.type), `Unsupported diagram element type: ${el.type}`);
  }
  const sanitized = sanitizeDiagram(diagram);
  assert.ok(sanitized, "sanitizeDiagram must accept every generated diagram");
  assert.equal(sanitized.elements.length, diagram.elements.length, "sanitizeDiagram must not drop any generated element");
}

test("projectile generator computes exact H_max, range R, peak dot, angle arc, and passes math assertions", () => {
  const v0 = 25;
  const angleDeg = 37;
  const g = 9.81;
  const out = renderDiagram("projectile", { v0, angleDeg, g });

  assert.equal(out.assertionsPassed, true);
  assertConformsToRenderSchema(out.diagram);

  const theta = (angleDeg * Math.PI) / 180;
  const expectedH = ((v0 * Math.sin(theta)) ** 2) / (2 * g);
  const expectedR = (v0 * v0 * Math.sin(2 * theta)) / g;

  assert.ok(Math.abs(out.meta.Hmax - expectedH) < 1e-9);
  assert.ok(Math.abs(out.meta.range - expectedR) < 1e-9);
  assert.ok(out.diagram.elements.some((e) => e.type === "curve"));
  assert.ok(out.diagram.elements.some((e) => e.type === "angle"));
  assert.ok(out.diagram.elements.some((e) => e.type === "label" && e.text.includes("H_max")));
  assert.ok(out.diagram.elements.some((e) => e.type === "label" && e.text.includes("R =")));

  assert.throws(() => renderDiagram("projectile", { v0: -5, angleDeg: 45 }), DiagramError);
  assert.throws(() => renderDiagram("projectile", { v0: 20, angleDeg: 95 }), DiagramError);
});

test("inclined_plane generator guarantees exact N perpendicular to plane (|N·t| < 1e-6), vertical mg, and up-slope f", () => {
  const out = renderDiagram("inclined_plane", { angleDeg: 32, massKg: 10, mu: 0.25, showComponents: true });
  assert.equal(out.assertionsPassed, true);
  assertConformsToRenderSchema(out.diagram);
  assert.ok(out.meta.orthogonalityError < 1e-6);

  // Independently verify orthogonality directly on the emitted diagram geometry
  const wedge = out.diagram.elements.find((e) => e.type === "polygon" && e.fill === "yellow");
  assert.ok(wedge && wedge.points.length === 3);
  const [A, , C] = wedge.points;
  const tx = C[0] - A[0];
  const ty = C[1] - A[1];
  const tLen = Math.hypot(tx, ty);
  const tHat = [tx / tLen, ty / tLen];

  const normalArrow = out.diagram.elements.find((e) => e.type === "arrow" && e.color === "blue");
  const gravityArrow = out.diagram.elements.find((e) => e.type === "arrow" && e.color === "red");
  const frictionArrow = out.diagram.elements.find((e) => e.type === "arrow" && e.color === "green");
  assert.ok(normalArrow && gravityArrow && frictionArrow);

  const nVec = [normalArrow.x2 - normalArrow.x1, normalArrow.y2 - normalArrow.y1];
  const fVec = [frictionArrow.x2 - frictionArrow.x1, frictionArrow.y2 - frictionArrow.y1];
  const gVec = [gravityArrow.x2 - gravityArrow.x1, gravityArrow.y2 - gravityArrow.y1];

  // Normal orthogonal to plane tangent
  assert.ok(Math.abs(nVec[0] * tHat[0] + nVec[1] * tHat[1]) < 1e-6);
  // Gravity strictly vertical downward (screen +y)
  assert.ok(Math.abs(gVec[0]) < 1e-9 && gVec[1] > 0);
  // Friction strictly parallel to plane tangent and pointing up-slope
  assert.ok(Math.abs(fVec[0] * tHat[1] - fVec[1] * tHat[0]) < 1e-6);
  assert.ok(fVec[0] * tHat[0] + fVec[1] * tHat[1] > 0);
});

test("function_graph validates formula via mathexpr.js, computes exact tangent line, shaded integral, and marked points", () => {
  const out = renderDiagram("function_graph", {
    fn: "x^2",
    xRange: [-3, 3],
    yRange: [-1, 9],
    tangentAt: 1,
    shadedArea: { from: 0, to: 2, color: "yellow" },
    markedPoints: [{ x: 2, label: "P(2,4)" }],
    title: "Parabola & Tangent"
  });

  assert.equal(out.assertionsPassed, true);
  assertConformsToRenderSchema(out.diagram);

  const graphEl = out.diagram.elements.find((e) => e.type === "graph");
  assert.ok(graphEl);
  assert.equal(graphEl.functions.length, 2, "primary curve + tangent line");
  assert.equal(graphEl.areas.length, 1);
  assert.equal(graphEl.points.length, 2, "tangent contact point + marked point");

  // Tangent to y = x^2 at x = 1 is y = 2x - 1
  const tangentCompiled = compileFormula(out.meta.tangent.formula);
  assert.ok(tangentCompiled);
  assert.ok(Math.abs(out.meta.tangent.slope - 2) < 1e-4);
  assert.ok(Math.abs(tangentCompiled(1) - 1) < 1e-4);
  assert.ok(Math.abs(tangentCompiled(2) - 3) < 1e-4);

  // Shaded integral of x^2 from 0 to 2 equals 8/3
  assert.ok(Math.abs(out.meta.shadedArea.approx - 8 / 3) < 1e-4);

  // Reject unsafe/invalid formulas cleanly
  assert.throws(() => renderDiagram("function_graph", { fn: "process.exit(1)", xRange: [-2, 2] }), DiagramError);
  assert.throws(() => renderDiagram("function_graph", { fn: "x^2", xRange: [5, 1] }), DiagramError);
});

test("vector_sum computes exact tip-to-tail resultant magnitude and angle", () => {
  const out = renderDiagram("vector_sum", {
    vectors: [
      { name: "A", dx: 3, dy: 0, color: "blue" },
      { name: "B", dx: 0, dy: 4, color: "green" }
    ]
  });
  assert.equal(out.assertionsPassed, true);
  assertConformsToRenderSchema(out.diagram);
  assert.equal(out.meta.resultant.dx, 3);
  assert.equal(out.meta.resultant.dy, 4);
  assert.ok(Math.abs(out.meta.resultant.magnitude - 5) < 1e-9);
  assert.ok(Math.abs(out.meta.resultant.angleDeg - (Math.atan2(4, 3) * 180) / Math.PI) < 1e-6);

  // Equilibrium zero-sum case
  const zero = renderDiagram("vector_sum", {
    vectors: [{ name: "u", dx: 2, dy: -1 }, { name: "v", dx: -2, dy: 1 }]
  });
  assert.equal(zero.assertionsPassed, true);
  assert.ok(zero.meta.resultant.magnitude < 1e-9);
});

test("free_body computes exact net force and detects static equilibrium", () => {
  const eq = renderDiagram("free_body", {
    forces: [
      { name: "N", angleDeg: 90, magnitude: 50, color: "blue" },
      { name: "mg", angleDeg: -90, magnitude: 50, color: "red" },
      { name: "T", angleDeg: 0, magnitude: 20, color: "green" },
      { name: "f", angleDeg: 180, magnitude: 20, color: "orange" }
    ]
  });
  assert.equal(eq.assertionsPassed, true);
  assertConformsToRenderSchema(eq.diagram);
  assert.equal(eq.meta.netForce.equilibrium, true);
  assert.ok(eq.meta.netForce.magnitude < 1e-6);

  const accel = renderDiagram("free_body", {
    forces: [
      { name: "F1", angleDeg: 0, magnitude: 30 },
      { name: "F2", angleDeg: 90, magnitude: 40 }
    ]
  });
  assert.equal(accel.meta.netForce.equilibrium, false);
  assert.ok(Math.abs(accel.meta.netForce.magnitude - 50) < 1e-6);
});

test("POST /api/diagrams/render and tutor.js diagramSpec integration", async () => {
  // Tutor validation compiles valid diagramSpec deterministically while still blocking raw freehand diagrams
  const withSpec = validateTutorReply({
    student_ink_reading: "",
    hint_level: 1,
    turn_stage: "hint_1",
    reply: {
      text: "Check how normal force N is perpendicular to the ramp. What component of mg balances N?",
      diagram: { width: 200, height: 100, elements: [{ type: "line", x1: 0, y1: 0, x2: 50, y2: 50 }] },
      diagramSpec: { template: "inclined_plane", params: { angleDeg: 30, massKg: 4, mu: 0.2 } },
      sources: []
    }
  }, { _enableFreehandDiagram: false, _variant: "v2" });

  assert.equal(withSpec.ok, true);
  assert.equal(withSpec.value.diagram_template, "inclined_plane");
  assert.ok(withSpec.value.reply.diagram);
  assertConformsToRenderSchema(withSpec.value.reply.diagram);

  // Invalid diagramSpec is dropped safely without failing the tutor turn
  const badSpec = validateTutorReply({
    student_ink_reading: "",
    hint_level: 1,
    turn_stage: "hint_1",
    reply: {
      text: "Try drawing the forces acting on the block. Which ones act along the ramp?",
      diagram: null,
      diagramSpec: { template: "inclined_plane", params: { angleDeg: 999 } },
      sources: []
    }
  }, { _enableFreehandDiagram: false, _variant: "v2" });
  assert.equal(badSpec.ok, true);
  assert.equal(badSpec.value.reply.diagram, null);

  // HTTP endpoints
  const t = await startApp({
    fetchImpl: mockFetch(() => chatResponse({
      student_ink_reading: "",
      hint_level: 0,
      turn_stage: "concept",
      reply: {
        text: "Here is the parabola with its tangent at x = 1.",
        diagram: null,
        diagramSpec: { template: "function_graph", params: { fn: "x^2", xRange: [-2, 2], tangentAt: 1 } },
        sources: []
      }
    }))
  });
  try {
    const tmplRes = await (await fetch(`${t.base}/api/diagrams/templates`)).json();
    assert.deepEqual(tmplRes.templates, [...DIAGRAM_TEMPLATES]);

    const okRes = await fetch(`${t.base}/api/diagrams/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ template: "projectile", params: { v0: 20, angleDeg: 45 } })
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.assertionsPassed, true);
    assertConformsToRenderSchema(body.diagram);
    assert.equal(body.meta.template, "projectile");

    const badRes = await fetch(`${t.base}/api/diagrams/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ template: "unknown_shape", params: {} })
    });
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).assertionsPassed, false);

    // End-to-end POST /api/tutor returning deterministically compiled diagram
    const tutorRes = await (await fetch(`${t.base}/api/tutor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Explain the tangent to y = x^2 at x = 1" })
    })).json();
    assert.ok(tutorRes.result.reply.diagram);
    assert.equal(tutorRes.meta.diagramTemplate, "function_graph");
  } finally {
    t.close();
  }
});
