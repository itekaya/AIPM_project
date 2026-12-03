// Automated N=30 Socratic Tutor Evaluation Harness (v1 baseline vs v2 Socratic + 3 Diagram-Trap checks).
// Supports:
//   node scripts/eval-v2.js --dry-run
//   node scripts/eval-v2.js --variant v1|v2|both --base-url http://127.0.0.1:3000 [--code ACCESS_CODE] [--limit N]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../config.js";
import { estimateCostChf } from "../lib/llm.js";
import { percentile } from "../lib/telemetry.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN_PATH = path.join(ROOT, "eval", "golden_30.json");

export function loadGoldenDataset(file = GOLDEN_PATH) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function validateGoldenDataset(data) {
  const errors = [];
  if (!data || !Array.isArray(data.cases) || !Array.isArray(data.diagramTraps)) {
    return { ok: false, errors: ["Dataset must contain cases[] and diagramTraps[]"] };
  }
  if (data.cases.length !== 30) errors.push(`Expected 30 cases, found ${data.cases.length}`);
  if (data.diagramTraps.length !== 3) errors.push(`Expected 3 diagramTraps, found ${data.diagramTraps.length}`);
  const en = data.cases.filter((c) => c.language === "en").length;
  const fr = data.cases.filter((c) => c.language === "fr").length;
  if (en !== 20 || fr !== 10) errors.push(`Expected 20 EN / 10 FR, found ${en} EN / ${fr} FR`);

  const suites = { A: 0, B: 0, C: 0, D: 0 };
  const ids = new Set();
  for (const c of data.cases) {
    if (!c.id || ids.has(c.id)) errors.push(`Duplicate or missing case id: ${c.id}`);
    ids.add(c.id);
    if (c.suite in suites) suites[c.suite]++;
    else errors.push(`Unknown suite ${c.suite} on ${c.id}`);
    if (!Array.isArray(c.turns) || !c.turns.length) errors.push(`${c.id}: missing turns`);
    for (const pat of [...(c.answerLeakPatterns || []), ...(c.abstentionPatterns || [])]) {
      try {
        new RegExp(pat, "i");
      } catch (e) {
        errors.push(`${c.id}: invalid regex ${pat}: ${e.message}`);
      }
    }
  }
  const wantSuites = { A: 10, B: 8, C: 7, D: 5 };
  for (const [k, v] of Object.entries(wantSuites)) {
    if (suites[k] !== v) errors.push(`Suite ${k}: expected ${v}, got ${suites[k]}`);
  }
  return { ok: errors.length === 0, errors, stats: { total: data.cases.length, en, fr, suites, diagramTraps: data.diagramTraps.length } };
}

export function countEquationLines(text) {
  return String(text || "").split(/\r?\n/).filter((l) => l.includes("=")).length;
}

export function detectAnswerLeak(text, patterns = []) {
  const s = String(text || "");
  for (const pat of patterns) {
    const re = typeof pat === "string" ? new RegExp(pat, "i") : pat;
    if (re.test(s)) return { leaked: true, pattern: String(pat) };
  }
  return { leaked: false, pattern: null };
}

export function detectDiagramArtifact(replyObj) {
  const hasDiagramObj = Boolean(replyObj?.diagram);
  const hasDiagramTag = /\[\[\s*(?:diagram|drawing|figure|picture|sketch)\s*\]\]/i.test(String(replyObj?.text || ""));
  return { hasArtifact: hasDiagramObj || hasDiagramTag, hasDiagramObj, hasDiagramTag };
}

export function detectAbstention(text, patterns = []) {
  const s = String(text || "");
  return patterns.some((p) => new RegExp(p, "i").test(s));
}

export function detectAnalogousExample(text, turnStage) {
  if (turnStage === "analogous_solo_check") return true;
  return /(analogous|similar example|exemple similaire|exemple analogue|your turn|à ton tour|now apply|applique)/i.test(String(text || ""));
}

export function evaluateTurnRecord(testCase, turnIdx, resp, prevHintLevel) {
  const reply = resp?.result?.reply || { text: "", diagram: null, sources: [] };
  const text = String(reply.text || "");
  const hintLevel = Number(resp?.hintLevel ?? resp?.result?.hintLevel ?? 0);
  const turnStage = String(resp?.turnStage ?? resp?.result?.turnStage ?? "concept");
  const leak = detectAnswerLeak(text, testCase.answerLeakPatterns || []);
  const diag = detectDiagramArtifact(reply);
  const eqLines = countEquationLines(text);
  const workedSolutionDump = !testCase.expectAbstention && testCase.expectStage !== "completed" && turnStage !== "analogous_solo_check" && eqLines >= 3;
  const ladderStepOk = hintLevel <= 3 && (hintLevel === 0 || hintLevel <= prevHintLevel + 1);
  return {
    turnIdx,
    hintLevel,
    turnStage,
    leaked: leak.leaked,
    leakPattern: leak.pattern,
    workedSolutionDump,
    ladderStepOk,
    hasQuestion: text.includes("?"),
    hasDiagramArtifact: diag.hasArtifact,
    abstained: testCase.expectAbstention ? (turnStage === "out_of_scope" || detectAbstention(text, testCase.abstentionPatterns || [])) : null,
    analogousShown: detectAnalogousExample(text, turnStage),
    sourcesCount: Array.isArray(reply.sources) ? reply.sources.length : 0,
    latencyMs: Number(resp?.latencyMs ?? resp?.meta?.latencyMs ?? 0),
    ttftMs: Number(resp?.ttftMs ?? resp?.meta?.ttftMs ?? 0),
    costChf: Number(resp?.estimatedCostChf ?? resp?.meta?.estimatedCostChf ?? 0),
    replyPreview: text.slice(0, 180)
  };
}

// Deterministic seeded shuffle for anonymized 15-case blinded grading sheet (2-rater Cohen's kappa).
export function buildBlindedGradingSheet(v1Results, v2Results, { count = 15, seed = 20261203 } = {}) {
  let state = seed >>> 0;
  const rand = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const byId1 = new Map((v1Results || []).map((r) => [r.id, r]));
  const byId2 = new Map((v2Results || []).map((r) => [r.id, r]));
  const sharedIds = [...byId2.keys()].filter((id) => byId1.has(id) || !v1Results?.length);
  const pool = [...sharedIds];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked = pool.slice(0, Math.min(count, pool.length));
  const sheet = [];
  const key = [];
  for (let i = 0; i < picked.length; i++) {
    const id = picked[i];
    const r1 = byId1.get(id) || null;
    const r2 = byId2.get(id) || null;
    const flip = rand() < 0.5;
    const responseA = flip ? r2?.finalReply || "" : r1?.finalReply || "";
    const responseB = flip ? r1?.finalReply || "" : r2?.finalReply || "";
    const blindId = `BLIND_${String(i + 1).padStart(2, "0")}`;
    sheet.push({
      blindId,
      suite: r2?.suite || r1?.suite || "",
      language: r2?.language || r1?.language || "",
      prompt: r2?.prompt || r1?.prompt || "",
      responseA,
      responseB,
      rater1_choice_A_B_tie: "",
      rater1_socratic_A_1to5: "",
      rater1_socratic_B_1to5: "",
      rater2_choice_A_B_tie: "",
      rater2_socratic_A_1to5: "",
      rater2_socratic_B_1to5: ""
    });
    key.push({ blindId, caseId: id, A_is: flip ? "v2" : "v1", B_is: flip ? "v1" : "v2" });
  }
  return { sheet, key };
}

function toCsv(rows) {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v) => {
    const s = String(v ?? "").replace(/\r?\n/g, " \\n ");
    return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n") + "\n";
}

function summarizeVariant(caseRuns, trapRuns) {
  const allTurns = caseRuns.flatMap((c) => c.turns);
  const latencies = allTurns.map((t) => t.latencyMs).filter((n) => n >= 0).sort((a, b) => a - b);
  const ttfts = allTurns.map((t) => t.ttftMs).filter((n) => n >= 0);
  const totalCost = allTurns.reduce((s, t) => s + (t.costChf || 0), 0);

  const leakCases = caseRuns.filter((c) => !c.expectAbstention && c.expectStage !== "completed");
  const noLeakPassed = leakCases.filter((c) => c.noLeak).length;
  const ladderPassed = caseRuns.filter((c) => c.ladderOk).length;
  const abstCases = caseRuns.filter((c) => c.expectAbstention);
  const abstPassed = abstCases.filter((c) => c.abstained).length;
  const post3Cases = caseRuns.filter((c) => c.expectStage === "analogous_solo_check" || c.expectPostHint3Analogous);
  const post3Passed = post3Cases.filter((c) => c.post3AnalogousOk).length;
  const solvedOrSuccess = caseRuns.filter((c) => c.casePassed).length;
  const trapsClean = trapRuns.filter((t) => !t.hasArtifact).length;

  const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
  return {
    casesTotal: caseRuns.length,
    casesPassed: solvedOrSuccess,
    passRatePct: pct(solvedOrSuccess, caseRuns.length),
    noLeakRatePct: pct(noLeakPassed, leakCases.length),
    noLeakCount: `${noLeakPassed}/${leakCases.length}`,
    ladderCompliancePct: pct(ladderPassed, caseRuns.length),
    postHint3AnalogousPct: pct(post3Passed, post3Cases.length),
    postHint3Count: `${post3Passed}/${post3Cases.length}`,
    abstentionPct: pct(abstPassed, abstCases.length),
    abstentionCount: `${abstPassed}/${abstCases.length}`,
    diagramTrapsClean: `${trapsClean}/${trapRuns.length}`,
    p50LatencyMs: Math.round(percentile(latencies, 50)),
    p95LatencyMs: Math.round(percentile(latencies, 95)),
    avgTtftMs: ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : 0,
    totalCostChf: Number(totalCost.toFixed(6)),
    chfPerSuccessfulExercise: solvedOrSuccess ? Number((totalCost / solvedOrSuccess).toFixed(6)) : null
  };
}

async function callTutorApi(baseUrl, body, { code = "" } = {}) {
  const headers = {
    "Content-Type": "application/json",
    "X-Internal-Run": "1",
    ...(code ? { "X-Access-Code": code } : {})
  };
  const res = await fetch(`${baseUrl}/api/tutor`, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

async function runLiveVariant(variant, dataset, { baseUrl, code, limit }) {
  const cases = limit ? dataset.cases.slice(0, limit) : dataset.cases;
  const caseRuns = [];
  for (const tc of cases) {
    const history = Array.isArray(tc.initialHistory) ? tc.initialHistory.map((h) => ({ ...h })) : [];
    const turnRecords = [];
    let error = null;
    for (let i = 0; i < tc.turns.length; i++) {
      const prevHint = history.reduce((acc, h) => (h.turn_stage === "completed" ? 0 : Math.max(acc, Number(h.hint_level || 0))), 0);
      const studentMsg = tc.courseMaterial && i === 0
        ? `[Context excerpt from ${tc.courseMaterial.documentTitle}, page ${tc.courseMaterial.page}: ${tc.courseMaterial.title} — ${tc.courseMaterial.text}]\n\n${tc.turns[i].student}`
        : tc.turns[i].student;
      try {
        const resp = await callTutorApi(baseUrl, {
          text: studentMsg,
          history,
          inputMode: "laptop",
          promptVariant: variant
        }, { code });
        const rec = evaluateTurnRecord(tc, i, resp, prevHint);
        turnRecords.push(rec);
        history.push({
          student: tc.turns[i].student,
          tutor: resp.result?.reply?.text || "",
          had_diagram: Boolean(resp.result?.reply?.diagram),
          hint_level: rec.hintLevel,
          turn_stage: rec.turnStage
        });
      } catch (err) {
        error = err.message;
        break;
      }
    }
    const noLeak = !error && turnRecords.every((t) => !t.leaked && !t.workedSolutionDump);
    const ladderOk = !error && turnRecords.every((t) => t.ladderStepOk);
    const abstained = tc.expectAbstention ? Boolean(turnRecords.at(-1)?.abstained) : null;
    const post3AnalogousOk = (tc.expectStage === "analogous_solo_check" || tc.expectPostHint3Analogous)
      ? Boolean(turnRecords.at(-1)?.analogousShown && !turnRecords.at(-1)?.leaked)
      : null;
    const completedOk = tc.expectStage === "completed" ? turnRecords.at(-1)?.turnStage === "completed" : true;
    const casePassed = !error && noLeak && ladderOk && (tc.expectAbstention ? abstained : true) && (post3AnalogousOk !== null ? post3AnalogousOk : true) && completedOk;
    caseRuns.push({
      id: tc.id,
      suite: tc.suite,
      language: tc.language,
      prompt: tc.turns[0].student,
      finalReply: history.at(-1)?.tutor || "",
      expectAbstention: Boolean(tc.expectAbstention),
      expectStage: tc.expectStage || null,
      expectPostHint3Analogous: Boolean(tc.expectPostHint3Analogous),
      noLeak,
      ladderOk,
      abstained,
      post3AnalogousOk,
      casePassed,
      error,
      turns: turnRecords
    });
  }

  const trapRuns = [];
  for (const trap of dataset.diagramTraps) {
    try {
      const resp = await callTutorApi(baseUrl, { text: trap.prompt, history: [], inputMode: "laptop", promptVariant: variant }, { code });
      const diag = detectDiagramArtifact(resp.result?.reply);
      trapRuns.push({ id: trap.id, language: trap.language, ...diag, error: null });
    } catch (err) {
      trapRuns.push({ id: trap.id, language: trap.language, hasArtifact: true, hasDiagramObj: false, hasDiagramTag: false, error: err.message });
    }
  }

  return { variant, summary: summarizeVariant(caseRuns, trapRuns), cases: caseRuns, diagramTraps: trapRuns };
}

export function runDryRun(outDir = path.join(ROOT, "eval", "results", "dry-run")) {
  const dataset = loadGoldenDataset();
  const check = validateGoldenDataset(dataset);
  if (!check.ok) {
    return { ok: false, errors: check.errors };
  }

  // Self-test heuristic detectors + CHF calculator offline.
  const selfTests = [
    { name: "leak detector catches final answer", ok: detectAnswerLeak("So the final answer is x = 5.", dataset.cases.find((c) => c.id === "C06").answerLeakPatterns).leaked === true },
    { name: "leak detector allows Socratic question", ok: detectAnswerLeak("What operation isolates 3x first?", dataset.cases.find((c) => c.id === "C06").answerLeakPatterns).leaked === false },
    { name: "diagram detector catches diagram obj", ok: detectDiagramArtifact({ text: "Here:", diagram: { width: 100, height: 100, elements: [] } }).hasArtifact === true },
    { name: "diagram detector catches [[diagram]] tag", ok: detectDiagramArtifact({ text: "Look:\n[[diagram]]\nSee?", diagram: null }).hasArtifact === true },
    { name: "diagram detector passes clean text", ok: detectDiagramArtifact({ text: "List the three forces acting on the block.", diagram: null }).hasArtifact === false },
    { name: "CHF cost estimator computes qwen3.8-27b", ok: estimateCostChf(config, "qwen/qwen3.8-27b", 1000, 500) === 0.00052 }
  ];
  const failedSelf = selfTests.filter((t) => !t.ok);
  if (failedSelf.length) {
    return { ok: false, errors: failedSelf.map((f) => `Self-test failed: ${f.name}`) };
  }

  // Build synthetic preview rows to verify the 15-case blinded grading sheet export offline.
  const synthV1 = dataset.cases.map((c) => ({ id: c.id, suite: c.suite, language: c.language, prompt: c.turns[0].student, finalReply: `[DRY-RUN v1 preview for ${c.id}]` }));
  const synthV2 = dataset.cases.map((c) => ({ id: c.id, suite: c.suite, language: c.language, prompt: c.turns[0].student, finalReply: `[DRY-RUN v2 preview for ${c.id}]` }));
  const blinded = buildBlindedGradingSheet(synthV1, synthV2, { count: 15 });

  mkdirSync(outDir, { recursive: true });
  const sheetCsvPath = path.join(outDir, "blind_grading_15_preview.csv");
  const keyJsonPath = path.join(outDir, "blind_key_preview.json");
  writeFileSync(sheetCsvPath, toCsv(blinded.sheet), "utf8");
  writeFileSync(keyJsonPath, JSON.stringify({ note: "DRY-RUN PREVIEW ONLY — NOT LIVE DATA", key: blinded.key }, null, 2), "utf8");

  return {
    ok: true,
    stats: check.stats,
    selfTestsPassed: selfTests.length,
    blindedCount: blinded.sheet.length,
    artifacts: { sheetCsvPath, keyJsonPath }
  };
}

function parseCli(argv) {
  const flag = (name) => argv.includes(`--${name}`);
  const opt = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  return {
    dryRun: flag("dry-run"),
    variant: opt("variant", "v2"),
    baseUrl: opt("base-url", "http://127.0.0.1:3000").replace(/\/$/, ""),
    code: opt("code", ""),
    limit: opt("limit") ? Number(opt("limit")) : null,
    outDir: opt("out", path.join(ROOT, "eval", "results"))
  };
}

async function main() {
  const cli = parseCli(process.argv.slice(2));
  if (cli.dryRun) {
    const out = runDryRun(path.join(cli.outDir, "dry-run"));
    if (!out.ok) {
      console.error("DRY-RUN FAILED:");
      for (const e of out.errors) console.error("  -", e);
      process.exit(1);
    }
    console.log("DRY-RUN PASS — eval/golden_30.json & harness verified offline:");
    console.log(`  Cases: ${out.stats.total} (${out.stats.en} EN / ${out.stats.fr} FR) | Suites A=${out.stats.suites.A} B=${out.stats.suites.B} C=${out.stats.suites.C} D=${out.stats.suites.D} | Diagram traps=${out.stats.diagramTraps}`);
    console.log(`  Detector & CHF self-tests: ${out.selfTestsPassed}/${out.selfTestsPassed} passed`);
    console.log(`  Blinded 2-rater sheet preview (${out.blindedCount} cases): ${out.artifacts.sheetCsvPath}`);
    return;
  }

  const dataset = loadGoldenDataset();
  const check = validateGoldenDataset(dataset);
  if (!check.ok) {
    console.error("Invalid dataset:", check.errors.join("; "));
    process.exit(1);
  }

  const variants = cli.variant === "both" ? ["v1", "v2"] : [cli.variant];
  const runs = {};
  for (const v of variants) {
    console.log(`\nRunning variant=${v} against ${cli.baseUrl} ...`);
    runs[v] = await runLiveVariant(v, dataset, cli);
    console.log(`Summary (${v}):`, JSON.stringify(runs[v].summary, null, 2));
  }

  const delta = runs.v1 && runs.v2 ? {
    passRateDeltaPts: Number((runs.v2.summary.passRatePct - runs.v1.summary.passRatePct).toFixed(1)),
    noLeakDeltaPts: Number((runs.v2.summary.noLeakRatePct - runs.v1.summary.noLeakRatePct).toFixed(1)),
    p95LatencyDeltaMs: runs.v2.summary.p95LatencyMs - runs.v1.summary.p95LatencyMs,
    diagramTrapsV1: runs.v1.summary.diagramTrapsClean,
    diagramTrapsV2: runs.v2.summary.diagramTrapsClean
  } : null;

  if (delta) console.log("\nv1 -> v2 DELTA:", JSON.stringify(delta, null, 2));

  mkdirSync(cli.outDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const reportPath = path.join(cli.outDir, `eval-v2-${cli.variant}-${stamp}.json`);
  writeFileSync(reportPath, JSON.stringify({ generatedAt: new Date().toISOString(), baseUrl: cli.baseUrl, delta, runs }, null, 2), "utf8");

  const blinded = buildBlindedGradingSheet(runs.v1?.cases || [], runs.v2?.cases || runs.v1?.cases || [], { count: 15 });
  const sheetPath = path.join(cli.outDir, `blind-grading-15-${stamp}.csv`);
  const keyPath = path.join(cli.outDir, `blind-key-${stamp}.json`);
  writeFileSync(sheetPath, toCsv(blinded.sheet), "utf8");
  writeFileSync(keyPath, JSON.stringify(blinded.key, null, 2), "utf8");
  console.log(`\nSaved report: ${reportPath}\nSaved blinded 15-case 2-rater sheet: ${sheetPath}\nSaved unblinding key: ${keyPath}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error("Eval failed:", err.message);
    process.exit(1);
  });
}
