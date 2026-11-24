// Check my work: transcription, numeric checks, model explanation, stored result, input errors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCourse } from "../lib/courses.js";
import { startApp, mockFetch, chatResponse, TINY_PNG } from "./helpers.js";

const config = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: []
};
const png = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
const line = (i) => ({ id: i, box: { x: 10, y: 10 + i * 40, w: 200, h: 30 }, image: png });

function scripted({ modelStatus = "ok" } = {}) {
  const calls = [];
  const fn = mockFetch((url, init) => {
    const sys = JSON.parse(init.body).messages[0].content;
    if (sys.includes("Each image is one line")) {
      calls.push("read");
      return chatResponse({ lines: [
        { text: "f(x) = sin(x^2)", formula: "f(x) = sin(x^2)", relation: "identity", confidence: 0.95 },
        { text: "f'(x) = cos(x^2)", formula: "f'(x) = cos(x^2)", relation: "identity", confidence: 0.9 },
        { text: "so it is smooth", formula: null, relation: "none", confidence: 0.9 }
      ] });
    }
    if (sys.includes("You check a student's worked solution")) {
      calls.push("check");
      return chatResponse({ steps: [
        { index: 0, status: "ok", explanation: "" },
        { index: 1, status: modelStatus, explanation: "The inner derivative 2x is missing." },
        { index: 2, status: "ok", explanation: "" }
      ], comment: "Good start." });
    }
    return new Response("{}", { status: 500 });
  });
  fn.calls = calls;
  return fn;
}

const post = (t, body) => fetch(`${t.base}/api/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("review: numeric error found in code, model explains, result is stored", async () => {
  const fetchImpl = scripted();
  const t = await startApp({ config, fetchImpl });
  try {
    const { course, page } = createCourse(t.storage.db, { title: "Analysis" });
    const res = await post(t, { pageId: page.id, lines: [line(0), line(1), line(2)], text: "check this" });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.deepEqual(fetchImpl.calls, ["read", "check"]);
    assert.equal(out.steps.length, 3);
    // the derivative is missing 2x: the code flags it, whatever the model says
    assert.equal(out.steps[1].status, "error");
    assert.equal(out.steps[1].method, "numeric");
    assert.match(out.steps[1].explanation, /inner derivative/);
    assert.equal(out.steps[2].method, "model");
    assert.equal(out.comment, "Good start.");
    const row = t.storage.db.prepare("SELECT * FROM reviews WHERE id = ?").get(out.reviewId);
    assert.equal(row.course_id, course.id);
    assert.ok(!row.input.includes("data:image"));   // images are not stored
  } finally {
    t.close();
  }
});

test("review: a code error stays an error even when the model says ok", async () => {
  const t = await startApp({ config, fetchImpl: scripted({ modelStatus: "ok" }) });
  try {
    const { page } = createCourse(t.storage.db, { title: "A" });
    const out = await (await post(t, { pageId: page.id, lines: [line(0), line(1), line(2)] })).json();
    assert.equal(out.steps[1].status, "error");
    assert.ok(out.steps[1].explanation.length > 0);
  } finally {
    t.close();
  }
});

test("review: empty or too many lines are rejected before any model call", async () => {
  const fetchImpl = scripted();
  const t = await startApp({ config, fetchImpl });
  try {
    const empty = await post(t, { lines: [] });
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /Write or circle your solution first/);
    const many = await post(t, { lines: Array.from({ length: 41 }, (_, i) => line(i)) });
    assert.equal(many.status, 400);
    assert.equal((await post(t, { lines: [{ id: 1, box: {}, image: "x" }] })).status, 400);
    assert.equal(fetchImpl.calls.length, 0);
  } finally {
    t.close();
  }
});
