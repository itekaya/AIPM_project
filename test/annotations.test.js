// Tests for live tutor & mock exam visual annotations, boardInkImage/canvasNotes input,
// DB additive column migration, layout_meta persistence, multimodal exam grading, and exam grading language.
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  sanitizeAnnotations,
  validateTutorReply,
  checkTurnInput,
  buildUserContent,
  buildMessages,
  runTurn,
  SYSTEM_PROMPT,
  SYSTEM_PROMPT_V1
} from "../tutor.js";
import { openDb, migrate } from "../lib/db.js";
import { MIGRATIONS } from "../lib/migrations.js";
import { createCourse } from "../lib/courses.js";
import * as repo from "../lib/exams/repo.js";
import { listAnswers, getAttempt } from "../lib/exams/attempts.js";
import gradePrompt from "../prompts/exam_grade.js";
import { startApp, mockFetch, chatResponse, TINY_PNG } from "./helpers.js";

const PNG_URL = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
const JPG_URL = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";

const examConfig = {
  providers: {
    groq: {
      label: "Groq",
      endpoint: "https://example.invalid/chat",
      model: "m",
      defaultRateLimitCooldownSeconds: 60,
      extraHeaders: {}
    }
  },
  rateLimitErrorPatterns: [],
  exams: { solves: 3, maxRegenerations: 2, duplicateJaccard: 0.6, duplicateCosine: 0.92 },
  tutor: {}
};

// ---------- 1. sanitizeAnnotations ----------

test("sanitizeAnnotations validates ink box_2d, scales 0..1 floats, clamps out-of-range, and drops invalid boxes", () => {
  assert.deepEqual(sanitizeAnnotations(null), []);
  assert.deepEqual(sanitizeAnnotations("nope"), []);

  const out = sanitizeAnnotations([
    // Valid 0..1000 coordinates with decimal rounding + alias kind "mark" -> default highlight yellow
    { kind: "mark", target: "ink", box_2d: [100.4, 200.6, 300.2, 500.8], label: "  Key term  " },
    // 0..1 normalized floats auto-scaled x1000
    { kind: "circle", target: "ink", box_2d: [0.12, 0.25, 0.34, 0.68], label: "Check sign" },
    // Out-of-range values clamped to 0..1000
    { kind: "underline", target: "ink", box_2d: [-50, -10, 1200, 1050], color: "blue", label: "x".repeat(120) },
    // Invalid boxes (all dropped cleanly)
    { kind: "highlight", target: "ink", box_2d: [400, 100, 200, 500] }, // ymax <= ymin
    { kind: "highlight", target: "ink", box_2d: [100, 500, 200, 500] }, // xmax <= xmin
    { kind: "highlight", target: "ink", box_2d: [1000, 100, 1100, 200] }, // collapses to height 0 after clamp
    { kind: "highlight", target: "ink", box_2d: [100, 200, 300] }, // wrong length
    { kind: "highlight", target: "ink", box_2d: [100, "bad", 300, 400] }, // NaN
    { kind: "laser", target: "ink", box_2d: [100, 100, 200, 200] } // unknown kind
  ]);

  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { kind: "highlight", target: "ink", box_2d: [100, 201, 300, 501], color: "yellow", label: "Key term" });
  assert.deepEqual(out[1], { kind: "circle", target: "ink", box_2d: [120, 250, 340, 680], color: "red", label: "Check sign" });
  assert.deepEqual(out[2], { kind: "underline", target: "ink", box_2d: [0, 0, 1000, 1000], color: "blue", label: "x".repeat(80) });
  assert.equal("imageIndex" in out[0], false, "imageIndex must be omitted when allowImageIndex=false");
});

test("sanitizeAnnotations enforces noteId allowlist, exam-only targets, imageIndex, and max 6 cap", () => {
  const allowedNoteIds = new Set(["n_1", "n_2"]);

  // Live tutor defaults: allowTypedTarget=false, allowImageIndex=false
  const live = sanitizeAnnotations([
    { kind: "highlight", target: "note", noteId: "n_1", phrase: "artificial intelligence", color: "yellow", label: "Focus here" },
    { kind: "circle", target: "note", noteId: "n_hallucinated", phrase: "nope" },
    { kind: "highlight", target: "note", noteId: "", phrase: "empty id" },
    { kind: "tick", target: "typed", phrase: "x = 5", label: "Blocked in live tutor" },
    { kind: "callout", target: "zone", label: "Blocked in live tutor" }
  ], { allowedNoteIds });

  assert.deepEqual(live, [
    { kind: "highlight", target: "note", noteId: "n_1", phrase: "artificial intelligence", color: "yellow", label: "Focus here" }
  ]);

  // Exam grading options: allowImageIndex=true, allowTypedTarget=true
  const exam = sanitizeAnnotations([
    { kind: "tick", target: "ink", box_2d: [10, 20, 80, 160], imageIndex: 1, label: "Correct setup (+2 pts)" },
    { kind: "box", target: "ink", box_2d: [200, 50, 280, 400], imageIndex: -3 },
    { kind: "underline", target: "typed", phrase: "a".repeat(200), label: "Sign slip" },
    { kind: "callout", target: "zone", label: "Solid reasoning overall" },
    { kind: "highlight", target: "note", noteId: "n_2", phrase: "chain rule", color: "green" },
    { kind: "tick", target: "ink", box_2d: [1, 1, 20, 20], label: "mark 6" },
    { kind: "tick", target: "ink", box_2d: [30, 30, 60, 60], label: "mark 7 (dropped by cap)" }
  ], { allowedNoteIds, allowImageIndex: true, allowTypedTarget: true });

  assert.equal(exam.length, 6, "capped strictly at 6 annotations");
  assert.deepEqual(exam[0], { kind: "tick", target: "ink", box_2d: [10, 20, 80, 160], imageIndex: 1, color: "green", label: "Correct setup (+2 pts)" });
  assert.deepEqual(exam[1], { kind: "highlight", target: "ink", box_2d: [200, 50, 280, 400], imageIndex: 0, color: "yellow", label: "" });
  assert.equal(exam[2].target, "typed");
  assert.equal(exam[2].phrase.length, 160);
  assert.equal(exam[2].color, "red");
  assert.deepEqual(exam[3], { kind: "callout", target: "zone", color: "blue", label: "Solid reasoning overall" });
  assert.deepEqual(exam[4], { kind: "highlight", target: "note", noteId: "n_2", phrase: "chain rule", color: "green", label: "" });
  assert.equal(exam[5].label, "mark 6");
});

// ---------- 2. validateTutorReply & prompts/tutor.js ----------

test("validateTutorReply omits annotations key when empty, sanitizes valid ones, and preserves v1/guardrail invariants", () => {
  // Legacy shape preserved when no annotations or only malformed annotations
  const noAnn = validateTutorReply({
    student_ink_reading: "",
    hint_level: 1,
    turn_stage: "hint_1",
    reply: { text: "What step comes first?", diagram: null, sources: [] }
  });
  assert.equal(noAnn.ok, true);
  assert.deepEqual(Object.keys(noAnn.value.reply).sort(), ["diagram", "sources", "text"]);

  const badAnnOnly = validateTutorReply({
    student_ink_reading: "",
    hint_level: 1,
    turn_stage: "hint_1",
    reply: {
      text: "Check that term.",
      diagram: null,
      sources: [],
      annotations: [{ kind: "invalid", target: "ink", box_2d: [0, 0, 10, 10] }, { kind: "highlight", target: "ink", box_2d: [500, 500, 100, 100] }]
    }
  });
  assert.equal(badAnnOnly.ok, true, "malformed annotations must never fail validateTutorReply");
  assert.equal("annotations" in badAnnOnly.value.reply, false);

  // Valid ink + allowed note annotations pass through; disallowed noteId dropped
  const withAnn = validateTutorReply({
    student_ink_reading: "artificial",
    hint_level: 0,
    turn_stage: "concept",
    reply: {
      text: "I highlighted that word for you.",
      diagram: null,
      sources: [],
      annotations: [
        { kind: "highlight", target: "ink", box_2d: [120, 80, 210, 410], color: "yellow", label: "Artificial" },
        { kind: "underline", target: "note", noteId: "n_ok", phrase: "gradient descent", color: "blue", label: "Key concept" },
        { kind: "circle", target: "note", noteId: "n_wrong", phrase: "bad" }
      ]
    }
  }, {
    _variant: "v2",
    canvasNotes: [{ id: "n_ok", text: "We use gradient descent to minimize loss." }]
  });
  assert.equal(withAnn.ok, true);
  assert.equal(withAnn.value.reply.annotations.length, 2);
  assert.equal(withAnn.value.reply.annotations[0].target, "ink");
  assert.equal(withAnn.value.reply.annotations[1].noteId, "n_ok");

  // Worked-solution dump guardrail strips annotations so labels cannot leak answers
  const dumpBlocked = validateTutorReply({
    student_ink_reading: "",
    hint_level: 1,
    turn_stage: "hint_1",
    reply: {
      text: "Step 1: 3x + 5 = 20\nStep 2: 3x = 15\nStep 3: x = 5\nTherefore the final answer is x = 5.",
      diagram: null,
      sources: [],
      annotations: [{ kind: "callout", target: "ink", box_2d: [10, 10, 90, 90], label: "x = 5" }]
    }
  }, { text: "Solve 3x + 5 = 20", _variant: "v2" });
  assert.equal(dumpBlocked.ok, true);
  assert.equal(dumpBlocked.value.guardrail_triggered, "worked_dump_blocked");
  assert.equal("annotations" in dumpBlocked.value.reply, false);

  // Prompt checks: v2 has Canvas Visual Marks, v1 untouched
  assert.match(SYSTEM_PROMPT, /reply\.annotations/);
  assert.match(SYSTEM_PROMPT, /box_2d/);
  assert.doesNotMatch(SYSTEM_PROMPT_V1, /reply\.annotations/);
});

// ---------- 3. checkTurnInput, buildUserContent & runTurn ----------

test("checkTurnInput & buildUserContent support boardInkImage and canvasNotes without breaking empty-turn rules", () => {
  // Valid inputs
  assert.equal(checkTurnInput({ text: "Highlight artificial", boardInkImage: PNG_URL }), null);
  assert.equal(checkTurnInput({
    text: "Check my note",
    canvasNotes: [{ id: "n_1", text: "F = ma", x: 10, y: 20, w: 200, h: 100 }]
  }), null);

  // Empty turn STILL rejected when only boardInkImage / canvasNotes are passed
  assert.match(checkTurnInput({ boardInkImage: PNG_URL }), /Type a message/);
  assert.match(checkTurnInput({ canvasNotes: [{ id: "n_1", text: "note" }] }), /Type a message/);

  // Invalid boardInkImage / canvasNotes rejected cleanly
  assert.match(checkTurnInput({ text: "hi", boardInkImage: "https://example.com/x.png" }), /boardInkImage/);
  assert.match(checkTurnInput({ text: "hi", canvasNotes: "not-array" }), /canvasNotes/);
  assert.match(checkTurnInput({ text: "hi", canvasNotes: Array.from({ length: 21 }, (_, i) => ({ id: `n_${i}`, text: "x" })) }), /canvasNotes/);
  assert.match(checkTurnInput({ text: "hi", canvasNotes: [{ id: "", text: "x" }] }), /canvasNotes/);

  // buildUserContent with boardInkImage + canvasNotes (no inkImage)
  const followUp = buildUserContent({
    text: "Can you highlight the word artificial?",
    boardInkImage: PNG_URL,
    canvasNotes: [{ id: "n_42", text: "A".repeat(950) }]
  });
  assert.equal(followUp.length, 2);
  assert.equal(followUp[1].type, "image_url");
  assert.equal(followUp[1].image_url.url, PNG_URL);
  assert.match(followUp[0].text, /existing handwriting currently on the whiteboard/);
  assert.match(followUp[0].text, /box_2d/);
  assert.match(followUp[0].text, /\[noteId="n_42"\]/);
  // Note text truncated to 800 chars
  assert.ok(!followUp[0].text.includes("A".repeat(805)));
  assert.ok(followUp[0].text.includes("A".repeat(800)));

  // When both inkImage and boardInkImage are passed, only inkImage is attached
  const newInk = buildUserContent({
    text: "Check this",
    inkImage: JPG_URL,
    boardInkImage: PNG_URL
  });
  assert.deepEqual(newInk.filter((p) => p.type === "image_url").map((p) => p.image_url.url), [JPG_URL]);
  assert.match(newInk[0].text, /Image 1 is the student's new handwriting/);
  assert.doesNotMatch(newInk[0].text, /existing handwriting/);

  // buildMessages preserves French Language Lock alongside annotations prompt
  const frMsgs = buildMessages({ text: "Peux-tu surligner l'erreur dans mon équation ?", boardInkImage: PNG_URL });
  assert.match(frMsgs[0].content, /VERROUILLAGE LINGUISTIQUE OBLIGATOIRE/);
  assert.match(frMsgs[0].content, /reply\.annotations/);
});

test("runTurn with boardInkImage and canvasNotes returns sanitized annotations and does not duplicate handwriting history", async () => {
  const seenBodies = [];
  const t = await startApp({
    fetchImpl: mockFetch((url, init) => {
      seenBodies.push(JSON.parse(init.body));
      return chatResponse({
        student_ink_reading: "artificial intelligence",
        hint_level: 0,
        turn_stage: "concept",
        reply: {
          text: "I highlighted 'artificial' on your whiteboard and underlined your note.",
          diagram: null,
          sources: [],
          annotations: [
            { kind: "highlight", target: "ink", box_2d: [0.1, 0.2, 0.25, 0.55], color: "yellow", label: "artificial" },
            { kind: "underline", target: "note", noteId: "n_note1", phrase: "loss function", color: "blue" }
          ]
        }
      });
    })
  });
  try {
    const { page } = createCourse(t.storage.db, { title: "AI Product Management" });
    const res = await fetch(`${t.base}/api/tutor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pageId: page.id,
        text: "Can you highlight artificial on the board?",
        boardInkImage: PNG_URL,
        canvasNotes: [{ id: "n_note1", text: "Minimize the loss function iteratively." }]
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.result.reply.annotations.length, 2);
    assert.deepEqual(data.result.reply.annotations[0].box_2d, [100, 200, 250, 550]);
    assert.equal(data.result.reply.annotations[1].noteId, "n_note1");

    // Verify the image reached the LLM
    const userParts = seenBodies[0].messages[1].content;
    assert.equal(userParts.filter((p) => p.type === "image_url").length, 1);

    // Verify turns history did NOT record `(handwritten)` because only boardInkImage (not new inkImage) was sent
    const turnRow = t.storage.db.prepare("SELECT student FROM turns WHERE page_id = ?").get(page.id);
    assert.equal(turnRow.student, "Can you highlight artificial on the board?");
    assert.ok(!turnRow.student.includes("(handwritten)"));
  } finally {
    t.close();
  }
});

// ---------- 4. DB Schema Migration (fresh + existing DB at user_version=13) ----------

test("lib/db.js migrate adds annotations and layout_meta idempotently to both fresh and legacy user_version=13 DBs", () => {
  // Fresh DB
  const fresh = openDb(":memory:");
  try {
    const cols = fresh.pragma("table_info(attempt_answers)").map((c) => c.name);
    assert.ok(cols.includes("annotations"));
    assert.ok(cols.includes("layout_meta"));
    assert.equal(fresh.pragma("user_version", { simple: true }), Math.max(...MIGRATIONS.map((m) => m.id)));
  } finally {
    fresh.close();
  }

  // Legacy DB simulated at max user_version BEFORE annotations/layout_meta existed, with an existing row
  const legacy = new Database(":memory:");
  try {
    legacy.pragma("foreign_keys = ON");
    const sorted = [...MIGRATIONS].sort((a, b) => a.id - b.id);
    for (const m of sorted) {
      legacy.exec(m.sql);
      legacy.pragma(`user_version = ${m.id}`);
    }
    const { course } = createCourse(legacy, { title: "Legacy Course" });
    const exam = repo.createExam(legacy, { courseId: course.id, title: "Old Exam", preset: "full", options: {} });
    const qid = repo.saveQuestion(legacy, exam.id, {
      position: 1, slot: { label: "Q1" }, topicId: "t1", topicName: "Topic", points: 4, minutes: 10, type: "computation", difficulty: 2,
      statementMd: "Q", subparts: [], solutionMd: "S", finalAnswers: [], markingScheme: [{ part: "a)", criterion: "c", points: 4 }], verification: { status: "ok" }
    });
    legacy.prepare(`INSERT INTO exam_attempts (id, exam_id, course_id, status, started_at) VALUES ('a_old', ?, ?, 'graded', 1)`).run(exam.id, course.id);
    legacy.prepare(`INSERT INTO attempt_answers (id, attempt_id, question_id, max_points, status, awarded, feedback) VALUES ('ans_old', 'a_old', ?, 4, 'graded', 3, 'Nice')`).run(qid);

    assert.ok(!legacy.pragma("table_info(attempt_answers)").some((c) => c.name === "annotations"));

    // Run migrate twice (idempotent)
    migrate(legacy);
    migrate(legacy);

    const cols = legacy.pragma("table_info(attempt_answers)").map((c) => c.name);
    assert.ok(cols.includes("annotations"));
    assert.ok(cols.includes("layout_meta"));

    // Existing row preserved intact with safe defaults
    const [row] = listAnswers(legacy, "a_old");
    assert.equal(row.awarded, 3);
    assert.equal(row.feedback, "Nice");
    assert.deepEqual(row.annotations, []);
    assert.deepEqual(row.layoutMeta, {});
  } finally {
    legacy.close();
  }
});

// ---------- 5. Mock Exam Multimodal Grading, Annotations Persistence & Language ----------

test("prompts/exam_grade.js handles text-only vs multimodal user payloads and sanitizes exam annotations", () => {
  const question = {
    statementMd: "Differentiate $f(x) = x^3$.",
    subparts: [{ label: "a)", statementMd: "Compute $f'(x)$.", points: 4 }],
    solutionMd: "$f'(x) = 3x^2$",
    finalAnswers: [{ part: "a)", answer: "3x^2" }],
    markingScheme: [{ part: "a)", criterion: "Power rule", points: 4 }]
  };

  // No images -> plain string user content (backwards-compatible with text-only callers)
  const textOnly = gradePrompt.user({ question, reading: "3x^2", language: "en" });
  assert.equal(typeof textOnly, "string");
  assert.match(textOnly, /3x\^2/);

  // With images (capped at 3) and notes -> multimodal array
  const multi = gradePrompt.user({
    question,
    reading: "3x^2",
    language: "en",
    images: [PNG_URL, JPG_URL, PNG_URL, JPG_URL],
    notes: [{ id: "n_a", text: "Using power rule" }]
  });
  assert.ok(Array.isArray(multi));
  assert.equal(multi[0].type, "text");
  assert.match(multi[0].text, /\[noteId="n_a"\]/);
  assert.match(multi[0].text, /imageIndex 0 to 2/);
  assert.equal(multi.filter((p) => p.type === "image_url").length, 3);

  // Validation sanitizes annotations, filters noteIds & out-of-range imageIndex, defaults to [] when absent
  const legacyVal = gradePrompt.validate({
    criteria: [{ part: "a)", criterion: "Power rule", max: 4, awarded: 4, comment: "Great" }],
    feedback: "Correct."
  }, { question, reading: "3x^2", language: "en" });
  assert.equal(legacyVal.ok, true);
  assert.deepEqual(legacyVal.value.annotations, []);

  const richVal = gradePrompt.validate({
    criteria: [{ part: "a)", criterion: "Power rule", max: 4, awarded: 3, comment: "Almost" }],
    feedback: "Good method.",
    annotations: [
      { kind: "tick", target: "ink", imageIndex: 0, box_2d: [0.1, 0.1, 0.3, 0.5], color: "green", label: "Correct setup (+2 pts)" },
      { kind: "circle", target: "ink", imageIndex: 5, box_2d: [10, 10, 90, 90], label: "Out-of-range imageIndex dropped" },
      { kind: "highlight", target: "note", noteId: "n_a", phrase: "power rule", color: "green" },
      { kind: "circle", target: "note", noteId: "n_unknown", phrase: "dropped" },
      { kind: "underline", target: "typed", phrase: "3x^2", color: "yellow", label: "Explain step" },
      { kind: "callout", target: "zone", color: "blue", label: "Well structured" }
    ]
  }, { question, reading: "3x^2", language: "en", images: [PNG_URL], notes: [{ id: "n_a", text: "Using power rule" }] });

  assert.equal(richVal.ok, true);
  assert.equal(richVal.value.annotations.length, 4);
  assert.deepEqual(richVal.value.annotations.map((a) => a.target), ["ink", "note", "typed", "zone"]);
  assert.deepEqual(richVal.value.annotations[0].box_2d, [100, 100, 300, 500]);
});

test("submitAttempt + createGradeHandler end-to-end persists imageBoxes, notes, multimodal annotations, and resolves English exam language", async () => {
  const gradeRequests = [];
  const fetchImpl = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    const sys = body.messages[0].content;
    if (sys.includes("transcribe a student's handwritten")) {
      return chatResponse({ reading: "v(t) = v0 - gt\nSign slip on line 2" });
    }
    if (sys.includes("You grade a student's answer")) {
      gradeRequests.push({ sys, user: body.messages[1].content });
      const userText = typeof body.messages[1].content === "string"
        ? body.messages[1].content
        : body.messages[1].content.map((p) => p.text || "").join("\n");
      const isQ1 = userText.includes("Sign slip on line 2");
      return chatResponse({
        criteria: [{ part: "a)", criterion: "Correct setup", max: 4, awarded: isQ1 ? 3 : 4, comment: "Clear" }],
        feedback: isQ1 ? "Correct setup, minor sign slip on line 2." : "Complete and accurate typed answer.",
        mistakes: isQ1 ? [{ description: "Sign error", topic: "Discovery" }] : [],
        readingIssues: "",
        annotations: isQ1
          ? [
            { kind: "tick", target: "ink", imageIndex: 0, box_2d: [80, 40, 220, 480], color: "green", label: "Correct setup (+2 pts)" },
            { kind: "circle", target: "ink", imageIndex: 0, box_2d: [520, 60, 690, 510], color: "red", label: "Sign error — check minus sign" },
            { kind: "highlight", target: "note", noteId: "n_q1", phrase: "user interviews", color: "green", label: "Good evidence" },
            { kind: "circle", target: "note", noteId: "n_fake", phrase: "should drop" }
          ]
          : [
            { kind: "highlight", target: "typed", phrase: "rapid prototype", color: "green", label: "Key method (+4 pts)" },
            { kind: "callout", target: "zone", color: "blue", label: "Full marks" }
          ]
      });
    }
    return new Response("{}", { status: 500 });
  });

  const t = await startApp({ config: examConfig, fetchImpl });
  try {
    // English course with NO exam_profiles row (previously fell back to "fr" in grade.js!)
    const { course } = createCourse(t.storage.db, { title: "AI Product Management Foundations" });
    const exam = repo.createExam(t.storage.db, { courseId: course.id, title: "Mock exam 1", preset: "full", options: {} });
    const q1 = repo.saveQuestion(t.storage.db, exam.id, {
      position: 1, slot: { label: "Question 1" }, topicId: "t1", topicName: "Discovery", points: 4, minutes: 10, type: "computation", difficulty: 3,
      statementMd: "Define the discovery plan.", subparts: [{ label: "a)", statementMd: "Outline steps.", points: 4 }],
      solutionMd: "Use user interviews.", finalAnswers: [{ part: "a)", answer: "User interviews" }],
      markingScheme: [{ part: "a)", criterion: "Correct setup", points: 4 }], verification: { status: "ok" }
    });
    const q2 = repo.saveQuestion(t.storage.db, exam.id, {
      position: 2, slot: { label: "Question 2" }, topicId: "t2", topicName: "Prototyping", points: 4, minutes: 10, type: "short_answer", difficulty: 2,
      statementMd: "How should you validate the value proposition?", subparts: [{ label: "a)", statementMd: "Explain.", points: 4 }],
      solutionMd: "Build a rapid prototype.", finalAnswers: [{ part: "a)", answer: "rapid prototype" }],
      markingScheme: [{ part: "a)", criterion: "Correct setup", points: 4 }], verification: { status: "ok" }
    });
    repo.updateExam(t.storage.db, exam.id, { status: "ready", totalPoints: 8, minutes: 20 });

    const post = (p, body) => fetch(`${t.base}${p}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {})
    });

    const { attemptId } = await (await post(`/api/exams/${exam.id}/attempts`)).json();

    const submitRes = await post(`/api/attempts/${attemptId}/submit`, {
      answers: [
        {
          questionId: q1,
          inkImages: [PNG_URL],
          imageBoxes: [{ x: 40, y: 120, w: 600, h: 240, pad: 16, cropW: 632, cropH: 272 }],
          notes: [{ id: "n_q1", text: "Validate assumptions via user interviews.", x: 50, y: 380, w: 300, h: 90 }]
        },
        {
          questionId: q2,
          inkImages: [],
          typedText: "Run a rapid prototype experiment with 5 target customers."
        }
      ]
    });
    assert.equal(submitRes.status, 202);
    await t.runner.drain();

    // Verify 2 grading calls happened in ENGLISH (not default French!)
    assert.equal(gradeRequests.length, 2);
    for (const req of gradeRequests) {
      assert.match(req.sys, /Write feedback and annotation labels in English/);
    }

    // Q1 grader call was multimodal (included PNG image + noteId)
    assert.ok(Array.isArray(gradeRequests[0].user));
    assert.equal(gradeRequests[0].user.filter((p) => p.type === "image_url").length, 1);
    assert.match(gradeRequests[0].user[0].text, /\[noteId="n_q1"\]/);

    // Q2 grader call (typed only, no images) stayed plain string
    assert.equal(typeof gradeRequests[1].user, "string");

    // Verify persistence via both HTTP API and direct getAttempt(db, attemptId)
    const apiOut = await (await fetch(`${t.base}/api/attempts/${attemptId}`)).json();
    assert.equal(apiOut.attempt.status, "graded");
    assert.equal(apiOut.attempt.score, 7);

    const dbOut = getAttempt(t.storage.db, attemptId);
    const [a1, a2] = dbOut.answers;

    assert.deepEqual(a1.layoutMeta, {
      imageBoxes: [{ x: 40, y: 120, w: 600, h: 240, pad: 16, cropW: 632, cropH: 272 }],
      notes: [{ id: "n_q1", text: "Validate assumptions via user interviews.", x: 50, y: 380, w: 300, h: 90 }]
    });
    assert.equal(a1.annotations.length, 3, "n_fake must be filtered out while 2 ink + 1 valid note marks persist");
    assert.deepEqual(a1.annotations[0], {
      kind: "tick", target: "ink", imageIndex: 0, box_2d: [80, 40, 220, 480], color: "green", label: "Correct setup (+2 pts)"
    });
    assert.equal(a1.annotations[1].kind, "circle");
    assert.equal(a1.annotations[1].color, "red");
    assert.equal(a1.annotations[2].target, "note");
    assert.equal(a1.annotations[2].noteId, "n_q1");

    assert.deepEqual(a2.layoutMeta, { imageBoxes: [], notes: [] });
    assert.equal(a2.annotations.length, 2);
    assert.deepEqual(a2.annotations.map((x) => x.target), ["typed", "zone"]);

    // Verify HTTP response matches DB persistence
    assert.deepEqual(apiOut.answers[0].annotations, a1.annotations);
    assert.deepEqual(apiOut.answers[0].layoutMeta, a1.layoutMeta);
    assert.deepEqual(apiOut.answers[1].annotations, a2.annotations);
  } finally {
    t.close();
  }
});

test("createGradeHandler respects explicit French exam language override", async () => {
  let seenSys = "";
  const fetchImpl = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    const sys = body.messages[0].content;
    if (sys.includes("You grade a student's answer")) {
      seenSys = sys;
      return chatResponse({
        criteria: [{ part: "a)", criterion: "Méthode", max: 4, awarded: 4, comment: "Très bien" }],
        feedback: "Excellente démonstration.",
        mistakes: [],
        annotations: [{ kind: "tick", target: "typed", phrase: "par récurrence", color: "green", label: "Bonne méthode" }]
      });
    }
    return new Response("{}", { status: 500 });
  });

  const t = await startApp({ config: examConfig, fetchImpl });
  try {
    const { course } = createCourse(t.storage.db, { title: "AI Product Management" });
    const exam = repo.createExam(t.storage.db, { courseId: course.id, title: "Examen blanc 1", preset: "full", options: { language: "fr" } });
    const q1 = repo.saveQuestion(t.storage.db, exam.id, {
      position: 1, slot: { label: "Exercice 1" }, topicId: "t1", topicName: "Suites", points: 4, minutes: 10, type: "proof", difficulty: 3,
      statementMd: "Montrer par récurrence.", subparts: [{ label: "a)", statementMd: "Prouver.", points: 4 }],
      solutionMd: "Preuve par récurrence.", finalAnswers: [{ part: "a)", answer: "CQFD" }],
      markingScheme: [{ part: "a)", criterion: "Méthode", points: 4 }], verification: { status: "ok" }
    });
    repo.updateExam(t.storage.db, exam.id, { status: "ready", totalPoints: 4, minutes: 10 });

    const post = (p, body) => fetch(`${t.base}${p}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {})
    });
    const { attemptId } = await (await post(`/api/exams/${exam.id}/attempts`)).json();
    await post(`/api/attempts/${attemptId}/submit`, {
      answers: [{ questionId: q1, inkImages: [], typedText: "On montre le résultat par récurrence." }]
    });
    await t.runner.drain();

    assert.match(seenSys, /Write feedback and annotation labels in French/);
    const out = getAttempt(t.storage.db, attemptId);
    assert.equal(out.answers[0].annotations.length, 1);
    assert.equal(out.answers[0].annotations[0].label, "Bonne méthode");
  } finally {
    t.close();
  }
});

test("sanitizeNoteIds replaces internal canvas note ids with 'your note' and collapses duplicates", async () => {
  const { sanitizeNoteIds } = await import("../tutor.js");
  assert.equal(sanitizeNoteIds("Looking at your note n_mxkiqtnd_1kjt6, you wrote:"), "Looking at your note, you wrote:");
  assert.equal(sanitizeNoteIds("In n_abcd1234 you wrote x^2."), "In your note you wrote x^2.");
  assert.equal(sanitizeNoteIds("See note N_MXKIQTND_1KJT6 again"), "See your note again");
  assert.equal(sanitizeNoteIds("Compare n_aaaa1 and n_bbbb2."), "Compare your note and your note.");
  assert.equal(sanitizeNoteIds("Your note your note your note"), "your note");
  assert.equal(sanitizeNoteIds("Let a_n and n_1 converge."), "Let a_n and n_1 converge.");
  assert.equal(sanitizeNoteIds(""), "");
  const r = validateTutorReply(
    { student_ink_reading: "", hint_level: 1, turn_stage: "hint_1", reply: { text: "Looking at your note n_mxkiqtnd_1kjt6, what is f'(x)?", diagram: null, sources: [] } },
    { text: "help" }
  );
  assert.equal(r.ok, true);
  assert.equal(r.value.reply.text, "Looking at your note, what is f'(x)?");
  assert.match(SYSTEM_PROMPT, /NEVER in reply\.text/);
});
