// Tests for Moodle course importer, grounding citation integration, CORS for Chrome extension,
// and personalized Weekly Study Plan API (lib/moodle.js, lib/studyPlan.js, routes/moodle.js, routes/studyPlan.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, mockFetch, chatResponse } from "./helpers.js";
import { updateMastery } from "../lib/mastery.js";
import { createCards } from "../lib/cards.js";
import { buildContext } from "../lib/grounding.js";

const SAMPLE_MOODLE_PAYLOAD = {
  courseTitle: "Analyse I (MATH-101)",
  moodleUrl: "https://moodle.epfl.ch/course/view.php?id=101",
  examDate: "2027-01-20",
  weeks: [
    {
      weekNum: 1,
      title: "Real Numbers & Convergence",
      topics: ["Real Numbers", "Convergence of Sequences"],
      items: [
        {
          title: "Week 1 Lecture Slides — Bolzano-Weierstrass",
          type: "slides",
          url: "https://moodle.epfl.ch/mod/resource/view.php?id=11",
          contentText: "Theorem (Bolzano-Weierstrass): Every bounded sequence in R has a convergent subsequence. Supremum axiom and monotone convergence."
        },
        {
          title: "Série 1 — Sequences & Bounds",
          type: "exercises",
          url: "https://moodle.epfl.ch/mod/resource/view.php?id=12",
          contentText: "Exercise 1.3: Show that u_{n+1} = sqrt(2 + u_n) converges using monotone convergence."
        }
      ]
    },
    {
      weekNum: 2,
      title: "Integration by Parts & Taylor Series",
      topics: ["Integration by Parts", "Taylor Series"],
      items: [
        {
          title: "Week 2 Slides — Integration by Parts",
          type: "slides",
          url: "https://moodle.epfl.ch/mod/resource/view.php?id=21",
          contentText: "Integration by parts formula: integral of u dv = u v - integral of v du. Applied to x*e^x and ln(x)."
        },
        {
          title: "Série 2 — Integrals & Taylor Expansions",
          type: "exercises",
          url: "https://moodle.epfl.ch/mod/resource/view.php?id=22"
        }
      ]
    }
  ]
};

test("POST /api/moodle/import imports weeks, indexes chunks for grounding.js, and generates a study plan", async () => {
  const t = await startApp({
    fetchImpl: mockFetch(() => chatResponse({ student_ink_reading: "", hint_level: 1, turn_stage: "hint_1", reply: { text: "What theorem applies to bounded sequences?", diagram: null, sources: ["S1"] } }))
  });
  try {
    const res = await fetch(`${t.base}/api/moodle/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://moodle.epfl.ch"
      },
      body: JSON.stringify(SAMPLE_MOODLE_PAYLOAD)
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "https://moodle.epfl.ch");

    const data = await res.json();
    assert.ok(data.course?.id);
    assert.equal(data.course.title, "Analyse I (MATH-101)");
    assert.equal(data.weeksCount, 2);
    assert.equal(data.itemsCount, 4);

    // Study plan exact shape check
    const plan = data.studyPlan;
    assert.equal(plan.courseId, data.course.id);
    assert.equal(plan.examDate, "2027-01-20");
    assert.equal(typeof plan.readinessPct, "number");
    assert.equal(plan.weeks.length, 2);
    assert.ok(Array.isArray(plan.todayFocus) && plan.todayFocus.length > 0);
    for (const w of plan.weeks) {
      assert.ok(Number.isInteger(w.weekNum));
      assert.ok(["strong", "review", "weak"].includes(w.status));
      assert.ok(Array.isArray(w.topics) && w.topics.length > 0);
      assert.ok(Array.isArray(w.items) && w.items.length > 0);
      for (const it of w.items) {
        assert.ok(it.id);
        assert.equal(it.weekNum, w.weekNum);
        assert.ok(["flashcards", "exercise", "exam", "explain", "reading"].includes(it.kind));
        assert.equal(typeof it.estMinutes, "number");
        assert.equal(typeof it.priority, "number");
        assert.equal(typeof it.completed, "boolean");
        assert.ok(typeof it.actionTab === "string" && it.actionTab.length > 0);
      }
    }

    // Grounding immediately retrieves & cites imported Moodle slides/weeks with 0 LLM calls
    const ctx = await buildContext(
      { storage: t.storage, llm: t.llm, pool: t.pool, logger: { log() {}, error() {} }, config: {} },
      { courseId: data.course.id, text: "How do I use Bolzano-Weierstrass on a bounded sequence?" }
    );
    assert.ok(ctx.sources.length >= 1, "grounding must retrieve imported Moodle chunks");
    assert.ok(ctx.sources.some((s) => s.text.includes("Bolzano-Weierstrass")));
    assert.equal(ctx.sources[0].ref.documentTitle, "Moodle");

    // Re-importing the same course title is idempotent (does not duplicate course or weeks)
    const res2 = await fetch(`${t.base}/api/moodle/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(SAMPLE_MOODLE_PAYLOAD)
    });
    const data2 = await res2.json();
    assert.equal(data2.course.id, data.course.id);
    assert.equal(data2.weeksCount, 2);
  } finally {
    t.close();
  }
});

test("Study Plan combines mastery weak topics, due FSRS cards, examDate countdown, and item completion toggles", async () => {
  const t = await startApp({ fetchImpl: mockFetch(() => chatResponse({ student_ink_reading: "", reply: { text: "ok", diagram: null } })) });
  try {
    const imp = await (await fetch(`${t.base}/api/moodle/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(SAMPLE_MOODLE_PAYLOAD)
    })).json();
    const courseId = imp.course.id;

    // Week 1 is strong (0.88), Week 2 is weak (0.28)
    updateMastery(t.storage.db, courseId, "t1", "Real Numbers", 0.88);
    updateMastery(t.storage.db, courseId, "t3", "Integration by Parts", 0.28);

    // Add due FSRS cards on Integration by Parts
    createCards(t.storage.db, [
      { courseId, topicId: "t3", topicName: "Integration by Parts", front: "Formula for integration by parts?", back: "∫u dv = uv - ∫v du", kind: "formula", origin: "mistake" },
      { courseId, topicId: "t3", topicName: "Integration by Parts", front: "LIATE heuristic order?", back: "Log, Inverse trig, Algebraic, Trig, Exp", kind: "procedure", origin: "course" }
    ]);

    // Regenerate with an imminent exam date (7 days out)
    const soonDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const genRes = await fetch(`${t.base}/api/courses/${courseId}/study-plan/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ examDate: soonDate })
    });
    assert.equal(genRes.status, 200);
    const plan = await genRes.json();

    assert.equal(plan.examDate, soonDate);
    const w1 = plan.weeks.find((w) => w.weekNum === 1);
    const w2 = plan.weeks.find((w) => w.weekNum === 2);
    assert.equal(w1.status, "strong");
    assert.equal(w2.status, "weak");
    assert.ok(w1.readinessPct > w2.readinessPct);

    // Weak Week 2 should have a flashcards item and lead todayFocus
    assert.ok(w2.items.some((it) => it.kind === "flashcards"));
    assert.equal(plan.todayFocus[0].weekNum, 2, "weakest week items must top todayFocus");

    // Toggle top item completed -> readinessPct rises & item leaves todayFocus
    const targetItem = plan.todayFocus[0];
    const patchRes = await fetch(`${t.base}/api/courses/${courseId}/study-plan/${targetItem.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: true })
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.item.completed, true);
    assert.ok(!patched.studyPlan.todayFocus.some((it) => it.id === targetItem.id));

    // GET /api/courses/:id/study-plan persists the completion state
    const fetched = await (await fetch(`${t.base}/api/courses/${courseId}/study-plan`)).json();
    const persistedItem = fetched.weeks.find((w) => w.weekNum === targetItem.weekNum).items.find((it) => it.id === targetItem.id);
    assert.equal(persistedItem.completed, true);
  } finally {
    t.close();
  }
});

test("CORS preflight on /api/moodle/import allows chrome-extension://* and https://moodle.epfl.ch, blocks untrusted origins", async () => {
  const t = await startApp({ fetchImpl: mockFetch(() => chatResponse({ student_ink_reading: "", reply: { text: "ok", diagram: null } })) });
  try {
    const extPreflight = await fetch(`${t.base}/api/moodle/import`, {
      method: "OPTIONS",
      headers: { Origin: "chrome-extension://abcdefghijklmnop" }
    });
    assert.equal(extPreflight.status, 204);
    assert.equal(extPreflight.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnop");

    const epflPreflight = await fetch(`${t.base}/api/moodle/import`, {
      method: "OPTIONS",
      headers: { Origin: "https://moodle.epfl.ch" }
    });
    assert.equal(epflPreflight.status, 204);
    assert.equal(epflPreflight.headers.get("access-control-allow-origin"), "https://moodle.epfl.ch");

    const evilPreflight = await fetch(`${t.base}/api/moodle/import`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com" }
    });
    assert.equal(evilPreflight.headers.get("access-control-allow-origin"), null);
  } finally {
    t.close();
  }
});
