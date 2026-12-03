// Explain mode: separated knowledge, state merge, leak check, wrong drawings, wrap-up, finish, API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SYSTEM_PROMPT } from "../tutor.js";
import { mergeState, templateQuestion } from "../lib/explain.js";
import { listMastery } from "../lib/mastery.js";
import { startApp, mockFetch, chatResponse } from "./helpers.js";
import { createCourse } from "../lib/courses.js";

const config = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [], tutor: {}
};

test("the default tutor system prompt disables freehand DIAGRAM_SPEC and enforces Socratic hinting", () => {
  assert.doesNotMatch(SYSTEM_PROMPT, /Making a good diagram/);
  assert.match(SYSTEM_PROMPT, /Always set "diagram" to null/);
  assert.match(SYSTEM_PROMPT, /Socratic Hint Ladder/);
});

test("mergeState keeps ids, continues numbering and resolves beliefs when their target is addressed", () => {
  const state = {
    materialChunkIds: [], covered: ["a"], turns: 1, understanding: 0.2, beliefs: [{ id: "b1", targetId: "e1", belief: "x", resolved: false }, { id: "b2", targetId: "g1", belief: "y", resolved: false }],
    gaps: [{ id: "g1", concept: "gap one", importance: 3, addressed: false }], errors: [{ id: "e1", studentClaim: "wrong", correction: "right", addressed: false }]
  };
  const next = mergeState(state, {
    covered: ["a", "b"], understanding: 0.5,
    gaps: [{ id: "g1", concept: "gap one", importance: 3, addressed: false }, { id: "", concept: "new gap", importance: 2, addressed: false }],
    errors: [{ id: "e1", studentClaim: "wrong", correction: "right", addressed: true }, { id: "e5", studentClaim: "other", correction: "c", addressed: false }],
    next_probe: { targetId: "g1", strategy: "question", misconception: "", questionFocus: "", correctAnswer: "" }
  });
  assert.deepEqual(next.gaps.map((g) => g.id), ["g1", "g2"]);
  assert.deepEqual(next.errors.map((e) => [e.id, e.addressed]), [["e1", true], ["e5", false]]);
  assert.deepEqual(next.covered, ["a", "b"]);
  assert.equal(next.turns, 2);
  assert.deepEqual(next.beliefs.map((b) => b.resolved), [true, false]);
  assert.equal(state.errors[0].addressed, false);   // the input state is not mutated
});

// ---------- scripted model ----------

const analysis = (probe = {}) => ({
  covered: [], gaps: [{ id: "g1", concept: "core idea", importance: 3, addressed: false }],
  errors: [{ id: "e1", studentClaim: "claim", correction: "SECRET-CORRECTION-ABC", addressed: false }], understanding: 0.2,
  next_probe: { targetId: "e1", strategy: "question", misconception: "I think it works like X", questionFocus: "why does X happen", correctAnswer: "the right fact", ...probe }
});

function model(b = {}) {
  const log = { analyze: [], classmate: [], leak: [], summary: [] };
  const fn = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    const sys = body.messages[0].content;
    const u = typeof body.messages[1].content === "string" ? body.messages[1].content : body.messages[1].content.map((p) => p.text || "").join("\n");
    if (sys.includes("expert examiner")) {
      log.analyze.push(init.body);
      return chatResponse(b.analysis ? b.analysis(log.analyze.length) : analysis());
    }
    if (sys.includes("fellow student")) {
      log.classmate.push({ raw: init.body, user: u });
      return chatResponse(b.classmate ? b.classmate(log.classmate.length) : { reply: { text: "Wait, why does that happen?", diagram: null } });
    }
    if (sys.includes("check whether a message gives away")) {
      log.leak.push(u);
      return chatResponse(b.leak ? b.leak(log.leak.length) : { leaks: false, what: "" });
    }
    if (sys.includes("explained a topic to a classmate")) {
      log.summary.push(u);
      return chatResponse({ score: 0.75, text: "Good job. What you explained well: ...", topicsToReview: ["X"] });
    }
    return new Response("{}", { status: 500 });
  });
  fn.log = log;
  return fn;
}

async function setup(b, configOverride = {}) {
  const fetchImpl = model(b);
  const t = await startApp({ config: { ...config, ...configOverride }, fetchImpl });
  const { course, page, notebook } = createCourse(t.storage.db, { title: "Maths" });
  t.storage.db.prepare("INSERT INTO chunks (id, course_id, level, title, text, content_hash, updated_at) VALUES ('c1', ?, 'slide', 'Bayes', 'SECRET-MATERIAL-XYZ conditional probability and Bayes theorem', 'h', 1)").run(course.id);
  const post = (path, body) => fetch(`${t.base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const begin = async (topicText = "Bayes theorem", topicId = null) => (await (await post("/api/explain/sessions", { pageId: page.id, topicText, topicId })).json()).session;
  return { t, course, page, notebook, post, begin, fetchImpl };
}

test("a turn needs an active session; starting a new session finishes the previous one", async () => {
  const { t, page, post, begin } = await setup();
  try {
    const none = await post("/api/explain", { pageId: page.id, text: "hello" });
    assert.equal(none.status, 400);
    assert.match((await none.json()).error, /Pick a topic to explain first/);
    assert.equal((await post("/api/explain/sessions", { pageId: page.id, topicText: "  " })).status, 400);
    assert.equal((await post("/api/explain/sessions", { pageId: "p_nope", topicText: "x" })).status, 404);

    const first = await begin("Topic one");
    const second = await begin("Topic two");
    const rows = t.storage.db.prepare("SELECT id, status FROM explain_sessions ORDER BY created_at, rowid").all();
    assert.deepEqual(rows.map((r) => r.status), ["finished", "active"]);
    const active = await (await fetch(`${t.base}/api/explain/sessions?pageId=${page.id}`)).json();
    assert.equal(active.session.id, second.id);
    assert.notEqual(first.id, second.id);
  } finally {
    t.close();
  }
});

test("the classmate never sees the course material or the corrections; the analysis does", async () => {
  const { t, page, post, begin, fetchImpl } = await setup();
  try {
    await begin("Bayes theorem");
    const res = await post("/api/explain", { pageId: page.id, text: "Bayes says P(A|B) is P(B|A)." });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.result.reply.text, "Wait, why does that happen?");
    assert.deepEqual(data.result.reply.sources, []);
    assert.match(fetchImpl.log.analyze[0], /SECRET-MATERIAL-XYZ/);
    for (const c of fetchImpl.log.classmate) {
      assert.doesNotMatch(c.raw, /SECRET-MATERIAL-XYZ|SECRET-CORRECTION-ABC|the right fact/);
      assert.match(c.user, /you are confused about: why does X happen/);
    }
    // the hidden facts do go to the leak check
    assert.match(fetchImpl.log.leak[0], /SECRET-CORRECTION-ABC/);
    const turns = t.storage.db.prepare("SELECT mode, session_id, student FROM turns").all();
    assert.equal(turns.length, 1);
    assert.equal(turns[0].mode, "explain");
    assert.ok(turns[0].session_id);
  } finally {
    t.close();
  }
});

test("a leak makes the classmate answer again with the leaked fact to avoid; a second leak falls back to a templated question", async () => {
  const one = await setup({ leak: (n) => ({ leaks: n === 1, what: "the posterior formula" }), classmate: (n) => ({ reply: { text: n === 1 ? "It is P(B|A)P(A)/P(B), right?" : "Hm, how do you get there?", diagram: null } }) });
  try {
    await one.begin();
    const data = await (await one.post("/api/explain", { pageId: one.page.id, text: "my explanation" })).json();
    assert.equal(data.result.reply.text, "Hm, how do you get there?");
    assert.equal(one.fetchImpl.log.classmate.length, 2);
    assert.match(one.fetchImpl.log.classmate[1].user, /Do NOT say or hint at: the posterior formula/);
  } finally {
    one.t.close();
  }

  const both = await setup({ leak: () => ({ leaks: true, what: "the answer" }) });
  try {
    await both.begin("Théorème de Bayes");
    const data = await (await both.post("/api/explain", { pageId: both.page.id, text: "Le théorème de Bayes sert à inverser des probabilités." })).json();
    assert.equal(data.result.reply.text, templateQuestion({ questionFocus: "why does X happen" }, "fr"));
    assert.match(data.result.reply.text, /^Attends, je ne suis pas sûr de comprendre : why does X happen \?$/);
    assert.equal(templateQuestion({ questionFocus: "why" }, "en"), "Wait, I'm not sure I get it: why?");
  } finally {
    both.t.close();
  }
});

test("a wrong drawing is sanitized when enableFreehandDiagram=true, and blocked when false", async () => {
  const drawing = { width: 200, height: 100, elements: [{ type: "line", x1: 0, y1: 0, x2: 50, y2: 50 }, { type: "rocket", x: 1 }, { type: "label", x: 5, y: 5, text: "wrong idea" }] };
  const on = await setup({
    analysis: () => analysis({ strategy: "wrong_drawing", misconception: "the arrow points the other way" }),
    classmate: () => ({ reply: { text: "Is it like this? [[diagram]]", diagram: drawing } })
  }, { enableFreehandDiagram: true });
  try {
    const s = await on.begin("Vectors");
    const data = await (await on.post("/api/explain", { pageId: on.page.id, text: "A vector has a direction." })).json();
    assert.deepEqual(data.result.reply.diagram.elements.map((e) => e.type), ["line", "label"]);
    const state = JSON.parse(on.t.storage.db.prepare("SELECT state FROM explain_sessions WHERE id = ?").get(s.id).state);
    assert.deepEqual(state.beliefs.map((b) => [b.targetId, b.belief, b.resolved]), [["e1", "the arrow points the other way", false]]);
  } finally {
    on.t.close();
  }

  // With the default kill-switch off (enableFreehandDiagram=false), wrong_drawing coerces to question and diagram is stripped.
  const off = await setup({
    analysis: () => analysis({ strategy: "wrong_drawing", misconception: "the arrow points the other way" }),
    classmate: () => ({ reply: { text: "Is it like this?\n[[diagram]]", diagram: drawing } })
  }, { enableFreehandDiagram: false });
  try {
    await off.begin("Vectors");
    const data = await (await off.post("/api/explain", { pageId: off.page.id, text: "A vector has a direction." })).json();
    assert.equal(data.result.reply.diagram, null);
    assert.doesNotMatch(data.result.reply.text, /\[\[diagram\]\]/i);
    assert.doesNotMatch(off.fetchImpl.log.classmate[0].raw, /Making a good diagram/);
  } finally {
    off.t.close();
  }
});

test("wrap_up asks the classmate to wrap up; finish writes the summary, updates mastery and closes the session", async () => {
  const { t, course, page, post, begin, fetchImpl } = await setup({
    analysis: () => ({ covered: ["everything"], gaps: [], errors: [], understanding: 0.9, next_probe: { targetId: null, strategy: "wrap_up", misconception: "", questionFocus: "", correctAnswer: "" } }),
    classmate: () => ({ reply: { text: "I think I get it now! Press Finish.", diagram: null } })
  });
  try {
    const s = await begin("Bayes theorem", "t1");
    assert.equal((await post(`/api/explain/${s.id}/finish`)).status, 400);   // nothing explained yet
    await post("/api/explain", { pageId: page.id, text: "A complete explanation." });
    assert.match(fetchImpl.log.classmate[0].user, /strategy=wrap_up/);
    assert.equal(fetchImpl.log.leak.length, 0);   // nothing hidden to leak

    const done = await post(`/api/explain/${s.id}/finish`);
    assert.equal(done.status, 200);
    const out = await done.json();
    assert.match(out.result.reply.text, /Good job/);
    const row = t.storage.db.prepare("SELECT status, summary FROM explain_sessions WHERE id = ?").get(s.id);
    assert.equal(row.status, "finished");
    assert.match(row.summary, /Good job/);
    assert.deepEqual(listMastery(t.storage.db, course.id).map((m) => [m.topicId, m.score]), [["t1", 0.75]]);
    assert.equal(t.storage.db.prepare("SELECT COUNT(*) AS c FROM turns WHERE session_id = ?").get(s.id).c, 2);
    // a finished session cannot take more turns
    assert.equal((await post("/api/explain", { pageId: page.id, text: "more" })).status, 400);
    // finishing again returns the same summary without another model call
    const calls = fetchImpl.log.summary.length;
    await post(`/api/explain/${s.id}/finish`);
    assert.equal(fetchImpl.log.summary.length, calls);
  } finally {
    t.close();
  }
});
