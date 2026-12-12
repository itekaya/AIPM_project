// Tests for exam language detection & overrides, highlighter/rich-text canvas schema & XSS sanitization,
// iPad QR companion pairing with single-page auth isolation, and real-time SSE page sync + merge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCourse, createPage, getPage, sanitizeNoteHtml, validatePageDoc } from "../lib/courses.js";
import { importMoodleCourse } from "../lib/moodle.js";
import { buildProfile, courseLanguage, detectLanguage } from "../lib/exams/profile.js";
import * as examRepo from "../lib/exams/repo.js";
import { createCompanionManager, getLanIps } from "../lib/companion.js";
import { createSyncHub } from "../lib/syncHub.js";
import { startApp, makeStorage, mockFetch, chatResponse, TINY_PNG } from "./helpers.js";

const examConfig = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/chat", model: "m", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [],
  exams: { solves: 3, maxRegenerations: 1, duplicateJaccard: 0.6, duplicateCosine: 0.92 }
};

function makeExamModel() {
  const generatePrompts = [];
  const fn = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    const sys = body.messages[0].content;
    const u = typeof body.messages[1].content === "string"
      ? body.messages[1].content
      : body.messages[1].content.map((p) => p.text || "").join("\n");
    if (sys.includes("You write exam questions")) {
      generatePrompts.push(sys);
      const topic = u.match(/Topic: ([^\n —]+)/)?.[1] || "Topic";
      return chatResponse({
        statementMd: `Scenario about ${topic}`,
        subparts: [{ label: "a)", statementMd: `Analyze ${topic}`, points: 5 }],
        solutionMd: "Worked steps",
        finalAnswers: [{ part: "a)", answer: `ANS-${topic}` }],
        markingScheme: [{ part: "a)", criterion: "clear reasoning", points: 5 }],
        estimatedMinutes: 10
      });
    }
    if (sys.includes("strong student")) {
      return chatResponse({ work: "w", answers: [{ part: "a)", answer: "x", illPosed: false, issue: "" }] });
    }
    if (sys.includes("You compare final answers")) {
      return chatResponse({
        parts: [{ part: "a)", checkable: true, agreeWithReference: 3, majorityAlternative: null, majorityAlternativeCount: 0, illPosedCount: 0, issues: [] }],
        referenceWrong: false,
        summary: ""
      });
    }
    return new Response("{}", { status: 500 });
  });
  fn.generatePrompts = generatePrompts;
  return fn;
}

// ---------- 1. Exam Language Detection & Overrides ----------

test("detectLanguage & courseLanguage isolate per-course Moodle/slide text and never default English courses to French", async () => {
  const storage = makeStorage();
  try {
    const { db } = storage;
    assert.equal(detectLanguage("AI product management: define the problem space and validate with users"), "en");
    assert.equal(detectLanguage("Calculer la dérivée de la fonction et montrer que la suite converge"), "fr");
    assert.equal(detectLanguage(""), "en");
    assert.equal(detectLanguage("12345 ???"), "en");

    // Seed an unrelated French course WITH French slide_notes (the exact old cross-course leak bug!).
    const fr = createCourse(db, { title: "Analyse I" });
    const now = Date.now();
    db.prepare(`INSERT INTO documents (id, course_id, filename, title, blob_sha, mime, type, type_source, status, page_count, created_at, updated_at)
      VALUES ('d_fr', ?, 'cours.pdf', 'Cours 1', 'sha_fr', 'application/pdf', 'slides', 'user', 'ready', 1, ?, ?)`).run(fr.course.id, now, now);
    db.prepare(`INSERT INTO slide_notes (document_id, page, title, kind, text_md, source, created_at)
      VALUES ('d_fr', 1, 'Suites', 'content', 'Calculer la limite de la suite et montrer que la série converge dans R.', 'text', ?)`).run(now);

    // Import an English Moodle course with 0 PDF exercises (like "AI product management").
    const imp = importMoodleCourse(db, {
      courseTitle: "AI product management",
      weeks: [
        {
          weekNum: 1,
          title: "Module 1: AI Product Management Foundations",
          topics: ["Defining the problem space", "Product discovery"],
          items: [
            { title: "Week 1 - What and why of AIPM", type: "slides", contentText: "How product managers define customer problems and validate value propositions." },
            { title: "Assignment 1 - Problem Portfolio", type: "exercises", contentText: "Write a discovery plan and evaluate user interviews." }
          ]
        }
      ]
    });
    assert.equal(imp.ok, true);
    const enCourseId = imp.course.id;

    assert.equal(courseLanguage(db, enCourseId), "en", "English Moodle course must detect 'en' despite French slides in another course");
    assert.equal(courseLanguage(db, fr.course.id), "fr", "French course with French slides must detect 'fr'");

    // Stale cached default profile with language: 'fr' on an English course auto-refreshes to 'en' in buildProfile().
    const { profileSourceHash, defaultProfile } = await import("../lib/exams/profile.js");
    examRepo.saveProfile(db, enCourseId, defaultProfile("fr"), profileSourceHash(db, enCourseId), 1);
    assert.equal(examRepo.getProfile(db, enCourseId).profile.language, "fr");

    const refreshed = await buildProfile({ storage, llm: null }, enCourseId);
    assert.equal(refreshed.basis, "default");
    assert.equal(refreshed.language, "en");
    assert.equal(examRepo.getProfile(db, enCourseId).profile.language, "en");
  } finally {
    storage.cleanup();
  }
});

test("Exam generation, GET /exam-profile auto-refresh, explicit language override, and attempt notebook language", async () => {
  const model = makeExamModel();
  const t = await startApp({ config: examConfig, fetchImpl: model });
  try {
    const imp = importMoodleCourse(t.storage.db, {
      courseTitle: "AI product management",
      weeks: [
        {
          weekNum: 1,
          title: "Module 1: AI Product Discovery",
          topics: ["User Discovery", "Experiment Design"],
          items: [{ title: "Week 1 Lecture Slides", type: "slides", contentText: "How to validate product hypotheses with rapid prototypes." }]
        }
      ]
    });
    const courseId = imp.course.id;

    // Seed a stale French default profile to verify GET /api/courses/:id/exam-profile auto-refreshes it immediately.
    const { profileSourceHash, defaultProfile } = await import("../lib/exams/profile.js");
    examRepo.saveProfile(t.storage.db, courseId, defaultProfile("fr"), profileSourceHash(t.storage.db, courseId), 1);
    const profRes = await (await fetch(`${t.base}/api/courses/${courseId}/exam-profile`)).json();
    assert.equal(profRes.profile.language, "en");

    // 1. Auto-detected English exam generation.
    const enCreate = await fetch(`${t.base}/api/courses/${courseId}/exams`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "full", minutes: 30 })
    });
    assert.equal(enCreate.status, 201);
    const { exam: enExamRow } = await enCreate.json();
    await t.runner.drain();

    assert.ok(model.generatePrompts.length >= 1);
    assert.match(model.generatePrompts[0], /Write in English/);

    const enExam = (await (await fetch(`${t.base}/api/exams/${enExamRow.id}`)).json()).exam;
    assert.equal(enExam.status, "ready");
    assert.equal(enExam.language, "en");
    assert.match(enExam.title, /^Mock exam /);
    assert.match(enExam.questions[0].slot.label, /^Question 1$/);

    // Attempt for English exam creates "Exams" notebook (never "Examens").
    const attRes = await fetch(`${t.base}/api/exams/${enExam.id}/attempts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(attRes.status, 201);
    const notebooks = t.storage.db.prepare("SELECT title FROM notebooks WHERE course_id = ?").all(courseId).map((r) => r.title);
    assert.ok(notebooks.includes("Exams"));
    assert.ok(!notebooks.includes("Examens"));

    // 2. Explicit language="fr" override works cleanly AND updates courses.language when previously "auto".
    assert.equal(t.storage.db.prepare("SELECT language FROM courses WHERE id = ?").get(courseId).language, "auto");
    const badLang = await fetch(`${t.base}/api/courses/${courseId}/exams`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "quiz", language: "de" })
    });
    assert.equal(badLang.status, 400);

    const beforePrompts = model.generatePrompts.length;
    const frCreate = await fetch(`${t.base}/api/courses/${courseId}/exams`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "full", minutes: 30, language: "fr" })
    });
    assert.equal(frCreate.status, 201);
    const { exam: frExamRow } = await frCreate.json();
    await t.runner.drain();

    assert.equal(t.storage.db.prepare("SELECT language FROM courses WHERE id = ?").get(courseId).language, "fr");
    assert.match(model.generatePrompts[beforePrompts], /Write in French/);

    const frExam = (await (await fetch(`${t.base}/api/exams/${frExamRow.id}`)).json()).exam;
    assert.equal(frExam.language, "fr");
    assert.match(frExam.title, /^Examen blanc /);
    assert.match(frExam.questions[0].slot.label, /^Exercice 1$/);

    // 3. Explicit language="en" on POST /api/courses/:id/exam-profile flips cached profile back to English.
    const profJobRes = await fetch(`${t.base}/api/courses/${courseId}/exam-profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: "en" })
    });
    assert.equal(profJobRes.status, 202);
    await t.runner.drain();
    const profAfter = await (await fetch(`${t.base}/api/courses/${courseId}/exam-profile`)).json();
    assert.equal(profAfter.profile.language, "en");
  } finally {
    t.close();
  }
});

// ---------- 2. Highlighter & Rich Text Canvas Schema + XSS Sanitization ----------

test("validatePageDoc validates highlighter strokes, camera, and XSS-sanitizes rich-text canvas notes", () => {
  const doc = {
    v: 1,
    strokes: [
      { id: "s1", tool: "highlighter", color: "#fde047", width: 22, opacity: 0.35, sent: false, points: [{ x: 10, y: 20, p: 0.5, t: 1 }] },
      { id: "s2", tool: "pen", color: "#1e293b", width: 2.5, opacity: 1, sent: true, points: [{ x: 30, y: 40, p: 0.6, t: 2 }] }
    ],
    images: [],
    items: [],
    notes: [
      {
        id: "note_1",
        x: 120,
        y: 80,
        w: 320,
        h: 180,
        bg: "#fef9c3",
        text: "Key theorem",
        html: `<h3 onclick="alert(1)" style="color: #1e293b; background-color: #fef08a; background-image: url(javascript:alert(1))">Key <b>Theorem</b></h3><script>stealCookies()</script><img src=x onerror="alert(2)"><p><mark style="background: yellow">Important</mark> <a href="javascript:alert(3)">link</a> <code>E=mc^2</code></p><iframe src="https://evil.test"></iframe>`,
        updatedAt: 1700000000000
      },
      {
        id: 42,
        x: 460,
        y: 80,
        w: 280,
        bg: "cream",
        html: "<ul><li>Step 1</li></ul>",
        updatedAt: 1700000000500
      }
    ],
    camera: { x: 10, y: 25, zoom: 1.5 }
  };

  const res = validatePageDoc(doc);
  assert.equal(res.ok, true);
  assert.equal(res.value.strokes[0].tool, "highlighter");
  assert.equal(res.value.strokes[0].color, "#fde047");
  assert.equal(res.value.strokes[0].opacity, 0.35);
  assert.deepEqual(res.value.camera, { x: 10, y: 25, zoom: 1.5 });

  const html = res.value.notes[0].html;
  assert.match(html, /<h3 style="color: #1e293b; background-color: #fef08a">Key <b>Theorem<\/b><\/h3>/);
  assert.match(html, /<mark style="background-color: yellow">Important<\/mark>/);
  assert.match(html, /<code>E=mc\^2<\/code>/);
  assert.doesNotMatch(html, /script|stealCookies|onerror|onclick|javascript:|iframe|<img|<a\b/i);

  // Nested script obfuscation check
  assert.doesNotMatch(sanitizeNoteHtml("<scr<script>ipt>alert(1)</scr</script>ipt><b>ok</b>"), /<script/i);
  assert.match(sanitizeNoteHtml("<scr<script>ipt>alert(1)</scr</script>ipt><b>ok</b>"), /<b>ok<\/b>/);

  // Reject invalid stroke attributes and invalid notes
  assert.equal(validatePageDoc({ v: 1, strokes: [{ tool: "laser", points: [] }], images: [], items: [] }).ok, false);
  assert.equal(validatePageDoc({ v: 1, strokes: [{ color: "javascript:alert(1)", points: [] }], images: [], items: [] }).ok, false);
  assert.equal(validatePageDoc({ v: 1, strokes: [{ width: 99, points: [] }], images: [], items: [] }).ok, false);
  assert.equal(validatePageDoc({ v: 1, strokes: [{ opacity: 0.01, points: [] }], images: [], items: [] }).ok, false);
  assert.equal(validatePageDoc({ v: 1, strokes: [], images: [], items: [], notes: [{ id: "", x: 0, y: 0, w: 100 }] }).ok, false);
  assert.equal(validatePageDoc({ v: 1, strokes: [], images: [], items: [], notes: [{ id: "n1", x: 0, y: 0, w: 100, bg: "url(x)" }] }).ok, false);
});

// ---------- 3. Companion Token Manager, LAN IPs & Strict Single-Page Auth Isolation ----------

test("companion manager issues/verifies/expires/revokes tokens and getLanIps prefers en0 private IPv4", () => {
  let clock = 1000;
  const mgr = createCompanionManager({ ttlMs: 5000, now: () => clock });
  const issued = mgr.issue({ pageId: "p_1", courseId: "c_1" });
  assert.ok(issued.token.length >= 40);
  assert.deepEqual(mgr.verify(issued.token), { pageId: "p_1", courseId: "c_1", expiresAt: 6000 });
  assert.equal(mgr.verify("wrong-token-value-1234567890"), null);

  clock = 6001;
  assert.equal(mgr.verify(issued.token), null, "expired token must be rejected");

  const second = mgr.issue({ pageId: "p_1", courseId: "c_1" });
  assert.equal(mgr.revokeForPage("p_1"), 1);
  assert.equal(mgr.verify(second.token), null, "revoked token must be rejected");

  const ips = getLanIps(() => ({
    lo0: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    utun0: [{ family: "IPv4", internal: false, address: "169.254.10.2" }],
    en5: [{ family: "IPv4", internal: false, address: "10.0.0.5" }],
    en0: [
      { family: "IPv6", internal: false, address: "fe80::1" },
      { family: "IPv4", internal: false, address: "192.168.1.42" }
    ]
  }));
  assert.deepEqual(ips, ["192.168.1.42", "10.0.0.5"]);
});

test("companion token auth enforces strict single-page isolation under ACCESS_CODE and honors proxy URLs", async () => {
  const t = await startApp({ env: { GROQ_API_KEY_1: "dummy", ACCESS_CODE: "epfl2026" } });
  try {
    const authHeaders = { "Content-Type": "application/json", "X-Access-Code": "epfl2026" };
    const created = await (await fetch(`${t.base}/api/courses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Physics I" })
    })).json();
    const page1 = created.page;
    const page2 = createPage(t.storage.db, created.notebook.id);

    // Localhost token issuance prefers LAN IP (when present) or origin cleanly.
    const localTokRes = await fetch(`${t.base}/api/pages/${page1.id}/companion-token`, {
      method: "POST",
      headers: authHeaders
    });
    assert.equal(localTokRes.status, 200);
    const localIssued = await localTokRes.json();
    assert.equal(localIssued.urls.origin, t.base);
    assert.equal(localIssued.urls.preferred, localIssued.urls.lan || localIssued.urls.origin);

    // Issue companion token as authenticated laptop, testing X-Forwarded-Proto & public Host.
    const tokRes = await fetch(`${t.base}/api/pages/${page1.id}/companion-token`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "demo.trycloudflare.com"
      }
    });
    assert.equal(tokRes.status, 200);
    const issued = await tokRes.json();
    assert.ok(issued.token);
    assert.equal(issued.pageId, page1.id);
    assert.equal(issued.courseId, created.course.id);
    assert.equal(issued.urls.origin, "https://demo.trycloudflare.com");
    assert.equal(issued.urls.preferred, "https://demo.trycloudflare.com");
    assert.equal(issued.presence.deviceCount, 0);

    // POST /api/access accepts companion token and rejects invalid ones.
    const accOk = await fetch(`${t.base}/api/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companion: issued.token })
    });
    assert.equal(accOk.status, 200);
    assert.deepEqual(await accOk.json(), { ok: true, mode: "companion", pageId: page1.id, courseId: created.course.id });
    assert.equal((await fetch(`${t.base}/api/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companion: "bogus-companion-token" })
    })).status, 401);

    const compHeaders = { "Content-Type": "application/json", "X-Companion-Token": issued.token };

    // ALLOWED on paired page1 (+ /api/blobs + /files/:sha):
    assert.equal((await fetch(`${t.base}/api/pages/${page1.id}`, { headers: compHeaders })).status, 200);
    assert.equal((await fetch(`${t.base}/api/pages/${page1.id}`, {
      method: "PATCH",
      headers: compHeaders,
      body: JSON.stringify({ title: "iPad Notes" })
    })).status, 200);
    const blobRes = await fetch(`${t.base}/api/blobs`, {
      method: "POST",
      headers: { "Content-Type": "image/png", "X-Companion-Token": issued.token },
      body: TINY_PNG
    });
    assert.equal(blobRes.status, 200);
    const { url: blobUrl } = await blobRes.json();
    assert.equal((await fetch(`${t.base}${blobUrl}`)).status, 200);

    // BLOCKED (HTTP 401) on any other page, courses, admin, tutor, delete page, or minting tokens:
    assert.equal((await fetch(`${t.base}/api/pages/${page2.id}`, { headers: compHeaders })).status, 401);
    assert.equal((await fetch(`${t.base}/api/pages/${page2.id}/sync`, {
      method: "POST",
      headers: compHeaders,
      body: JSON.stringify({ doc: { v: 1, strokes: [], images: [], items: [] } })
    })).status, 401);
    assert.equal((await fetch(`${t.base}/api/pages/${page1.id}`, { method: "DELETE", headers: compHeaders })).status, 401);
    assert.equal((await fetch(`${t.base}/api/pages/${page1.id}/companion-token`, { method: "POST", headers: compHeaders })).status, 401);
    assert.equal((await fetch(`${t.base}/api/courses`, { headers: compHeaders })).status, 401);
    assert.equal((await fetch(`${t.base}/api/admin/flags`, { headers: compHeaders })).status, 401);
    assert.equal((await fetch(`${t.base}/api/tutor`, {
      method: "POST",
      headers: compHeaders,
      body: JSON.stringify({ text: "hello" })
    })).status, 401);

    // Revoking token immediately blocks further access to page1.
    const revRes = await fetch(`${t.base}/api/pages/${page1.id}/companion-token`, {
      method: "DELETE",
      headers: authHeaders
    });
    assert.equal(revRes.status, 200);
    assert.equal((await fetch(`${t.base}/api/pages/${page1.id}`, { headers: compHeaders })).status, 401);
  } finally {
    t.close();
  }
});

// ---------- 4. Real-Time SSE Page Sync & Concurrent Merge ----------

function openSseReader(url) {
  const controller = new AbortController();
  const events = [];
  const waiters = [];
  let buffer = "";

  const pushEvent = (ev) => {
    events.push(ev);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(ev)) {
        const w = waiters.splice(i, 1)[0];
        w.resolve(ev);
      }
    }
  };

  const ready = fetch(url, { signal: controller.signal }).then(async (res) => {
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/event-stream/);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += dec.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() || "";
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(":")) continue;
            let event = "message";
            let dataStr = "";
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) event = line.slice(6).trim();
              else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              try {
                pushEvent({ event, data: JSON.parse(dataStr) });
              } catch {
                pushEvent({ event, data: dataStr });
              }
            }
          }
        }
      } catch {
        // aborted on close
      }
    })();
  });

  return {
    ready,
    events,
    waitFor(pred, timeoutMs = 3000) {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for SSE event")), timeoutMs);
        timer.unref?.();
        waiters.push({
          pred,
          resolve: (ev) => {
            clearTimeout(timer);
            resolve(ev);
          }
        });
      });
    },
    close() {
      controller.abort();
    }
  };
}

test("SSE syncHub streams live presence, POST /sync broadcasts & merges concurrent edits without 409, and PUT broadcasts too", async () => {
  const syncHub = createSyncHub({ heartbeatMs: 60000 });
  const t = await startApp({ env: { GROQ_API_KEY_1: "dummy", ACCESS_CODE: "epfl2026" }, syncHub });
  let laptopSse;
  let ipadSse;
  try {
    const authHeaders = { "Content-Type": "application/json", "X-Access-Code": "epfl2026" };
    const { page } = await (await fetch(`${t.base}/api/courses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Linear Algebra" })
    })).json();

    const issued = await (await fetch(`${t.base}/api/pages/${page.id}/companion-token`, {
      method: "POST",
      headers: authHeaders
    })).json();

    // 1. Laptop subscribes via ?accessCode=, iPad subscribes via ?companion=
    laptopSse = openSseReader(`${t.base}/api/pages/${page.id}/stream?clientId=laptop-1&device=laptop&accessCode=epfl2026`);
    await laptopSse.ready;
    const p1 = await laptopSse.waitFor((e) => e.event === "presence" && e.data.deviceCount === 1);
    assert.equal(p1.data.ipadCount, 0);

    ipadSse = openSseReader(`${t.base}/api/pages/${page.id}/stream?clientId=ipad-1&device=ipad&companion=${encodeURIComponent(issued.token)}`);
    await ipadSse.ready;
    const p2 = await laptopSse.waitFor((e) => e.event === "presence" && e.data.deviceCount === 2 && e.data.ipadCount === 1);
    assert.equal(p2.data.ipadCount, 1);

    // 2. iPad syncs a highlighter stroke + note -> Laptop immediately gets event: doc (iPad excluded).
    const doc1 = {
      v: 1,
      strokes: [{ id: 1, tool: "highlighter", color: "#fde047", width: 20, opacity: 0.35, sent: false, points: [{ x: 1, y: 2, p: 0.5, t: 100 }] }],
      images: [],
      items: [],
      notes: [{ id: "n1", x: 50, y: 60, w: 200, html: "<b>Hello</b>", updatedAt: 100 }]
    };
    const sync1 = await fetch(`${t.base}/api/pages/${page.id}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Companion-Token": issued.token },
      body: JSON.stringify({ rev: 0, clientId: "ipad-1", doc: doc1 })
    });
    assert.equal(sync1.status, 200);
    const sync1Body = await sync1.json();
    assert.equal(sync1Body.ok, true);
    assert.equal(sync1Body.rev, 1);
    assert.equal(sync1Body.presence.ipadCount, 1);

    const laptopDoc1 = await laptopSse.waitFor((e) => e.event === "doc" && e.data.rev === 1);
    assert.equal(laptopDoc1.data.sourceClientId, "ipad-1");
    assert.equal(laptopDoc1.data.doc.strokes[0].tool, "highlighter");
    assert.equal(laptopDoc1.data.doc.notes[0].html, "<b>Hello</b>");
    assert.ok(!ipadSse.events.some((e) => e.event === "doc" && e.data.rev === 1), "sender must be excluded from its own broadcast");

    // 3. Concurrent edits from rev=1 (both devices draw stroke id=2 at different points + different notes) -> NEVER 409, both preserved!
    const laptopConcurrent = {
      ...doc1,
      strokes: [...doc1.strokes, { id: 2, tool: "pen", color: "#0f172a", width: 3, sent: false, points: [{ x: 100, y: 100, p: 0.5, t: 200 }] }],
      notes: [...doc1.notes, { id: "n_laptop", x: 300, y: 60, w: 220, html: "<p>Laptop note</p>", updatedAt: 200 }]
    };
    const ipadConcurrent = {
      ...doc1,
      strokes: [...doc1.strokes, { id: 2, tool: "pen", color: "#2563eb", width: 3, sent: false, points: [{ x: 500, y: 500, p: 0.5, t: 205 }] }],
      notes: [...doc1.notes, { id: "n_ipad", x: 50, y: 260, w: 220, html: "<p>iPad note</p>", updatedAt: 205 }]
    };

    const sLaptop = await fetch(`${t.base}/api/pages/${page.id}/sync`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ rev: 1, clientId: "laptop-1", doc: laptopConcurrent })
    });
    assert.equal(sLaptop.status, 200);

    const sIpad = await fetch(`${t.base}/api/pages/${page.id}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Companion-Token": issued.token },
      body: JSON.stringify({ rev: 1, clientId: "ipad-1", doc: ipadConcurrent })
    });
    assert.equal(sIpad.status, 200, "concurrent sync must merge instead of throwing 409");
    const sIpadBody = await sIpad.json();
    assert.equal(sIpadBody.merged, true);
    assert.equal(sIpadBody.rev, 3);
    assert.equal(sIpadBody.doc.strokes.length, 3, "colliding concurrent stroke IDs must both be preserved");
    assert.deepEqual(sIpadBody.doc.notes.map((n) => n.id).sort(), ["n1", "n_ipad", "n_laptop"]);

    // 4. Normal PUT /api/pages/:id from Laptop ALSO broadcasts event: doc to paired iPad!
    const stored = getPage(t.storage.db, page.id).page;
    const putDoc = {
      ...stored.doc,
      items: [{ id: 10, kind: "reply", x: 40, y: 400, w: 300, h: 80, ops: [{ type: "text", text: "Prof Hoo reply" }] }]
    };
    const putRes = await fetch(`${t.base}/api/pages/${page.id}`, {
      method: "PUT",
      headers: { ...authHeaders, "X-Client-Id": "laptop-1" },
      body: JSON.stringify({ rev: stored.rev, doc: putDoc })
    });
    assert.equal(putRes.status, 200);
    const ipadFromPut = await ipadSse.waitFor((e) => e.event === "doc" && e.data.rev === stored.rev + 1);
    assert.equal(ipadFromPut.data.sourceClientId, "laptop-1");
    assert.equal(ipadFromPut.data.doc.items.length, 1);

    // 5. Closing iPad SSE stream updates Laptop presence back to ipadCount=0.
    ipadSse.close();
    const pAfter = await laptopSse.waitFor((e) => e.event === "presence" && e.data.deviceCount === 1 && e.data.ipadCount === 0);
    assert.equal(pAfter.data.ipadCount, 0);
  } finally {
    laptopSse?.close();
    ipadSse?.close();
    syncHub.closeAll();
    t.close();
  }
});
