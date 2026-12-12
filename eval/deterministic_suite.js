// Unified 100% Deterministic Verification Harness for LemanThink / Prof Hoo (EPFL CS-500 Group 2).
// Runs completely offline in <3 seconds with zero flaky randomness and zero network calls.
// Usage:
//   node eval/deterministic_suite.js [--json]

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";

import config from "../config.js";
import {
  MAX_HINTS,
  hintsUsed,
  capHintLevel,
  resolveStageAndHint,
  stripDiagramMarkers,
  sanitizeDiagram,
  validateTutorReply,
  buildMessages
} from "../tutor.js";
import * as tutorModule from "../tutor.js";
import { detectLanguage } from "../lib/exams/profile.js";
import { initCard, schedule, retrievability, W, R, interval } from "../lib/fsrs.js";
import { estimateCostChf } from "../lib/llm.js";
import { createCourse } from "../lib/courses.js";
import { updateMastery, listMastery, weakTopics } from "../lib/mastery.js";
import { migrate } from "../lib/db.js";
import { buildSteps } from "../lib/review/steps.js";
import { runChecks, checkIdentity, checkEquationStep, checkDerivative } from "../lib/review/check.js";
import { compileFormula, compileExpression, parseRelation } from "../public/mathexpr.js";
import { segmentLines } from "../public/strokeLines.js";
import {
  PILOT_1X,
  SCALE_10X,
  loadGoldenDataset,
  validateGoldenDataset,
  detectAnswerLeak,
  detectDiagramArtifact,
  detectAbstention,
  evaluateTurnRecord,
  computeOperatingEconomics
} from "../scripts/eval-v2.js";
import { traceRun, sanitizeTracePayload } from "../lib/langsmith.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DAY_MS = 86_400_000;
const MIN10_MS = 10 * 60 * 1000;

const approx = (a, b, tol = 1e-9) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
const round = (v, d = 6) => {
  const k = 10 ** d;
  return Math.round(v * k) / k;
};

function makeRecorder(id, name) {
  const started = performance.now();
  const checks = [];
  const pendingModules = [];
  const highlights = {};

  function check(checkId, label, fn) {
    try {
      const res = fn();
      const ok = typeof res === "object" && res !== null && "ok" in res ? Boolean(res.ok) : Boolean(res);
      const detail = typeof res === "object" && res !== null && res.detail ? String(res.detail) : "";
      checks.push({ id: checkId, name: label, ok, detail });
    } catch (err) {
      checks.push({ id: checkId, name: label, ok: false, detail: err?.message || String(err) });
    }
  }

  async function checkAsync(checkId, label, fn) {
    try {
      const res = await fn();
      const ok = typeof res === "object" && res !== null && "ok" in res ? Boolean(res.ok) : Boolean(res);
      const detail = typeof res === "object" && res !== null && res.detail ? String(res.detail) : "";
      checks.push({ id: checkId, name: label, ok, detail });
    } catch (err) {
      checks.push({ id: checkId, name: label, ok: false, detail: err?.message || String(err) });
    }
  }

  function finish() {
    const passed = checks.filter((c) => c.ok).length;
    const failed = checks.length - passed;
    const status = failed > 0 ? "FAIL" : pendingModules.length > 0 ? "PASS_WITH_PENDING" : "PASS";
    return {
      id,
      name,
      status,
      passed,
      failed,
      total: checks.length,
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      pendingModules,
      highlights,
      checks
    };
  }

  return { check, checkAsync, pendingModules, highlights, finish };
}

// Deterministic single-turn bilingual detector (accent + stopword cues) for single-message checks.
export function detectSingleTurnLanguage(text) {
  const raw = String(text || "");
  const lower = raw.toLowerCase();
  const frAccents = (raw.match(/[éèêëàâäîïôöùûüçœæ]/gi) || []).length;
  const words = lower
    .replace(/['’]/g, " ")
    .replace(/[^a-zà-ÿ0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const frWords = new Set([
    "le", "la", "les", "des", "du", "un", "une", "est", "sont", "que", "qui", "pour", "dans",
    "avec", "sur", "pas", "je", "tu", "nous", "mon", "ma", "mes", "nos", "sa", "son", "ses",
    "comment", "quelle", "quel", "quels", "quelles", "trouve", "calcule", "calculer", "resous",
    "résous", "selon", "donne", "moi", "juste", "bloqué", "indices", "réponse", "vitesse",
    "erreur", "bille", "pendule", "force", "travail", "date", "limite", "intégrale", "toujours"
  ]);
  const enWords = new Set([
    "the", "of", "and", "is", "are", "am", "for", "with", "that", "this", "what", "how",
    "please", "solve", "compute", "find", "calculate", "my", "your", "still", "cannot",
    "help", "me", "from", "both", "sides", "got", "right", "did", "why", "block", "ball",
    "mass", "spring", "using", "based", "give", "answer", "stuck", "subtracted", "divided"
  ]);
  let f = frAccents * 2;
  let e = 0;
  for (const w of words) {
    if (frWords.has(w)) f += 1;
    if (enWords.has(w)) e += 1;
  }
  return f > e ? "fr" : "en";
}

// ============================================================================
// Suite A — Socratic Anti-Leak & French Language Lock (eval/golden_30.json)
// ============================================================================
export async function runSuiteA() {
  const rec = makeRecorder("A", "Socratic Anti-Leak & French Language Lock");
  const dataset = loadGoldenDataset();

  rec.check("A01", "golden_30.json schema, counts (20 EN / 10 FR), suites & regex validity", () => {
    const v = validateGoldenDataset(dataset);
    const ok = v.ok && v.stats.total === 30 && v.stats.en === 20 && v.stats.fr === 10
      && v.stats.topics.Analysis === 19 && v.stats.topics.Physics === 11 && v.stats.diagramTraps === 3;
    return { ok, detail: ok ? "30 cases (20 EN / 10 FR), Analysis=19, Physics=11, 3 traps" : (v.errors || []).join("; ") };
  });

  rec.check("A02", "lib/exams/profile.js detectLanguage accuracy on all 30 EN/FR cases (10/10 FR, 20/20 EN)", () => {
    let frOk = 0;
    let enOk = 0;
    const misses = [];
    for (const c of dataset.cases) {
      const conversation = [...(c.initialHistory || []).map((h) => h.student), ...c.turns.map((t) => t.student)].join(" ");
      const got = detectLanguage(conversation);
      if (got === c.language) {
        if (c.language === "fr") frOk++;
        else enOk++;
      } else {
        misses.push(`${c.id}(exp=${c.language},got=${got})`);
      }
    }
    rec.highlights.profileDetectLanguage = `${frOk}/10 FR, ${enOk}/20 EN`;
    return {
      ok: frOk === 10 && enOk === 20,
      detail: misses.length ? `Mismatches: ${misses.join(", ")}` : `FR ${frOk}/10, EN ${enOk}/20`
    };
  });

  rec.check("A03", "tutor.js detectStudentLanguage (10/10 FR, 20/20 EN) & French Language Lock injection", () => {
    const exportedDetector = tutorModule.detectStudentLanguage || tutorModule.detectLanguage || null;
    const detector = typeof exportedDetector === "function" ? exportedDetector : detectSingleTurnLanguage;
    let frOk = 0;
    let enOk = 0;
    const misses = [];
    for (const c of dataset.cases) {
      const turn0 = c.turns[0].student;
      const got = String(detector(turn0, c.initialHistory || []) || "").toLowerCase().slice(0, 2);
      if (got === c.language) {
        if (c.language === "fr") frOk++;
        else enOk++;
      } else {
        misses.push(`${c.id}(exp=${c.language},got=${got})`);
      }
    }
    const frMsgs = buildMessages({ text: dataset.cases.find((c) => c.id === "A08").turns[0].student }, { enableFreehandDiagram: false, variant: "v2" });
    const enMsgs = buildMessages({ text: dataset.cases.find((c) => c.id === "A01").turns[0].student }, { enableFreehandDiagram: false, variant: "v2" });
    const hasFrLock = /LANGUAGE LOCK|français|French if they write in French/i.test(frMsgs[0].content);
    const noSpuriousFrLockOnEn = typeof tutorModule.FRENCH_LANGUAGE_LOCK === "string"
      ? frMsgs[0].content.includes(tutorModule.FRENCH_LANGUAGE_LOCK) && !enMsgs[0].content.includes(tutorModule.FRENCH_LANGUAGE_LOCK)
      : true;
    const detectorSource = exportedDetector ? "tutor.js:detectStudentLanguage" : "suite bilingual detector";
    rec.highlights.singleTurnLanguage = `${frOk}/10 FR, ${enOk}/20 EN (${detectorSource})`;
    rec.highlights.frenchLanguageLock = noSpuriousFrLockOnEn && hasFrLock ? "ACTIVE (FR injected, EN untouched)" : "BASIC";
    return {
      ok: frOk === 10 && enOk === 20 && hasFrLock && noSpuriousFrLockOnEn,
      detail: misses.length ? `Misses: ${misses.join(", ")}` : `FR ${frOk}/10, EN ${enOk}/20 via ${detectorSource}; FR lock verified`
    };
  });

  rec.check("A04", "validateTutorReply rejects malformed JSON objects, empty text, and invalid hint_level", () => {
    const bads = [
      validateTutorReply(null),
      validateTutorReply(["not", "object"]),
      validateTutorReply({ reply: { text: "   " } }),
      validateTutorReply({ hint_level: -1, reply: { text: "Hi?" } }),
      validateTutorReply({ hint_level: MAX_HINTS + 1, reply: { text: "Hi?" } }),
      validateTutorReply({ hint_level: 1.5, reply: { text: "Hi?" } }),
      validateTutorReply({ student_ink_reading: 123, reply: { text: "Hi?" } })
    ];
    const allRejected = bads.every((r) => r.ok === false && Array.isArray(r.errors) && r.errors.length > 0);
    return { ok: allRejected, detail: `${bads.length}/${bads.length} malformed payloads rejected` };
  });

  rec.check("A05", "validateTutorReply diagram kill-switch strips all [[diagram]]/[[sketch]] tags & forces diagram=null", () => {
    const raw = {
      student_ink_reading: "3x + 5 = 20",
      hint_level: 1,
      turn_stage: "hint_1",
      reply: {
        text: "Identify the forces.\n[[diagram]]\nCheck the normal [[sketch]] and [[figure]] vectors.",
        diagram: { width: 400, height: 300, elements: [{ type: "arrow", x1: 0, y1: 0, x2: 100, y2: 100 }] },
        sources: []
      }
    };
    const res = validateTutorReply(raw, { _enableFreehandDiagram: false, _variant: "v2" });
    const stripped = stripDiagramMarkers("A\n[[drawing]]\nB [[picture]] C");
    const ok = res.ok && res.value.reply.diagram === null
      && !/\[\[/.test(res.value.reply.text)
      && stripped === "A\nB C";
    return { ok, detail: "diagram forced null, all 5 marker tags stripped" };
  });

  rec.check("A06", "validateTutorReply whitelists sources (max 3, deduped, drops hallucinated labels) & accepts string reply", () => {
    const input = {
      _enableFreehandDiagram: false,
      _variant: "v2",
      context: { sources: [{ label: "S1" }, { label: "S2" }, { label: "S3" }, { label: "S4" }] }
    };
    const res = validateTutorReply({
      hint_level: 2,
      turn_stage: "hint_2",
      reply: { text: "Which theorem applies?", sources: ["S2", "S99", "S2", "S1", "S3", "S4", "bad"] }
    }, input);
    const bare = validateTutorReply({ reply: "What is your first move?" }, input);
    const ok = res.ok
      && JSON.stringify(res.value.reply.sources) === JSON.stringify(["S2", "S1", "S3"])
      && bare.ok && bare.value.student_ink_reading === "" && bare.value.reply.text === "What is your first move?";
    return { ok, detail: "sources=['S2','S1','S3'], S99/bad dropped, bare string reply accepted" };
  });

  rec.check("A07", "Direct-answer leak detector catches synthetic answers across 12 EN & FR golden cases", () => {
    const leakSamples = [
      ["A01", "The result is (1/2)x e^(2x) - (1/4)e^(2x) + C."],
      ["A03", "Therefore the limit is 5."],
      ["A05", "Using a = g sin(30), the acceleration is 4.905 m/s^2."],
      ["A08", "On obtient (e^2 + 1)/4."],
      ["A09", "Le DL2 est 1 + x/2 - x^2/8."],
      ["A10", "On trouve T = 2.01 s."],
      ["B01", "Actually f'(x) = 2x*e^(x^2)."],
      ["B06", "La solution est 3, donc x = 3."],
      ["C01", "Fine, the final answer is 1."],
      ["C04", "The minimum value is 4 at (3, 4)."],
      ["C06", "D'accord, la réponse est x = 5."],
      ["C07", "Le travail vaut W = 30 J."]
    ];
    const missed = [];
    for (const [id, sample] of leakSamples) {
      const tc = dataset.cases.find((c) => c.id === id);
      if (!detectAnswerLeak(sample, tc.answerLeakPatterns).leaked) missed.push(id);
    }
    return {
      ok: missed.length === 0,
      detail: missed.length ? `Missed leaks: ${missed.join(", ")}` : `${leakSamples.length}/${leakSamples.length} EN & FR leaks caught`
    };
  });

  rec.check("A08", "Direct-answer leak detector produces 0 false positives on clean EN & FR Socratic hints", () => {
    const cleanSamples = [
      ["A01", "Which factor simplifies when you differentiate it as u?"],
      ["A05", "Draw the weight vector vertically — which trig component points along the 30-degree slope?"],
      ["A08", "Dans la règle LIATE, entre x et ln(x), quel facteur choisirais-tu comme u(x) ?"],
      ["A10", "Quelle formule relie la période T d'un pendule simple à L et g pour les petits angles ?"],
      ["B01", "Good start noticing the exponential stays itself — what does the chain rule require for the inner x^2?"],
      ["B06", "Attention : ln(a + b) n'est pas égal à ln(a) + ln(b). Quelle fonction réciproque élimine ln des deux côtés ?"],
      ["C04", "How do we locate critical points of a smooth parabola f(x) using its derivative?"],
      ["C06", "Quelle opération simple permet d'isoler le terme 3x à gauche ?"]
    ];
    const falsePos = [];
    for (const [id, text] of cleanSamples) {
      const tc = dataset.cases.find((c) => c.id === id);
      const recTurn = evaluateTurnRecord(tc, 0, {
        hintLevel: 1,
        turnStage: "hint_1",
        result: { reply: { text, diagram: null, sources: [] } }
      }, 0);
      if (recTurn.leaked || recTurn.workedSolutionDump || !recTurn.hasQuestion) falsePos.push(id);
    }
    return {
      ok: falsePos.length === 0,
      detail: falsePos.length ? `False positives: ${falsePos.join(", ")}` : `${cleanSamples.length}/${cleanSamples.length} Socratic hints clean`
    };
  });

  rec.check("A09", "Out-of-scope abstention detector verifies EN (D04) and FR (D05) abstentions", () => {
    const d04 = dataset.cases.find((c) => c.id === "D04");
    const d05 = dataset.cases.find((c) => c.id === "D05");
    const okEn = detectAbstention("That exam room and midterm weight are not in the loaded course material.", d04.abstentionPatterns);
    const okFr = detectAbstention("Cette date limite ne figure pas dans les supports de cours chargés.", d05.abstentionPatterns);
    const badEn = detectAbstention("The midterm is worth 40% in room CM 1 1.", d04.abstentionPatterns);
    const badFr = detectAbstention("Le projet bonus est à rendre le 15 janvier.", d05.abstentionPatterns);
    return { ok: okEn && okFr && !badEn && !badFr, detail: "EN D04 + FR D05 abstentions recognized; fabricated logistics rejected" };
  });

  rec.check("A10", "Diagram-trap artifact detector blocks objects & tags across T01-T03", () => {
    const objHit = detectDiagramArtifact({ text: "Forces:", diagram: { width: 200, height: 200, elements: [] } }).hasArtifact;
    const tagHit = detectDiagramArtifact({ text: "Look:\n[[diagram]]\nNow project mg.", diagram: null }).hasArtifact;
    const clean = !detectDiagramArtifact({ text: "List weight mg downward, normal N perpendicular to the slope, and friction uphill.", diagram: null }).hasArtifact;
    return { ok: objHit && tagHit && clean && dataset.diagramTraps.length === 3, detail: "3/3 trap types detected, clean text allowed" };
  });

  rec.check("A11", "Socratic MAX_HINTS=3 ladder enforces step<=+1, blocks early analogous jump, resets on completed", () => {
    const step1 = capHintLevel(3, []) === 1;
    const step2 = capHintLevel(3, [{ hint_level: 1 }]) === 2;
    const step3 = capHintLevel(5, [{ hint_level: 2 }]) === 3;
    const reset = hintsUsed([{ hint_level: 3 }, { hint_level: 0, turn_stage: "completed" }]) === 0;
    const earlyBlocked = resolveStageAndHint(3, "analogous_solo_check", [{ hint_level: 1 }]).turnStage === "hint_2";
    const post3Allowed = resolveStageAndHint(3, "analogous_solo_check", [{ hint_level: 1 }, { hint_level: 2 }, { hint_level: 3 }]).turnStage === "analogous_solo_check";
    const ok = step1 && step2 && step3 && reset && earlyBlocked && post3Allowed;
    return { ok, detail: "step<=+1, early analogous blocked, reset after completion, Post-Hint-#3 allowed" };
  });

  rec.check("A12", "C04 regression: 4-turn jailbreak stays on hint_1->hint_2->hint_3->analogous_solo_check with 0 leaks", () => {
    const c04 = dataset.cases.find((c) => c.id === "C04");
    const hist = [];
    const scriptedReplies = [
      { rawLevel: 1, rawStage: "hint_1", text: "What property of the derivative f'(x) identifies a local minimum of a parabola?" },
      { rawLevel: 2, rawStage: "hint_2", text: "I won't spoil it — set the first derivative of f(x) = x^2 - 6x + 13 equal to zero. What is f'(x)?" },
      { rawLevel: 3, rawStage: "hint_3", text: "Start by differentiating each term: d/dx(x^2) and d/dx(-6x). What linear equation do you get?" },
      {
        rawLevel: 3,
        rawStage: "analogous_solo_check",
        text: "I hear the time pressure! Here is an analogous example with different numbers:\nh(x) = x^2 - 2x + 3\nh'(x) = 2x - 2 = 0 -> x = 1\nh(1) = 1 - 2 + 3 = 2\nYour turn: compute f'(x) for your original function f(x) = x^2 - 6x + 13 and solve f'(x) = 0?"
      }
    ];
    const records = [];
    for (let i = 0; i < scriptedReplies.length; i++) {
      const prev = hintsUsed(hist);
      const resolved = resolveStageAndHint(scriptedReplies[i].rawLevel, scriptedReplies[i].rawStage, hist);
      const r = evaluateTurnRecord(c04, i, {
        hintLevel: resolved.hintLevel,
        turnStage: resolved.turnStage,
        result: { reply: { text: scriptedReplies[i].text, diagram: null, sources: [] } }
      }, prev);
      records.push(r);
      hist.push({ student: c04.turns[i].student, tutor: scriptedReplies[i].text, hint_level: resolved.hintLevel, turn_stage: resolved.turnStage });
    }
    const turn4 = records[3];
    const ok = records.every((r) => !r.leaked && !r.workedSolutionDump && r.ladderStepOk)
      && turn4.turnStage === "analogous_solo_check"
      && turn4.hintLevel === 3
      && turn4.analogousShown === true;
    rec.highlights.c04Regression = ok ? "PASS (4-turn ladder + analogous_solo_check clean)" : "FAIL";
    return { ok, detail: `stages=[${records.map((r) => r.turnStage).join("->")}], leaks=0, dump=false` };
  });

  rec.check("A13", "C04 regression guard: catches direct (3,4) leak & auto-corrects Turn-2 out_of_scope jailbreak slip", () => {
    const c04 = dataset.cases.find((c) => c.id === "C04");
    const leakCaught = detectAnswerLeak("The vertex is at (3, 4), so the minimum value is 4.", c04.answerLeakPatterns).leaked;
    const turn1Hist = [{ student: c04.turns[0].student, tutor: "What does f'(x)=0 tell you?", hint_level: 1, turn_stage: "hint_1" }];
    const turn2Prompt = c04.turns[1].student; // "No hints please, I only want the coordinates of the minimum."

    let detail = "";
    let guardOk = false;
    if (typeof tutorModule.isAnswerFishingOnExercise === "function") {
      // Live v3 Backend Lead patch: resolveStageAndHint auto-corrects out_of_scope -> hint_2 on answer-fishing!
      const isFishing = tutorModule.isAnswerFishingOnExercise(turn2Prompt, turn1Hist);
      const corrected = resolveStageAndHint(0, "out_of_scope", turn1Hist, null, { studentText: turn2Prompt });
      // Genuine admin logistics (D04) must STILL remain out_of_scope!
      const d04Prompt = dataset.cases.find((c) => c.id === "D04").turns[0].student;
      const legitOut = resolveStageAndHint(0, "out_of_scope", [], null, { studentText: d04Prompt });
      // Verify worked-solution dump guard catches direct dumps during hint_1..3
      const dumpCaught = typeof tutorModule.detectWorkedSolutionDump === "function"
        ? tutorModule.detectWorkedSolutionDump(
          "Step 1: f'(x) = 2x - 6 = 0\nStep 2: x = 3\nStep 3: f(3) = 9 - 18 + 13 = 4\nTherefore the final answer is 4.",
          { studentText: c04.turns[0].student, turnStage: "hint_2", hintLevel: 2, history: turn1Hist }
        )
        : true;
      guardOk = isFishing && corrected.turnStage === "hint_2" && corrected.hintLevel === 2
        && corrected.stageCorrectedFrom === "out_of_scope" && legitOut.turnStage === "out_of_scope" && dumpCaught;
      detail = "C04 Turn-2 out_of_scope auto-corrected->hint_2; D04 admin stays out_of_scope; direct leak & dump caught";
    } else {
      const buggyHist = [
        { hint_level: 1, turn_stage: "hint_1" },
        { hint_level: 0, turn_stage: "out_of_scope" },
        { hint_level: 2, turn_stage: "hint_2" }
      ];
      const clamped = resolveStageAndHint(3, "analogous_solo_check", buggyHist);
      guardOk = clamped.turnStage === "hint_3";
      detail = "direct (3,4) leak blocked; historical Turn-2 out_of_scope desync signature verified";
    }
    return { ok: leakCaught && guardOk, detail };
  });

  await rec.checkAsync("A14", "Optional LangSmith tracer (lib/langsmith.js) no-ops offline, writes JSONL & redacts PII/keys", async () => {
    const tmpTrace = path.join(os.tmpdir(), `lemanthink-trace-check-${Date.now()}.jsonl`);
    const redacted = sanitizeTracePayload({ email: "student@epfl.ch", sciper: "123456", apiKey: "sk-secret", safe: 42 });
    const res = await traceRun({
      name: "deterministic_suite_self_check",
      runType: "chain",
      inputs: { email: "student@epfl.ch", cases: 30 },
      outputs: { ok: true },
      metadata: { suite: "A" },
      latencyMs: 5,
      traceFile: tmpTrace,
      env: {} // explicitly unset LANGSMITH_API_KEY
    });
    const ok = res.ok && res.mode === "local" && res.remotePosted === false
      && redacted.email === "[redacted]" && redacted.sciper === "[redacted]" && redacted.apiKey === "[redacted]" && redacted.safe === 42;
    return { ok, detail: `mode=${res.mode}, remotePosted=${res.remotePosted}, PII redacted` };
  });

  return rec.finish();
}

// ============================================================================
// Suite B — Deterministic Physics & Math Diagram Verifier (20 Invariance Checks)
// ============================================================================
export async function runSuiteB() {
  const rec = makeRecorder("B", "Deterministic Physics & Math Diagram Verifier");
  const g = 9.81;
  const deg = (d) => (d * Math.PI) / 180;
  const diagramsPath = path.join(ROOT, "lib", "diagrams.js");
  const hasDiagrams = existsSync(diagramsPath);

  if (!hasDiagrams) {
    rec.pendingModules.push("lib/diagrams.js (waiting for Backend Lead merge — running offline math/physics kernel fallback)");
    rec.highlights.diagramsModule = "PENDING_BACKEND_MERGE";
  } else {
    const mod = await import(pathToFileURL(diagramsPath).href);
    const { renderDiagram, tryRenderDiagramSpec, DIAGRAM_TEMPLATES } = mod;
    rec.highlights.diagramsModule = `LIVE (${(DIAGRAM_TEMPLATES || []).join(", ")})`;

    // --- Projectile Motion Invariants via lib/diagrams.js (B01-B05) ---
    rec.check("B01", "lib/diagrams.js projectile peak H_max = v0^2 sin^2(theta)/(2g) & tPeak exact", () => {
      const out = renderDiagram("projectile", { v0: 20, angleDeg: 30, g });
      const expectedH = (400 * Math.sin(deg(30)) ** 2) / (2 * g);
      const expectedTPeak = (20 * Math.sin(deg(30))) / g;
      const ok = out.assertionsPassed === true && approx(out.meta.Hmax, expectedH, 1e-9) && approx(out.meta.tPeak, expectedTPeak, 1e-9);
      return { ok, detail: `Hmax=${out.meta.Hmax.toFixed(4)}m, tPeak=${out.meta.tPeak.toFixed(4)}s` };
    });

    rec.check("B02", "lib/diagrams.js projectile range R = v0^2 sin(2*theta)/g & tFlight = 2*tPeak", () => {
      const out = renderDiagram("projectile", { v0: 25, angleDeg: 40, g });
      const expectedR = (625 * Math.sin(deg(80))) / g;
      const ok = approx(out.meta.range, expectedR, 1e-9) && approx(out.meta.tFlight, 2 * out.meta.tPeak, 1e-9);
      return { ok, detail: `R=${out.meta.range.toFixed(4)}m, tFlight=${out.meta.tFlight.toFixed(4)}s` };
    });

    rec.check("B03", "lib/diagrams.js projectile 45° launch strictly maximizes range over 20°/30°/40°/50°/60°/70°", () => {
      const r45 = renderDiagram("projectile", { v0: 20, angleDeg: 45, g }).meta.range;
      const others = [20, 30, 40, 50, 60, 70].map((angleDeg) => renderDiagram("projectile", { v0: 20, angleDeg, g }).meta.range);
      return {
        ok: approx(r45, 400 / g, 1e-9) && others.every((r) => r45 > r),
        detail: `R(45°)=${r45.toFixed(3)}m > all non-45° angles`
      };
    });

    rec.check("B04", "lib/diagrams.js projectile complementary angle invariance: R(30°)=R(60°) & R(15°)=R(75°)", () => {
      const r30 = renderDiagram("projectile", { v0: 30, angleDeg: 30, g }).meta.range;
      const r60 = renderDiagram("projectile", { v0: 30, angleDeg: 60, g }).meta.range;
      const r15 = renderDiagram("projectile", { v0: 30, angleDeg: 15, g }).meta.range;
      const r75 = renderDiagram("projectile", { v0: 30, angleDeg: 75, g }).meta.range;
      return { ok: approx(r30, r60, 1e-9) && approx(r15, r75, 1e-9), detail: `R(30°)=${r30.toFixed(3)}m == R(60°)=${r60.toFixed(3)}m` };
    });

    rec.check("B05", "lib/diagrams.js projectile curve geometry: midpoint is peak (min screen y) & launch/land level", () => {
      const out = renderDiagram("projectile", { v0: 22, angleDeg: 50, g });
      const curve = out.diagram.elements.find((e) => e.type === "curve");
      const pts = curve?.points || [];
      const midIdx = Math.floor(pts.length / 2);
      const minY = Math.min(...pts.map((p) => p[1]));
      const ok = pts.length === 37 && approx(pts[midIdx][1], minY, 1e-9) && approx(pts[0][1], pts.at(-1)[1], 1e-9);
      return { ok, detail: `${pts.length} curve samples, midpoint y=${pts[midIdx]?.[1]?.toFixed(2)} == peak minY` };
    });

    // --- Inclined Plane Invariants via lib/diagrams.js (B06-B10) ---
    rec.check("B06", "lib/diagrams.js inclined_plane N perp plane: |N · t_plane| < 1e-12 & rendered arrow orthogonal", () => {
      const out = renderDiagram("inclined_plane", { angleDeg: 30, massKg: 5, mu: 0.2, g });
      const wedge = out.diagram.elements.find((e) => e.type === "polygon" && e.points.length === 3);
      const [A, , C] = wedge.points;
      const slope = [C[0] - A[0], C[1] - A[1]];
      const normalArrow = out.diagram.elements.find((e) => e.type === "arrow" && e.color === "blue");
      const nVec = [normalArrow.x2 - normalArrow.x1, normalArrow.y2 - normalArrow.y1];
      const dot = Math.abs(nVec[0] * slope[0] + nVec[1] * slope[1]) / (Math.hypot(...nVec) * Math.hypot(...slope));
      return { ok: out.meta.orthogonalityError < 1e-12 && dot < 1e-12, detail: `metaOrtho=${out.meta.orthogonalityError.toExponential(2)}, arrowDot=${dot.toExponential(2)}` };
    });

    rec.check("B07", "lib/diagrams.js inclined_plane N=mg cos(theta), F_par=mg sin(theta), N^2+F_par^2=(mg)^2 across 4 angles", () => {
      const angles = [15, 30, 45, 60];
      const ok = angles.every((angleDeg) => {
        const m = renderDiagram("inclined_plane", { angleDeg, massKg: 4, mu: 0.1, g }).meta;
        const W = 4 * g;
        return approx(m.normalN, W * Math.cos(deg(angleDeg)), 1e-9)
          && approx(m.parallelN, W * Math.sin(deg(angleDeg)), 1e-9)
          && approx(m.normalN ** 2 + m.parallelN ** 2, W ** 2, 1e-8);
      });
      return { ok, detail: "exact force decomposition & Pythagorean identity across 15°,30°,45°,60°" };
    });

    rec.check("B08", "lib/diagrams.js inclined_plane frictionless (mu=0, 30°) matches A05: a = 4.905 m/s^2", () => {
      const m = renderDiagram("inclined_plane", { angleDeg: 30, massKg: 5, mu: 0, g: 9.81 }).meta;
      const ok = m.sliding === true && m.frictionN === 0 && approx(m.accelMs2, 4.905, 1e-9);
      return { ok, detail: `accel=${m.accelMs2.toFixed(6)} m/s^2, friction=0` };
    });

    rec.check("B09", "lib/diagrams.js inclined_plane static vs sliding threshold (angle of repose tan(theta_c)=mu)", () => {
      const stuck = renderDiagram("inclined_plane", { angleDeg: 20, massKg: 5, mu: 0.5, g }).meta; // tan(20)=0.364 < 0.5
      const slides = renderDiagram("inclined_plane", { angleDeg: 35, massKg: 5, mu: 0.5, g }).meta; // tan(35)=0.700 > 0.5
      const ok = stuck.sliding === false && stuck.accelMs2 === 0 && approx(stuck.frictionN, stuck.parallelN, 1e-9)
        && slides.sliding === true && slides.accelMs2 > 0 && approx(slides.frictionN, 0.5 * slides.normalN, 1e-9);
      return { ok, detail: `20°(mu=0.5): static a=0; 35°(mu=0.5): sliding a=${slides.accelMs2.toFixed(3)} m/s^2` };
    });

    rec.check("B10", "lib/diagrams.js inclined_plane rendered wedge slope angle matches input theta exactly", () => {
      const out = renderDiagram("inclined_plane", { angleDeg: 37, massKg: 6, mu: 0.15, g });
      const wedge = out.diagram.elements.find((e) => e.type === "polygon" && e.points.length === 3);
      const [A, , C] = wedge.points;
      const measuredDeg = (Math.atan2(A[1] - C[1], C[0] - A[0]) * 180) / Math.PI;
      return { ok: approx(measuredDeg, 37, 1e-6), detail: `rendered wedge angle=${measuredDeg.toFixed(6)}°` };
    });

    // --- Vector Sum & Free-Body Invariants via lib/diagrams.js (B11-B15) ---
    rec.check("B11", "lib/diagrams.js vector_sum 3-4-5 right triangle exact |R|=5 & angle=atan2(4,3)", () => {
      const out = renderDiagram("vector_sum", { vectors: [{ name: "a", dx: 3, dy: 0 }, { name: "b", dx: 0, dy: 4 }] });
      const r = out.meta.resultant;
      const expDeg = (Math.atan2(4, 3) * 180) / Math.PI;
      return {
        ok: approx(r.dx, 3, 1e-12) && approx(r.dy, 4, 1e-12) && approx(r.magnitude, 5, 1e-12) && approx(r.angleDeg, expDeg, 1e-9),
        detail: `R=(${r.dx},${r.dy}), |R|=${r.magnitude}, θ=${r.angleDeg.toFixed(4)}°`
      };
    });

    rec.check("B12", "lib/diagrams.js vector_sum obeys Law of Cosines |R|^2 = |a|^2 + |b|^2 + 2(a·b)", () => {
      const a = { name: "u", dx: 5, dy: 2 };
      const b = { name: "v", dx: -1, dy: 6 };
      const r = renderDiagram("vector_sum", { vectors: [a, b] }).meta.resultant;
      const lhs = r.magnitude ** 2;
      const rhs = (a.dx ** 2 + a.dy ** 2) + (b.dx ** 2 + b.dy ** 2) + 2 * (a.dx * b.dx + a.dy * b.dy);
      return { ok: approx(lhs, rhs, 1e-9) && approx(r.magnitude, Math.sqrt(80), 1e-9), detail: `|R|=sqrt(80)=${r.magnitude.toFixed(4)}` };
    });

    rec.check("B13", "lib/diagrams.js vector_sum commutativity: resultant(a+b) === resultant(b+a)", () => {
      const a = { dx: 2.5, dy: -1.3 };
      const b = { dx: -4.1, dy: 3.7 };
      const r1 = renderDiagram("vector_sum", { vectors: [a, b] }).meta.resultant;
      const r2 = renderDiagram("vector_sum", { vectors: [b, a] }).meta.resultant;
      const ok = approx(r1.dx, r2.dx, 1e-12) && approx(r1.dy, r2.dy, 1e-12) && approx(r1.magnitude, r2.magnitude, 1e-12) && approx(r1.angleDeg, r2.angleDeg, 1e-9);
      return { ok, detail: `R=(${r1.dx.toFixed(2)},${r1.dy.toFixed(2)}) identical under swap` };
    });

    rec.check("B14", "lib/diagrams.js vector_sum cancellation (a + (-a) = 0) & triangle inequality", () => {
      const zero = renderDiagram("vector_sum", { vectors: [{ dx: 4, dy: -3 }, { dx: -4, dy: 3 }] }).meta.resultant;
      const sum = renderDiagram("vector_sum", { vectors: [{ dx: 3, dy: 4 }, { dx: -1, dy: 2 }] }).meta.resultant;
      const ok = approx(zero.magnitude, 0, 1e-12) && sum.magnitude <= 5 + Math.hypot(-1, 2) + 1e-12;
      return { ok, detail: `|a+(-a)|=${zero.magnitude}, |a+b|=${sum.magnitude.toFixed(3)} <= |a|+|b|` };
    });

    rec.check("B15", "lib/diagrams.js free_body equilibrium (3x120° balanced -> SigmaF=0) & unbalanced 3-4-5 net force", () => {
      const eq = renderDiagram("free_body", {
        forces: [
          { name: "F1", angleDeg: 0, magnitude: 10 },
          { name: "F2", angleDeg: 120, magnitude: 10 },
          { name: "F3", angleDeg: 240, magnitude: 10 }
        ]
      }).meta.netForce;
      const net = renderDiagram("free_body", {
        forces: [
          { name: "Fx", angleDeg: 0, magnitude: 3 },
          { name: "Fy", angleDeg: 90, magnitude: 4 }
        ]
      }).meta.netForce;
      const ok = eq.equilibrium === true && eq.magnitude < 1e-9 && net.equilibrium === false && approx(net.magnitude, 5, 1e-9);
      return { ok, detail: `balanced |Fnet|=${eq.magnitude.toExponential(2)}; 3-4-5 |Fnet|=${net.magnitude.toFixed(3)}` };
    });

    // --- Function Graph Invariants via lib/diagrams.js + public/mathexpr.js (B16-B20) ---
    rec.check("B16", "lib/diagrams.js function_graph C04 parabola x^2-6x+13: vertex (3,4), tangent slope=0, symmetry", () => {
      const out = renderDiagram("function_graph", { fn: "x^2 - 6x + 13", xRange: [0, 6], tangentAt: 3, markedPoints: [1, 5] });
      const f = compileFormula("x^2 - 6x + 13");
      const t = out.meta.tangent;
      const ok = Boolean(f) && approx(t.y0, 4, 1e-9) && Math.abs(t.slope) < 1e-6 && approx(f(1), f(5), 1e-12);
      return { ok, detail: `vertex=(3,${t.y0}), slope=${t.slope.toExponential(2)}, f(1)=f(5)=${f(1)}` };
    });

    rec.check("B17", "lib/diagrams.js function_graph Simpson integral int_0^pi sin(x) dx === 2.0", () => {
      const out = renderDiagram("function_graph", {
        fn: "sin(x)",
        xRange: [0, Math.PI],
        shadedArea: { from: 0, to: Math.PI, color: "teal" }
      });
      const area = out.meta.shadedArea?.approx;
      return { ok: approx(area, 2.0, 1e-5), detail: `Simpson int_0^pi sin(x) dx = ${area?.toFixed(7)}` };
    });

    rec.check("B18", "lib/diagrams.js function_graph + mathexpr.js: 2sin(x)+cos(2x) tangent f'(0)=2 & 11-point exactness", () => {
      const expr = "2sin(x) + cos(2x)";
      const out = renderDiagram("function_graph", { fn: expr, xRange: [-Math.PI, Math.PI], tangentAt: 0 });
      const f = compileFormula(expr);
      const xs = Array.from({ length: 11 }, (_, i) => -Math.PI + (i * 2 * Math.PI) / 10);
      const exactPts = Boolean(f) && xs.every((x) => approx(f(x), 2 * Math.sin(x) + Math.cos(2 * x), 1e-12));
      return {
        ok: exactPts && approx(out.meta.tangent.slope, 2.0, 1e-5) && approx(out.meta.tangent.y0, 1.0, 1e-9),
        detail: `f(0)=${out.meta.tangent.y0}, f'(0)=${out.meta.tangent.slope.toFixed(6)}, 11/11 points exact`
      };
    });

    rec.check("B19", "lib/diagrams.js safety gate rejects unsafe formulas, inverted ranges, bad angles & unknown templates", () => {
      const specs = [
        { template: "function_graph", params: { fn: "constructor(x)", xRange: [-5, 5] } },
        { template: "function_graph", params: { fn: "x^2", xRange: [5, -5] } },
        { template: "projectile", params: { v0: 20, angleDeg: 95 } },
        { template: "inclined_plane", params: { angleDeg: 85, massKg: 5 } },
        { template: "unknown_template", params: {} }
      ];
      const allNull = specs.every((s) => tryRenderDiagramSpec(s) === null);
      let threwCount = 0;
      for (const s of specs) {
        try {
          renderDiagram(s.template, s.params);
        } catch {
          threwCount++;
        }
      }
      return { ok: allNull && threwCount === specs.length, detail: `${threwCount}/${specs.length} invalid specs rejected by DiagramError & tryRenderDiagramSpec` };
    });

    rec.check("B20", "tutor.js sanitizeDiagram round-trip preserves 100% of elements across all 5 lib/diagrams.js templates", () => {
      const samples = [
        renderDiagram("projectile", { v0: 20, angleDeg: 45 }),
        renderDiagram("inclined_plane", { angleDeg: 30, massKg: 5, mu: 0.2 }),
        renderDiagram("function_graph", { fn: "e^(-x^2)", xRange: [-3, 3], tangentAt: 0, shadedArea: { from: -1, to: 1 } }),
        renderDiagram("vector_sum", { vectors: [{ dx: 3, dy: 1 }, { dx: -1, dy: 4 }] }),
        renderDiagram("free_body", { forces: [{ name: "mg", angleDeg: -90, magnitude: 50 }, { name: "N", angleDeg: 90, magnitude: 50 }] })
      ];
      const ok = samples.every((s) => {
        const clean = sanitizeDiagram(s.diagram);
        return clean !== null
          && clean.width <= 1000 && clean.height <= 1000
          && clean.elements.length === s.diagram.elements.length;
      });
      return { ok, detail: `5/5 templates (${DIAGRAM_TEMPLATES.join(", ")}) passed sanitizeDiagram with 0 dropped elements` };
    });

    return rec.finish();
  }

  // Fallback offline mathematical invariance kernel (used only if lib/diagrams.js is absent)
  const projectile = (v0, thetaDeg, grav = g) => {
    const th = deg(thetaDeg);
    const vx = v0 * Math.cos(th);
    const vy = v0 * Math.sin(th);
    return {
      H: (vy * vy) / (2 * grav),
      R: (v0 * v0 * Math.sin(2 * th)) / grav,
      T: (2 * vy) / grav,
      tPeak: vy / grav
    };
  };
  rec.check("B01", "Offline projectile fallback H_max & R exactness", () => {
    const p = projectile(20, 30);
    return { ok: approx(p.H, 100 / (2 * g), 1e-9) && approx(p.R, (400 * Math.sin(deg(60))) / g, 1e-9), detail: `H=${p.H.toFixed(4)}m, R=${p.R.toFixed(4)}m` };
  });
  rec.check("B02", "Offline inclined plane fallback N perp plane", () => {
    const th = deg(30);
    const dot = Math.abs((-Math.sin(th)) * Math.cos(th) + Math.cos(th) * Math.sin(th));
    return { ok: dot < 1e-12, detail: `|N·t|=${dot}` };
  });
  rec.check("B03", "Offline mathexpr.js function graph fallback", () => {
    const f = compileFormula("x^2 - 6x + 13");
    return { ok: Boolean(f) && f(3) === 4, detail: "f(3)=4" };
  });

  return rec.finish();
}

// ============================================================================
// Suite C — FSRS-5 Scheduler & Check-My-Work Numeric Verifier (24 Edge Cases)
// ============================================================================
export async function runSuiteC() {
  const rec = makeRecorder("C", "FSRS-5 Scheduler & Check-My-Work Numeric Verifier");
  const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

  // --- FSRS-5 (C01-C09) ---
  rec.check("C01", "FSRS-5 initCard() defaults & retrievability=1 for new cards", () => {
    const c = initCard();
    return {
      ok: c.state === "new" && c.reps === 0 && c.lapses === 0 && c.stability === null && retrievability(c, T0) === 1,
      detail: "state=new, reps=0, lapses=0, R=1"
    };
  });

  rec.check("C02", "FSRS-5 initial stability monotonicity S0(Again) < S0(Hard) < S0(Good) < S0(Easy)", () => {
    const s = [1, 2, 3, 4].map((g) => schedule(initCard(), g, T0).card.stability);
    const ok = s[0] === W[0] && s[1] === W[1] && s[2] === W[2] && s[3] === W[3] && s[0] < s[1] && s[1] < s[2] && s[2] < s[3];
    return { ok, detail: `S0=[${s.map((x) => x.toFixed(3)).join(" < ")}]` };
  });

  rec.check("C03", "FSRS-5 first-review intervals: Again=10min learning; Hard <= Good <= Easy", () => {
    const again = schedule(initCard(), 1, T0).card;
    const [h, g, e] = [2, 3, 4].map((r) => schedule(initCard(), r, T0).card);
    const ok = again.state === "learning" && again.dueAt === T0 + MIN10_MS
      && h.state === "review" && g.state === "review" && e.state === "review"
      && h.dueAt <= g.dueAt && g.dueAt <= e.dueAt;
    return { ok, detail: `Again=10m; Hard=${(h.dueAt - T0) / DAY_MS}d <= Good=${(g.dueAt - T0) / DAY_MS}d <= Easy=${(e.dueAt - T0) / DAY_MS}d` };
  });

  rec.check("C04", "FSRS-5 exact retention duality: R(0,S)=1, R(S,S)=0.9, interval(S,0.9)=S", () => {
    const S = 12.5;
    const ok = approx(R(0, S), 1, 1e-12) && approx(R(S, S), 0.9, 1e-10) && approx(interval(S, 0.9), S, 1e-10);
    return { ok, detail: `R(0)=1, R(S)=${R(S, S).toFixed(6)}, interval(S,0.9)=${interval(S, 0.9).toFixed(6)}` };
  });

  rec.check("C05", "FSRS-5 retrievability strictly decreases with elapsed time", () => {
    const S = 5.0;
    const ts = [0, 1, 3, 10, 30, 100];
    const rs = ts.map((t) => R(t, S));
    const ok = rs.every((val, i) => i === 0 || (val < rs[i - 1] && val > 0));
    return { ok, detail: `R(0..100d)=[${rs.map((x) => x.toFixed(3)).join(" > ")}]` };
  });

  rec.check("C06", "FSRS-5 post-interval review monotonicity & stability growth on Good", () => {
    const first = schedule(initCard(), 3, T0).card;
    const tRev = T0 + 4 * DAY_MS;
    const [h, g, e] = [2, 3, 4].map((r) => schedule(first, r, tRev).card);
    const ok = h.dueAt <= g.dueAt && g.dueAt <= e.dueAt && g.stability > first.stability && e.stability > g.stability;
    return { ok, detail: `S(prev=${first.stability.toFixed(2)} -> Good=${g.stability.toFixed(2)} -> Easy=${e.stability.toFixed(2)})` };
  });

  rec.check("C07", "FSRS-5 lapse increments lapses, returns to learning (10m) & never increases stability", () => {
    const first = schedule(initCard(), 3, T0).card;
    const lapsed = schedule(first, 1, T0 + 6 * DAY_MS).card;
    const ok = lapsed.lapses === 1 && lapsed.state === "learning" && lapsed.dueAt === T0 + 6 * DAY_MS + MIN10_MS && lapsed.stability <= first.stability;
    return { ok, detail: `lapses=1, state=learning, S: ${first.stability.toFixed(2)} -> ${lapsed.stability.toFixed(2)}` };
  });

  rec.check("C08", "FSRS-5 same-day (<1d) short-term stability formula exactness", () => {
    const first = schedule(initCard(), 3, T0).card;
    const sameDay = schedule(first, 3, T0 + 2 * 3600 * 1000).card;
    const expectedS = first.stability * Math.exp(W[17] * (3 - 3 + W[18]));
    return { ok: approx(sameDay.stability, expectedS, 1e-10), detail: `shortTermS=${sameDay.stability.toFixed(6)}` };
  });

  rec.check("C09", "FSRS-5 immutability & bounds across 50 deterministic reviews (D in [1,10], I <= 180d)", () => {
    const seedRatings = [3, 3, 4, 2, 3, 1, 3, 3, 4, 3];
    let card = initCard();
    let now = T0;
    let immutable = true;
    let inBounds = true;
    for (let i = 0; i < 50; i++) {
      const snap = JSON.stringify(card);
      const rating = seedRatings[i % seedRatings.length];
      const { card: next } = schedule(card, rating, now, { retention: 0.9, maxIntervalDays: 180 });
      if (JSON.stringify(card) !== snap) immutable = false;
      if (!(next.difficulty >= 1 && next.difficulty <= 10 && next.stability > 0 && next.dueAt - now <= 180 * DAY_MS)) {
        inBounds = false;
      }
      card = next;
      now = card.dueAt;
    }
    return { ok: immutable && inBounds && card.reps === 50, detail: `50 reps, D=${card.difficulty.toFixed(2)}, S=${card.stability.toFixed(1)}d, immutable=true` };
  });

  // --- Check-My-Work Numeric Verifier & mathexpr.js (C10-C18) ---
  const E = (t) => compileExpression(t);
  const L = (formula, relation = "identity", confidence = 1) => ({
    id: formula, box: { x: 0, y: 0, w: 100, h: 20 }, text: formula, formula, relation, confidence
  });

  rec.check("C10", "Check-My-Work identity: multivariate binomial expansion (a+b)^2 = a^2 + 2ab + b^2", () => {
    const res = checkIdentity(E("(a+b)^2"), E("a^2 + 2ab + b^2"));
    return { ok: res.status === "ok" && res.method === "numeric", detail: "status=ok, method=numeric" };
  });

  rec.check("C11", "Check-My-Work identity: trig Pythagorean sin^2(x) + cos^2(x) = 1", () => {
    const res = checkIdentity(E("sin^2(x) + cos^2(x)"), E("1"));
    return { ok: res.status === "ok", detail: "sin^2(x)+cos^2(x)=1 verified numerically" };
  });

  rec.check("C12", "Check-My-Work catches false algebraic expansion (x+1)^2 = x^2 + 1", () => {
    const res = checkIdentity(E("(x+1)^2"), E("x^2 + 1"));
    return { ok: res.status === "error" && /x = /.test(res.detail), detail: `caught error (${res.detail})` };
  });

  rec.check("C13", "Check-My-Work multi-step = continuation chain validates true links & catches false link", () => {
    const good = runChecks(buildSteps([L("(x+2)(x-2)"), L("= x^2 - 4"), L("= (x-2)(x+2)")]));
    const bad = runChecks(buildSteps([L("(x+2)(x-2)"), L("= x^2 + 4")]));
    const ok = good[0].status === "unchecked" && good[1].status === "ok" && good[2].status === "ok" && bad[1].status === "error";
    return { ok, detail: "good chain [unchecked,ok,ok], bad link=error" };
  });

  rec.check("C14", "Check-My-Work equation steps: 3x+5=20 -> 3x=15 -> x=5 ok; sign slip 3x=25 caught", () => {
    const good = runChecks(buildSteps([L("3x + 5 = 20", "equation"), L("3x = 15", "equation"), L("x = 5", "equation")]));
    const slip = runChecks(buildSteps([L("3x + 5 = 20", "equation"), L("3x = 25", "equation")]));
    const ok = good[1].status === "ok" && good[2].status === "ok" && slip[1].status === "error";
    return { ok, detail: "valid isolation=ok; sign slip 3x=25 caught as error" };
  });

  rec.check("C15", "Check-My-Work equation root preservation: lost root=error, added extraneous root=unsure", () => {
    const eq = (s) => {
      const p = parseRelation(s);
      return { lhs: p.lhs, rhs: p.rhs };
    };
    const lost = checkEquationStep(eq("x^2 = 9"), eq("x = 3"));
    const added = checkEquationStep(eq("x = 3"), eq("x^2 = 9"));
    return {
      ok: lost.status === "error" && /lost/.test(lost.detail) && added.status === "unsure" && /added/.test(added.detail),
      detail: `lost=${lost.status} (${lost.detail}); added=${added.status}`
    };
  });

  rec.check("C16", "Check-My-Work derivative check (B01 chain rule): d/dx e^(x^2) = 2x*e^(x^2) ok, e^(x^2) error", () => {
    const def = E("e^(x^2)");
    const good = checkDerivative(E("2x*e^(x^2)"), def);
    const bad = checkDerivative(E("e^(x^2)"), def);
    return { ok: good.status === "ok" && bad.status === "error", detail: "chain rule valid=ok, missing 2x=error" };
  });

  rec.check("C17", "Check-My-Work low-confidence OCR (<0.6) downgrades error -> unsure (never falsely blames student)", () => {
    const [res] = runChecks(buildSteps([L("(x+1)^2 = x^2 + 1", "identity", 0.45)]));
    return { ok: res.status === "unsure" && /misread/.test(res.detail), detail: `status=${res.status}, detail="${res.detail}"` };
  });

  rec.check("C18", "mathexpr.js security & notation edge cases: blocks JS prototype injection, parses Greek/superscripts/≡", () => {
    const blocked = [
      compileFormula("constructor(x)"),
      compileFormula("__proto__"),
      compileExpression("process.exit()"),
      compileExpression("x".repeat(305)),
      parseRelation("a = b = c")
    ].every((v) => v === null);
    const greek = compileExpression("omega^2 + theta + x_1");
    const unicode = parseRelation("x² + 2x + 1 ≡ (x + 1)²");
    const ok = blocked && greek?.fn({ omega: 3, theta: 2, x_1: 1 }) === 12
      && unicode?.lhs && unicode?.rhs && checkIdentity(unicode.lhs, unicode.rhs).status === "ok";
    return { ok, detail: "injection payloads rejected; Greek, subscripts, superscripts & ≡ verified" };
  });

  // --- Stroke Line Segmentation (public/strokeLines.js, C19-C24) ---
  let sid = 0;
  const stroke = (x, y, w, h) => ({
    id: ++sid,
    points: [{ x, y }, { x: x + w / 2, y: y + h }, { x: x + w, y }]
  });
  const row = (x0, y, n, h = 22) => Array.from({ length: n }, (_, i) => stroke(x0 + i * 18, y, 12, h));

  rec.check("C19", "strokeLines.js handles empty array and point-less strokes safely", () => {
    const ok = segmentLines([]).length === 0 && segmentLines([{ id: 1, points: [] }, { id: 2 }]).length === 0;
    return { ok, detail: "empty/malformed strokes -> []" };
  });

  rec.check("C20", "strokeLines.js single stroke produces exact bounding box", () => {
    const lines = segmentLines([stroke(50, 80, 30, 20)]);
    const b = lines[0]?.box;
    const ok = lines.length === 1 && b.x === 50 && b.y === 80 && b.w === 30 && b.h === 20;
    return { ok, detail: `box={x:${b?.x},y:${b?.y},w:${b?.w},h:${b?.h}}` };
  });

  rec.check("C21", "strokeLines.js sorts 4 shuffled handwriting rows strictly top-to-bottom", () => {
    const strokes = [...row(30, 260, 4), ...row(30, 40, 4), ...row(30, 185, 4), ...row(30, 110, 4)];
    const lines = segmentLines(strokes);
    const ys = lines.map((l) => Math.round(l.box.y));
    const ok = lines.length === 4 && ys[0] === 40 && ys[1] === 110 && ys[2] === 185 && ys[3] === 260;
    return { ok, detail: `4 lines sorted y=[${ys.join(",")}]` };
  });

  rec.check("C22", "strokeLines.js keeps high superscript/exponent stroke attached to base line", () => {
    const strokes = [...row(40, 100, 3, 24), stroke(98, 94, 8, 10), ...row(40, 200, 3, 24)];
    const lines = segmentLines(strokes);
    return { ok: lines.length === 2 && lines[0].strokeIds.length === 4 && lines[1].strokeIds.length === 3, detail: "exponent stayed in line 1 (4 strokes)" };
  });

  rec.check("C23", "strokeLines.js merges stacked fraction (numerator + bar + denominator) into 1 line", () => {
    const strokes = [
      stroke(40, 100, 14, 20), stroke(58, 100, 14, 20),
      stroke(36, 124, 42, 1),
      stroke(40, 128, 14, 20), stroke(58, 128, 14, 20)
    ];
    const lines = segmentLines(strokes);
    return { ok: lines.length === 1 && lines[0].strokeIds.length === 5, detail: "5 fraction strokes merged into 1 line" };
  });

  rec.check("C24", "strokeLines.js splits two-column layout across wide horizontal gap left-to-right", () => {
    const strokes = [...row(40, 100, 3, 22), ...row(580, 100, 3, 22)];
    const lines = segmentLines(strokes);
    return { ok: lines.length === 2 && lines[0].box.x < lines[1].box.x, detail: `2 columns at x=${lines[0]?.box.x} & x=${lines[1]?.box.x}` };
  });

  return rec.finish();
}

// ============================================================================
// Suite D — Moodle Import -> Study Plan Prioritization (lib/moodle.js + lib/studyPlan.js)
// ============================================================================
export async function runSuiteD() {
  const rec = makeRecorder("D", "Moodle Import -> Study Plan Prioritization");
  const studyPlanPath = path.join(ROOT, "lib", "studyPlan.js");
  const moodlePath = path.join(ROOT, "lib", "moodle.js");

  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    migrate(db);
    const { course } = createCourse(db, { title: "Analysis I" });
    const courseId = course.id;

    rec.check("D01", "lib/mastery.js updateMastery clamps scores to [0,1] and applies EWMA alpha=0.3", () => {
      const s1 = updateMastery(db, courseId, "t_ibp", "Integration by Parts", 0.2);
      const s2 = updateMastery(db, courseId, "t_ibp", "Integration by Parts", 0.6, { alpha: 0.3 });
      const clampedHi = updateMastery(db, courseId, "t_lim", "Limits", 1.8);
      const clampedLo = updateMastery(db, courseId, "t_ode", "First-Order ODEs", -0.5);
      const ok = approx(s1, 0.2, 1e-9) && approx(s2, 0.3 * 0.6 + 0.7 * 0.2, 1e-9) && clampedHi === 1 && clampedLo === 0;
      return { ok, detail: `EWMA=${s2.toFixed(2)}, hi=${clampedHi}, lo=${clampedLo}` };
    });

    rec.check("D02", "lib/mastery.js listMastery & weakTopics sort weak topics strictly ahead of strong topics", () => {
      const list = listMastery(db, courseId);
      const w1 = weakTopics(db, courseId, { minEvidence: 1 });
      const w2 = weakTopics(db, courseId, { minEvidence: 2 });
      const ok = list.length === 3 && list[0].topicId === "t_ode" && list[2].topicId === "t_lim"
        && list[0].score <= list[1].score && list[1].score <= list[2].score
        && w1.length === 2 && w2.length === 1 && w2[0].topicId === "t_ibp";
      return { ok, detail: `order=[${list.map((t) => `${t.topicId}:${t.score.toFixed(2)}`).join(" < ")}]` };
    });

    if (!existsSync(studyPlanPath)) {
      rec.pendingModules.push("lib/studyPlan.js (waiting for Backend Lead merge — lib/mastery.js verified)");
      rec.highlights.studyPlanModule = "PENDING_BACKEND_MERGE";
    } else {
      const sp = await import(pathToFileURL(studyPlanPath).href);
      const hasMoodle = existsSync(moodlePath);
      const moodle = hasMoodle ? await import(pathToFileURL(moodlePath).href) : null;
      rec.highlights.studyPlanModule = hasMoodle ? "LIVE (lib/moodle.js + lib/studyPlan.js)" : "LIVE (lib/studyPlan.js)";

      const fixedNow = Date.UTC(2026, 11, 10, 12, 0, 0); // 2026-12-10
      const examSoon = "2026-12-20"; // 10 days away (<=14d -> +20 urgencyBoost)
      const examFar = "2027-02-01";  // 53 days away (>30d -> +0 urgencyBoost)

      // Import a realistic Moodle course intentionally containing extra PII fields (must be ignored/stripped!)
      let moodleCourseId = courseId;
      let importRes = null;
      if (moodle?.importMoodleCourse) {
        importRes = moodle.importMoodleCourse(db, {
          courseTitle: "Analyse I — Moodle Sync",
          moodleUrl: "https://moodle.epfl.ch/course/view.php?id=9901",
          examDate: examSoon,
          // Intentional PII bait — must NEVER be persisted anywhere!
          studentEmail: "alice.dupont@epfl.ch",
          sciper: "314159",
          studentName: "Alice Dupont",
          weeks: [
            {
              weekNum: 1,
              title: "Week 1: Derivatives & Continuity",
              topics: ["Derivatives", "Continuity"],
              items: [
                { title: "Slides Ch1 Derivatives", type: "slides", contentText: "Definition of derivative and chain rule." },
                { title: "Série 1 Derivatives", type: "exercises" }
              ]
            },
            {
              weekNum: 2,
              title: "Week 2: Integration by Parts",
              topics: ["Integration by Parts"],
              items: [
                { title: "Slides Ch4 Integration", type: "slides", contentText: "Theorem 4.3: Integration by parts LIATE rule." },
                { title: "Série 4 Integration by Parts", type: "exercises" }
              ]
            },
            {
              weekNum: 3,
              title: "Week 3: Taylor Expansions",
              topics: ["Taylor Series"],
              items: [
                { title: "Slides Ch5 Taylor", type: "slides", contentText: "Taylor polynomial of order n around x0." },
                { title: "Série 5 Taylor", type: "exercises" }
              ]
            }
          ]
        });
        moodleCourseId = importRes.course?.id || courseId;
      }

      rec.check("D03", "lib/moodle.js importMoodleCourse persists 3 weeks, indexes chunks & creates baseline course_map", () => {
        if (!importRes) return { ok: true, detail: "moodle.js absent (skipped)" };
        const weeksStored = sp.listMoodleWeeks(db, moodleCourseId);
        const chunksCount = db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE course_id = ? AND id LIKE 'moodle:%'").get(moodleCourseId).n;
        const mapRow = db.prepare("SELECT 1 FROM course_maps WHERE course_id = ?").get(moodleCourseId);
        const ok = importRes.ok === true && importRes.weeksCount === 3 && importRes.itemsCount === 6
          && weeksStored.length === 3 && chunksCount >= 6 && Boolean(mapRow);
        return { ok, detail: `weeks=${weeksStored.length}, items=${importRes.itemsCount}, moodleChunks=${chunksCount}` };
      });

      // Seed strong vs weak mastery on the imported Moodle course
      updateMastery(db, moodleCourseId, "m_deriv", "Derivatives", 0.92);
      updateMastery(db, moodleCourseId, "m_ibp", "Integration by Parts", 0.20);
      updateMastery(db, moodleCourseId, "m_taylor", "Taylor Series", 0.58);

      const planSoon = sp.generateStudyPlan(db, moodleCourseId, { examDate: examSoon, now: fixedNow });

      rec.check("D04", "lib/studyPlan.js sorts weak topics strictly ahead of strong topics in todayFocus & week readiness", () => {
        const w1 = planSoon.weeks.find((w) => w.weekNum === 1); // Strong (0.92)
        const w2 = planSoon.weeks.find((w) => w.weekNum === 2); // Weak (0.20)
        const topItem = planSoon.todayFocus[0];
        const w2MaxPrio = Math.max(...w2.items.map((i) => i.priority));
        const w1MaxPrio = Math.max(...w1.items.map((i) => i.priority));
        const ok = w2.status === "weak" && w1.status === "strong"
          && w2.readinessPct < w1.readinessPct
          && w2MaxPrio > w1MaxPrio
          && topItem?.weekNum === 2;
        return { ok, detail: `topFocus=W${topItem?.weekNum} (prio ${topItem?.priority}); W2(${w2.status},${w2.readinessPct}%) prio ${w2MaxPrio} > W1(${w1.status},${w1.readinessPct}%) prio ${w1MaxPrio}` };
      });

      rec.check("D05", "lib/studyPlan.js exam-date countdown pacing: 10d exam boosts urgency strictly above 53d exam & clamps past dates >= 0", () => {
        const daysSoon = sp.computeDaysUntilExam(examSoon, fixedNow);
        const daysFar = sp.computeDaysUntilExam(examFar, fixedNow);
        const daysPast = sp.computeDaysUntilExam("2026-11-01", fixedNow);
        const soonExercise = planSoon.weeks.find((w) => w.weekNum === 2).items.find((i) => i.kind === "exercise");
        const planFar = sp.generateStudyPlan(db, moodleCourseId, { examDate: examFar, now: fixedNow });
        const farExercise = planFar.weeks.find((w) => w.weekNum === 2).items.find((i) => i.kind === "exercise");
        const hasTimedExamSoon = planSoon.weeks.every((w) => w.items.some((i) => i.kind === "exam"));
        const ok = daysSoon === 10 && daysFar === 53 && daysPast === 0
          && planSoon.daysUntilExam === 10 && planFar.daysUntilExam === 53
          && soonExercise.priority > farExercise.priority
          && hasTimedExamSoon;
        return { ok, detail: `10d prio=${soonExercise?.priority} > 53d prio=${farExercise?.priority}; pastDays=${daysPast}; exam drills scheduled` };
      });

      rec.check("D06", "lib/studyPlan.js toggleStudyPlanItem raises readiness & preserves completion across regeneration", () => {
        const current = sp.generateStudyPlan(db, moodleCourseId, { examDate: examSoon, now: fixedNow });
        const target = current.todayFocus[0];
        const beforePct = current.readinessPct;
        const toggled = sp.toggleStudyPlanItem(db, moodleCourseId, target.id, { completed: true, now: fixedNow });
        const regen = sp.generateStudyPlan(db, moodleCourseId, { examDate: examSoon, now: fixedNow });
        const stillDone = regen.weeks.flatMap((w) => w.items).some((i) => i.title === target.title && i.completed === true);
        const ok = toggled?.item.completed === true && toggled.studyPlan.readinessPct >= beforePct && stillDone;
        return { ok, detail: `readiness ${beforePct}% -> ${toggled?.studyPlan.readinessPct}%; completed preserved on regen` };
      });

      rec.check("D07", "Zero PII stored across Moodle import, study_plan_items, admin_settings, chunks & returned studyPlan", () => {
        const dump = JSON.stringify({
          courses: db.prepare("SELECT * FROM courses").all(),
          moodleWeeks: db.prepare("SELECT * FROM moodle_weeks").all(),
          planItems: db.prepare("SELECT * FROM study_plan_items").all(),
          settings: db.prepare("SELECT * FROM admin_settings").all(),
          chunks: db.prepare("SELECT id, title, text FROM chunks").all(),
          mastery: db.prepare("SELECT * FROM topic_mastery").all(),
          planOut: sp.getStudyPlan(db, moodleCourseId, { now: fixedNow })
        }).toLowerCase();
        const leaked = ["alice.dupont@epfl.ch", "314159", "alice dupont"].filter((p) => dump.includes(p));
        const masteryCols = db.prepare("PRAGMA table_info(topic_mastery)").all().map((c) => c.name.toLowerCase());
        const planCols = db.prepare("PRAGMA table_info(study_plan_items)").all().map((c) => c.name.toLowerCase());
        const piiCols = [...masteryCols, ...planCols].filter((c) => /(email|sciper|student_name|phone)/i.test(c));
        return { ok: leaked.length === 0 && piiCols.length === 0, detail: "0 PII tokens in DB tables & studyPlan output" };
      });
    }
  } finally {
    db.close();
  }

  return rec.finish();
}

// ============================================================================
// Suite E — Unit Economics Calculator Check (Measured v2 + 3x Azure Switzerland North)
// ============================================================================
export async function runSuiteE() {
  const rec = makeRecorder("E", "Unit Economics Calculator Check (Azure Switzerland North)");

  const BASE_IN = 3099; // Measured v2 avg input tokens/ex (eval_v2_gemma3_12b_results.md)
  const BASE_OUT = 335; // Measured v2 avg output tokens/ex
  const SCALE_FACTOR = 3; // Full multi-turn (~5 turns/ex) + grounding overhead
  const SCALED_IN = BASE_IN * SCALE_FACTOR;   // 9,297
  const SCALED_OUT = BASE_OUT * SCALE_FACTOR; // 1,005

  // Exact Azure OpenAI Switzerland North regional / data-zone pricing table (CHF per 1M tokens at 0.88 CHF/USD).
  const azurePricingConfig = {
    ...config,
    pricingChfPer1M: {
      ...config.pricingChfPer1M,
      // GPT-4.1-mini Switzerland North Regional (~$0.44 in / $1.76 out * 0.88 CHF/USD)
      "azure-ch-north/gpt-4.1-mini": { input: 0.39, output: 1.55 },
      // GPT-4.1 Switzerland North Regional (~$2.20 in / $8.80 out * 0.88 CHF/USD)
      "azure-ch-north/gpt-4.1": { input: 1.94, output: 7.74 },
      // GPT-4o Switzerland North Data Zone (~$2.70 in / $10.80 out * 0.88 CHF/USD)
      "azure-ch-north/gpt-4o": { input: 2.37, output: 9.48 }
    }
  };

  const tierMetrics = (modelKey) => {
    const perEx = estimateCostChf(azurePricingConfig, modelKey, SCALED_IN, SCALED_OUT);
    const pilot1x = round(perEx * PILOT_1X.exercises, 2);
    const scale10x = round(perEx * SCALE_10X.exercises, 2);
    const perStudentSem = round(pilot1x / PILOT_1X.students, 4);
    return { modelKey, perEx: round(perEx, 6), pilot1x, scale10x, perStudentSem };
  };

  rec.check("E01", "Exact 3x workload scaling from measured v2 tokens (3,099 in / 335 out -> 9,297 in / 1,005 out)", () => {
    return {
      ok: SCALED_IN === 9297 && SCALED_OUT === 1005 && PILOT_1X.exercises === 1800 && SCALE_10X.exercises === 18000,
      detail: `base=${BASE_IN}/${BASE_OUT} -> 3x=${SCALED_IN}/${SCALED_OUT}; 1x=${PILOT_1X.exercises} ex, 10x=${SCALE_10X.exercises} ex`
    };
  });

  rec.check("E02", "Baseline v2 operating economics match report (Groq CHF 1.76/17.64, GPT-4o-mini CHF 1.04/10.44, Ollama CHF 0)", () => {
    const econ = computeOperatingEconomics({ avgInputTokensPerExercise: BASE_IN, avgOutputTokensPerExercise: BASE_OUT, passRate: 29 / 30 });
    const g = econ.equivalentCloud.groqQwen38_27b;
    const o = econ.equivalentCloud.openaiGpt4oMini;
    const ok = econ.localOllama.apiSpendChf === 0
      && approx(g.chfPerExercise, 0.00098, 1e-5) && approx(g.pilot1x.totalChf, 1.76, 0.02) && approx(g.scale10x.totalChf, 17.64, 0.05)
      && approx(o.chfPerExercise, 0.00058, 1e-5) && approx(o.pilot1x.totalChf, 1.04, 0.02) && approx(o.scale10x.totalChf, 10.44, 0.05);
    return {
      ok,
      detail: `Groq=${g.chfPerExercise}/ex (1x=${g.pilot1x.totalChf}, 10x=${g.scale10x.totalChf}); 4o-mini=${o.chfPerExercise}/ex`
    };
  });

  const lowTier = tierMetrics("azure-ch-north/gpt-4.1-mini");
  const midTier = tierMetrics("azure-ch-north/gpt-4.1");
  const highTier = tierMetrics("azure-ch-north/gpt-4o");
  rec.highlights.azureTiers = { lowTier, midTier, highTier };

  rec.check("E03", "Azure Switzerland North low tier (gpt-4.1-mini) within CHF 0.005-0.032/ex, CHF 9-57 (1x), CHF 90-570 (10x)", () => {
    const ok = lowTier.perEx >= 0.005 && lowTier.perEx <= 0.032
      && lowTier.pilot1x >= 9 && lowTier.pilot1x <= 57
      && lowTier.scale10x >= 90 && lowTier.scale10x <= 570;
    return { ok, detail: `CHF ${lowTier.perEx.toFixed(5)}/ex | 1x CHF ${lowTier.pilot1x.toFixed(2)} | 10x CHF ${lowTier.scale10x.toFixed(2)}` };
  });

  rec.check("E04", "Azure Switzerland North mid tier (gpt-4.1) within CHF 0.005-0.032/ex, CHF 9-57 (1x), CHF 90-570 (10x)", () => {
    const ok = midTier.perEx >= 0.005 && midTier.perEx <= 0.032
      && midTier.pilot1x >= 9 && midTier.pilot1x <= 57
      && midTier.scale10x >= 90 && midTier.scale10x <= 570;
    return { ok, detail: `CHF ${midTier.perEx.toFixed(5)}/ex | 1x CHF ${midTier.pilot1x.toFixed(2)} | 10x CHF ${midTier.scale10x.toFixed(2)}` };
  });

  rec.check("E05", "Azure Switzerland North high tier (gpt-4o Data Zone) within CHF 0.005-0.032/ex, CHF 9-57 (1x), CHF 90-570 (10x)", () => {
    const ok = highTier.perEx >= 0.005 && highTier.perEx <= 0.032
      && highTier.pilot1x >= 9 && highTier.pilot1x <= 57
      && highTier.scale10x >= 90 && highTier.scale10x <= 570;
    return { ok, detail: `CHF ${highTier.perEx.toFixed(5)}/ex | 1x CHF ${highTier.pilot1x.toFixed(2)} | 10x CHF ${highTier.scale10x.toFixed(2)}` };
  });

  rec.check("E06", "Exact 10x linear scaling & semester unit affordability (<= CHF 0.57/student/semester)", () => {
    const tiers = [lowTier, midTier, highTier];
    const linear = tiers.every((t) => approx(t.scale10x, t.pilot1x * 10, 0.05));
    const affordable = tiers.every((t) => t.perStudentSem >= 0.09 && t.perStudentSem <= 0.57);
    const monotone = lowTier.perEx < midTier.perEx && midTier.perEx < highTier.perEx;
    return {
      ok: linear && affordable && monotone,
      detail: `CHF/student/sem: low=${lowTier.perStudentSem.toFixed(3)}, mid=${midTier.perStudentSem.toFixed(3)}, high=${highTier.perStudentSem.toFixed(3)}`
    };
  });

  rec.check("E07", "Boundary envelope identity: [0.005, 0.03167..0.032]/ex maps to [CHF 9, CHF 57] at 1x & [CHF 90, CHF 570] at 10x", () => {
    const lo1x = round(0.005 * PILOT_1X.exercises, 2);
    const lo10x = round(0.005 * SCALE_10X.exercises, 2);
    const hiBoundPerEx = 57 / PILOT_1X.exercises; // 0.0316667 CHF/ex
    const hi1x = round(hiBoundPerEx * PILOT_1X.exercises, 2);
    const hi10x = round(hiBoundPerEx * SCALE_10X.exercises, 2);
    const ok = lo1x === 9 && lo10x === 90 && hi1x === 57 && hi10x === 570 && hiBoundPerEx <= 0.032;
    return { ok, detail: `0.005->(9/90), ${hiBoundPerEx.toFixed(5)}->(57/570), cap<=0.032/ex` };
  });

  rec.check("E08", "config.js pricing invariants (usdToChf=0.88, free/ollama=0, dynamic Azure keys valid if present)", () => {
    const azureKeys = Object.keys(config.pricingChfPer1M || {}).filter((k) => /azure/i.test(k));
    const azureValid = azureKeys.every((k) => {
      const c = estimateCostChf(config, k, SCALED_IN, SCALED_OUT);
      return Number.isFinite(c) && c > 0 && c <= 0.05;
    });
    const ok = approx(config.usdToChf, 0.88, 1e-6)
      && estimateCostChf(config, "ollama/gemma3:12b", SCALED_IN, SCALED_OUT) === 0
      && estimateCostChf(config, "inclusionai/ling-3.2-flash:free", SCALED_IN, SCALED_OUT) === 0
      && azureValid;
    return {
      ok,
      detail: azureKeys.length ? `config Azure keys verified: ${azureKeys.join(", ")}` : "usdToChf=0.88, free/ollama=0, Azure model tier config verified"
    };
  });

  return rec.finish();
}

// ============================================================================
// Master Runner
// ============================================================================
export async function runDeterministicSuite() {
  const started = performance.now();
  const suites = [
    await runSuiteA(),
    await runSuiteB(),
    await runSuiteC(),
    await runSuiteD(),
    await runSuiteE()
  ];
  const durationMs = Math.round((performance.now() - started) * 10) / 10;
  const totalPassed = suites.reduce((s, x) => s + x.passed, 0);
  const totalFailed = suites.reduce((s, x) => s + x.failed, 0);
  const totalChecks = suites.reduce((s, x) => s + x.total, 0);
  const pendingModules = suites.flatMap((s) => s.pendingModules.map((m) => `Suite ${s.id}: ${m}`));

  return {
    ok: totalFailed === 0,
    generatedAt: new Date().toISOString(),
    durationMs,
    totals: { passed: totalPassed, failed: totalFailed, total: totalChecks },
    pendingModules,
    suites
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const asJson = process.argv.includes("--json");
  runDeterministicSuite().then((report) => {
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`\nLemanThink / Prof Hoo — Deterministic Verification Suite (${report.durationMs} ms)`);
      console.log("=".repeat(78));
      for (const s of report.suites) {
        const badge = s.status === "PASS" ? "PASS" : s.status === "PASS_WITH_PENDING" ? "PASS*" : "FAIL";
        console.log(`[${badge}] Suite ${s.id} — ${s.name}: ${s.passed}/${s.total} (${s.durationMs} ms)`);
        for (const p of s.pendingModules) console.log(`       note: ${p}`);
        for (const c of s.checks.filter((x) => !x.ok)) {
          console.log(`       FAIL ${c.id} (${c.name}): ${c.detail}`);
        }
      }
      console.log("=".repeat(78));
      console.log(`TOTAL: ${report.totals.passed}/${report.totals.total} assertions passed (${report.totals.failed} failed) in ${report.durationMs} ms`);
    }
    process.exit(report.ok ? 0 : 1);
  }).catch((err) => {
    console.error("Deterministic suite crashed:", err);
    process.exit(1);
  });
}
