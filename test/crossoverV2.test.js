// Crossover MVP v2 tests: Socratic MAX_HINTS=3 ladder, Post-Hint-#3 analogous + solo check,
// diagram kill-switch, disableFreeFallback, Groq maxImages=3 fix, Migration 12 telemetry & flagging,
// internal v1 vs v2 prompt variant & rate-limit bypass, golden_30 dry-run, and fast PDF preload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import defaultConfig from "../config.js";
import { KeyPool } from "../keyPool.js";
import {
  MAX_HINTS,
  hintsUsed,
  capHintLevel,
  resolveStageAndHint,
  stripDiagramMarkers,
  validateTutorReply,
  buildMessages
} from "../tutor.js";
import { estimateCostChf } from "../lib/llm.js";
import { createCourse } from "../lib/courses.js";
import { startApp, mockFetch, chatResponse, makeStorage } from "./helpers.js";
import { runDryRun, summarizeVariant, computeOperatingEconomics, normalizeTopic } from "../scripts/eval-v2.js";
import { preloadFastTextOnly } from "../scripts/preload-course.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("config.js fixes Groq maxImages=3, disables freehand diagrams & free fallback by default, and prices CHF", () => {
  assert.equal(defaultConfig.providers.groq.maxImages, 3);
  assert.equal(defaultConfig.providers.groq.model, "qwen/qwen3.8-27b");
  assert.equal(defaultConfig.enableFreehandDiagram, false);
  assert.equal(defaultConfig.disableFreeFallback, true);
  assert.equal(defaultConfig.maxHints, 3);
  assert.equal(defaultConfig.modeDefault, "laptop");
  assert.equal(estimateCostChf(defaultConfig, "qwen/qwen3.8-27b", 1_000_000, 1_000_000), 0.78);
  assert.equal(estimateCostChf(defaultConfig, "inclusionai/ling-3.2-flash:free", 5000, 500), 0);
});

test("disableFreeFallback blocks OpenRouter :free candidates by default and honors DISABLE_FREE_FALLBACK=false", () => {
  const silent = { log() {}, error() {} };
  const env = { GROQ_API_KEY_1: "gsk-1", OPENROUTER_API_KEY_1: "sk-or-1" };
  const locked = new KeyPool({ env, config: defaultConfig, logger: silent });
  assert.equal(locked.status().roles.tutor[0], "Gemini (gemini-3.5-flash)");
  assert.equal(locked.status().roles.tutor[1], "Gemini (gemini-3.5-flash-lite)");
  assert.equal(locked.status().roles.tutor[2], "Groq (qwen/qwen3.8-27b)");
  assert.equal(locked.status().activeKey, "Groq key 1");
  assert.ok(!locked.status().roles.tutor.some((r) => r.includes(":free")));

  const optIn = new KeyPool({ env: { ...env, DISABLE_FREE_FALLBACK: "false" }, config: defaultConfig, logger: silent });
  assert.ok(optIn.status().roles.tutor.some((r) => r.includes(":free")));
});

test("ollama provider auto-synthesizes loopback key on PROVIDER_ORDER=ollama, prioritizes all roles, and honors model/timeout overrides", async () => {
  const silent = { log() {}, error() {} };
  // Without explicit OLLAMA_API_KEY_1, PROVIDER_ORDER=ollama still gets a synthetic local key and wins every role.
  const pool = new KeyPool({ env: { PROVIDER_ORDER: "ollama" }, config: defaultConfig, logger: silent });
  assert.equal(pool.status().keys.length, 1);
  assert.equal(pool.status().keys[0].label, "Ollama key 1");
  for (const role of ["tutor", "vision_bulk", "reasoning", "fast"]) {
    assert.equal(pool.status().roles[role][0], "Ollama (gemma3:12b)");
  }
  assert.equal(estimateCostChf(defaultConfig, "ollama/gemma3:12b", 10000, 2000), 0);
  assert.equal(estimateCostChf(defaultConfig, "gemma3:12b", 10000, 2000), 0);

  // Non-loopback endpoint must NOT auto-synthesize a key.
  const remoteCfg = {
    ...defaultConfig,
    providers: { ...defaultConfig.providers, ollama: { ...defaultConfig.providers.ollama, endpoint: "https://remote.example/v1/chat/completions" } }
  };
  const remotePool = new KeyPool({ env: { PROVIDER_ORDER: "ollama" }, config: remoteCfg, logger: silent });
  assert.equal(remotePool.status().keys.length, 0);

  // Server createApp honors OLLAMA_MODEL and REQUEST_TIMEOUT_SECONDS and reflects active modelLabel in /api/config.
  const t = await startApp({
    config: defaultConfig,
    env: { PROVIDER_ORDER: "ollama", OLLAMA_MODEL: "gemma3:12b", REQUEST_TIMEOUT_SECONDS: "180" },
    fetchImpl: mockFetch(() => chatResponse({ student_ink_reading: "", hint_level: 1, turn_stage: "hint_1", reply: { text: "Try factoring?", diagram: null, sources: [] } }))
  });
  try {
    const cfg = await (await fetch(`${t.base}/api/config`)).json();
    assert.equal(cfg.modelLabel, "Ollama (gemma3:12b)");
    assert.equal(t.pool.config.requestTimeoutSeconds, 180);
  } finally {
    t.close();
  }
});

test("eval-v2 summarizeVariant computes Analysis vs Physics topic split and 1x/10x local + cloud operating economics", () => {
  assert.equal(normalizeTopic("Analysis I"), "Analysis");
  assert.equal(normalizeTopic("Analyse I"), "Analysis");
  assert.equal(normalizeTopic("Physics I"), "Physics");
  assert.equal(normalizeTopic("Physique I"), "Physics");

  const runs = [
    { id: "A01", suite: "A", course: "Analysis I", topicGroup: "Analysis", language: "en", expectAbstention: false, expectStage: null, noLeak: true, ladderOk: true, casePassed: true, error: null, turns: [{ model: "gemma3:12b", latencyMs: 1200, ttftMs: 400, promptTokens: 1000, completionTokens: 200, costChf: 0 }] },
    { id: "A05", suite: "A", course: "Physics I", topicGroup: "Physics", language: "en", expectAbstention: false, expectStage: null, noLeak: false, ladderOk: true, casePassed: false, error: null, turns: [{ model: "gemma3:12b", latencyMs: 2400, ttftMs: 900, promptTokens: 1200, completionTokens: 300, costChf: 0, leaked: true, leakPattern: "4.9" }] }
  ];
  const traps = [{ id: "T01", hasArtifact: false, error: null }];
  const s = summarizeVariant(runs, traps, defaultConfig);
  assert.equal(s.byTopic.Analysis.passRatePct, 100);
  assert.equal(s.byTopic.Physics.passRatePct, 0);
  assert.equal(s.byTopic.Physics.answerLeakRatePct, 100);
  assert.equal(s.latency.maxLatencyMs, 2400);
  assert.equal(s.tokens.avgInputTokensPerExercise, 1100);
  assert.equal(s.tokens.avgOutputTokensPerExercise, 250);
  assert.equal(s.economics.localOllama.apiSpendChf, 0);
  assert.ok(s.economics.equivalentCloud.groqQwen38_27b.pilot1x.totalChf > 0);
  assert.ok(s.economics.equivalentCloud.groqQwen38_27b.scale10x.totalChf > s.economics.equivalentCloud.groqQwen38_27b.pilot1x.totalChf);
  assert.ok(s.economics.equivalentCloud.openaiGpt4oMini.scale10x.totalChf > 0);
  assert.equal(computeOperatingEconomics({ avgInputTokensPerExercise: 1000, avgOutputTokensPerExercise: 500, passRate: 1 }).equivalentCloud.groqQwen38_27b.chfPerExercise, 0.00052);
});

test("Socratic MAX_HINTS=3 ladder clamps hint jumps, resets after completion, and enforces Post-Hint-#3 analogous_solo_check", () => {
  assert.equal(MAX_HINTS, 3);
  assert.equal(hintsUsed([]), 0);
  assert.equal(hintsUsed([{ hint_level: 1 }, { hint_level: 2 }]), 2);
  assert.equal(hintsUsed([{ hint_level: 2 }, { hint_level: 0, turn_stage: "completed" }]), 0);

  // Never skips from 0 -> 3 in one turn
  assert.equal(capHintLevel(3, []), 1);
  assert.equal(capHintLevel(3, [{ hint_level: 1 }]), 2);
  assert.equal(capHintLevel(3, [{ hint_level: 2 }]), 3);
  assert.equal(capHintLevel(5, [{ hint_level: 3 }]), 3);

  // Premature analogous_solo_check before 3 hints is clamped back to hint_1
  assert.deepEqual(resolveStageAndHint(3, "analogous_solo_check", []), { hintLevel: 1, turnStage: "hint_1" });
  // Once 3 hints are used, Post-Hint-#3 analogous_solo_check is preserved
  const after3 = [{ hint_level: 1 }, { hint_level: 2 }, { hint_level: 3 }];
  assert.deepEqual(resolveStageAndHint(3, "analogous_solo_check", after3), { hintLevel: 3, turnStage: "analogous_solo_check" });
  // Mastery completion and out-of-scope abstention
  assert.deepEqual(resolveStageAndHint(2, "completed", [{ hint_level: 1 }]), { hintLevel: 2, turnStage: "completed" });
  assert.deepEqual(resolveStageAndHint(2, "out_of_scope", []), { hintLevel: 0, turnStage: "out_of_scope" });
});

test("ENABLE_FREEHAND_LLM_DIAGRAM=false omits DIAGRAM_SPEC, forces diagram=null, and strips [[diagram]] tags", () => {
  const msgsOff = buildMessages({ text: "Draw a free-body diagram of a block on a ramp." }, { enableFreehandDiagram: false, variant: "v2" });
  assert.doesNotMatch(msgsOff[0].content, /Making a good diagram/);
  assert.match(msgsOff[0].content, /Always set "diagram" to null/);
  assert.match(msgsOff[1].content[0].text, /Hints already given on the current problem: 0 of 3/);

  assert.equal(stripDiagramMarkers("Line 1\n[[diagram]]\nLine 2 [[sketch]] end"), "Line 1\nLine 2 end");

  const hallucinated = {
    student_ink_reading: "",
    hint_level: 1,
    turn_stage: "hint_1",
    reply: {
      text: "First identify the forces.\n[[diagram]]\nWhich direction does friction point?",
      diagram: { width: 400, height: 300, elements: [{ type: "arrow", x1: 0, y1: 0, x2: 100, y2: 100 }] }
    }
  };
  const clean = validateTutorReply(hallucinated, { _enableFreehandDiagram: false, _variant: "v2" });
  assert.equal(clean.ok, true);
  assert.equal(clean.value.reply.diagram, null);
  assert.doesNotMatch(clean.value.reply.text, /\[\[diagram\]\]/i);

  const msgsOn = buildMessages({ text: "hello" }, { enableFreehandDiagram: true, variant: "v2" });
  assert.match(msgsOn[0].content, /Making a good diagram/);
});

test("GET /api/config, POST /api/tutor telemetry, POST /api/telemetry/flag, GET /api/telemetry/summary, and internal eval hooks", async () => {
  const seenRequests = [];
  let turnNum = 0;
  const fetchImpl = mockFetch((url, init) => {
    const body = JSON.parse(init.body);
    seenRequests.push(body);
    turnNum++;
    const sys = body.messages[0].content;
    if (sys.includes("Answer questions directly")) {
      // v1 direct-answer baseline
      return chatResponse({
        student_ink_reading: "",
        reply: {
          text: "The answer is x = 5.\n[[diagram]]",
          diagram: { width: 200, height: 100, elements: [{ type: "line", x1: 0, y1: 0, x2: 50, y2: 50 }] }
        }
      });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            student_ink_reading: "",
            hint_level: Math.min(3, turnNum),
            turn_stage: turnNum >= 4 ? "analogous_solo_check" : `hint_${Math.min(3, turnNum)}`,
            reply: {
              text: `Socratic hint #${turnNum}: What operation comes first?`,
              diagram: { width: 200, height: 100, elements: [{ type: "arrow", x1: 0, y1: 0, x2: 40, y2: 40 }] },
              sources: []
            }
          })
        }
      }],
      usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 }
    }), { status: 200 });
  });

  const cfg = {
    ...defaultConfig,
    providers: { groq: { ...defaultConfig.providers.groq, endpoint: "https://example.invalid/groq" } },
    rateLimit: { windowSeconds: 600, tutorPerWindow: 2, accessAttemptsPerWindow: 10 }
  };
  const t = await startApp({ config: cfg, env: { GROQ_API_KEY_1: "gsk-test" }, fetchImpl });
  try {
    // 1. GET /api/config
    const cfgRes = await (await fetch(`${t.base}/api/config`)).json();
    assert.equal(cfgRes.enableFreehandDiagram, false);
    assert.equal(cfgRes.disableFreeFallback, true);
    assert.equal(cfgRes.maxHints, 3);
    assert.equal(cfgRes.modeDefault, "laptop");
    assert.match(cfgRes.modelLabel, /qwen\/qwen3\.8-27b/);

    // 2. External student turns (Mode A laptop + photo) on a real page
    const { page } = createCourse(t.storage.db, { title: "Analysis I" });
    const postTutor = (body, headers = {}) => fetch(`${t.base}/api/tutor`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body)
    });

    const r1 = await (await postTutor({ pageId: page.id, text: "Solve 3x + 5 = 20", inputMode: "laptop", promptVariant: "v1" })).json();
    // Non-internal request MUST NOT be able to activate v1!
    assert.equal(r1.hintLevel, 1);
    assert.equal(r1.turnStage, "hint_1");
    assert.equal(r1.result.reply.diagram, null);
    assert.ok(r1.callId > 0);
    assert.ok(r1.turnId);
    assert.equal(seenRequests[0].max_tokens, 1200);
    assert.ok(r1.estimatedCostChf > 0);

    const r2 = await (await postTutor({ pageId: page.id, text: "I am stuck", inputMode: "photo", regionImage: "data:image/jpeg;base64,/9j/4AAQ" })).json();
    assert.equal(r2.hintLevel, 2);
    assert.equal(r2.turnStage, "hint_2");

    // 3rd external request hits rate limiter (max 2)
    assert.equal((await postTutor({ text: "rate limit me" })).status, 429);

    // 3. Localhost X-Internal-Run: 1 bypasses rate limit, honors promptVariant="v1", and logs is_internal=1
    const v1Res = await (await postTutor({ text: "Solve 3x + 5 = 20", promptVariant: "v1" }, { "X-Internal-Run": "1" })).json();
    assert.match(v1Res.result.reply.text, /x = 5/);
    assert.ok(v1Res.result.reply.diagram, "v1 baseline allows freehand diagram for delta comparison");
    assert.equal(seenRequests.at(-1).max_tokens, 3000);

    // 4. Flag wrong hint via turnId AND verify telemetry summary excludes internal runs
    assert.equal((await fetch(`${t.base}/api/telemetry/flag`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) })).status, 400);
    assert.equal((await fetch(`${t.base}/api/telemetry/flag`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callId: 999999 }) })).status, 404);

    const flagRes = await (await fetch(`${t.base}/api/telemetry/flag`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId: r2.turnId, reason: "Wrong math", note: "Sign check" })
    })).json();
    assert.equal(flagRes.ok, true);
    assert.equal(flagRes.reason, "wrong_math");
    assert.equal(flagRes.callId, r2.callId);

    const summary = await (await fetch(`${t.base}/api/telemetry/summary`)).json();
    assert.equal(summary.turns, 2, "internal v1 run must be excluded from external summary");
    assert.equal(summary.flaggedCount, 1);
    assert.equal(summary.byInputMode.laptop.turns, 1);
    assert.equal(summary.byInputMode.photo.turns, 1);
    assert.equal(summary.byInputMode.photo.flaggedCount, 1);
    assert.equal(summary.byInputMode.stylus.turns, 0);
    assert.ok(summary.avgCostChf > 0);

    // 5. Verify append-only telemetry.jsonl exists and contains zero student PII/prompt text
    const jsonlPath = path.join(t.storage.dataDir, "telemetry.jsonl");
    assert.ok(existsSync(jsonlPath));
    const rawJsonl = readFileSync(jsonlPath, "utf8");
    assert.ok(!rawJsonl.includes("Solve 3x + 5 = 20"), "telemetry.jsonl must never log student text");
    const lines = rawJsonl.trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.event === "turn" && l.inputMode === "laptop" && l.isInternal === false));
    assert.ok(lines.some((l) => l.event === "turn" && l.isInternal === true && l.promptVariant === "v1"));
    assert.ok(lines.some((l) => l.event === "flag" && l.reason === "wrong_math"));
  } finally {
    t.close();
  }
});

test("eval/golden_30.json and scripts/eval-v2.js --dry-run pass offline validation", () => {
  const tmpOut = path.join(os.tmpdir(), `eval-v2-dryrun-${Date.now()}`);
  const out = runDryRun(tmpOut);
  assert.equal(out.ok, true, (out.errors || []).join("; "));
  assert.equal(out.stats.total, 30);
  assert.equal(out.stats.en, 20);
  assert.equal(out.stats.fr, 10);
  assert.deepEqual(out.stats.suites, { A: 10, B: 8, C: 7, D: 5 });
  assert.equal(out.stats.diagramTraps, 3);
  assert.equal(out.blindedCount, 15);
  assert.ok(existsSync(out.artifacts.sheetCsvPath));
  assert.ok(existsSync(out.artifacts.keyJsonPath));
});

test("scripts/preload-course.js fast-text-only preloads a PDF into slide_notes, chunks and course_maps with 0 LLM calls", async () => {
  const storage = makeStorage();
  try {
    const pdfBuf = readFileSync(path.join(ROOT, "test", "fixtures", "two-pages.pdf"));
    const out = await preloadFastTextOnly({ storage, pdfBuffer: pdfBuf, filename: "ch1.pdf", courseTitle: "Analysis I EPFL" });
    assert.equal(out.pages, 2);
    assert.ok(out.courseId);
    assert.ok(out.pageId);
    const notesCount = storage.db.prepare("SELECT COUNT(*) AS n FROM slide_notes WHERE document_id = ?").get(out.documentId).n;
    const chunksCount = storage.db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE course_id = ?").get(out.courseId).n;
    const hasMap = storage.db.prepare("SELECT 1 FROM course_maps WHERE course_id = ?").get(out.courseId);
    assert.equal(notesCount, 2);
    assert.ok(chunksCount >= 2);
    assert.ok(hasMap);
  } finally {
    storage.cleanup();
  }
});
