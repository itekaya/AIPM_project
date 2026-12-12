// Deterministic 73-Check LangSmith Dataset & Experiment Runner for LemanThink / Prof Hoo (EPFL CS-500 Group 2).
// Usage:
//   npm run eval:langsmith
//   node scripts/eval-langsmith.js

import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { runDeterministicSuite } from "../eval/deterministic_suite.js";
import {
  loadDotEnv,
  isLangSmithEnabled,
  ensureDataset,
  syncDatasetExamples,
  createExperiment,
  finishExperiment,
  traceRun,
  postFeedback,
  fetchProjectSummary,
  langSmithUrls
} from "../lib/langsmith.js";

loadDotEnv();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATASET_NAME = "LemanThink — Deterministic Suite (73 Checks)";

function getGitInfo() {
  const safe = (cmd) => {
    try {
      return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return "unknown";
    }
  };
  return {
    branch: safe("git rev-parse --abbrev-ref HEAD"),
    commit: safe("git rev-parse --short HEAD")
  };
}

function compactTimestamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const started = performance.now();
  const git = getGitInfo();

  console.log("=== LemanThink / Prof Hoo — Deterministic Suite -> LangSmith Experiment ===");
  if (!isLangSmithEnabled()) {
    console.error("LangSmith tracing is disabled or LANGSMITH_API_KEY is unset. Check .env.");
    process.exit(1);
  }

  console.log("1/5 Running all deterministic suites (A–E)...");
  const suiteReport = await runDeterministicSuite();
  const flatChecks = [];
  for (const s of suiteReport.suites) {
    console.log(`    [Suite ${s.id}] ${s.name}: ${s.passed}/${s.total} (${s.durationMs} ms)`);
    for (const c of s.checks) {
      flatChecks.push({ suite: s, check: c });
    }
  }
  console.log(`    Total checks executed: ${suiteReport.totals.passed}/${suiteReport.totals.total} (${suiteReport.durationMs} ms)`);

  console.log(`2/5 Ensuring LangSmith dataset "${DATASET_NAME}"...`);
  const dsRes = await ensureDataset({
    name: DATASET_NAME,
    description: "All 73 deterministic offline verification checks for LemanThink / Prof Hoo across Suites A–E (Socratic Anti-Leak & FR Lock, Physics/Math Diagrams, FSRS-5 & Check-My-Work, Moodle Study Plan & Zero-PII, Azure CH North Economics).",
    dataType: "kv",
    metadata: {
      project: "LemanThink / Prof Hoo",
      course: "EPFL CS-500 Group 2",
      suites: ["A", "B", "C", "D", "E"]
    }
  });
  if (!dsRes.ok || !dsRes.dataset?.id) {
    console.error("Failed to ensure dataset:", dsRes.error);
    process.exit(1);
  }
  const datasetId = dsRes.dataset.id;
  console.log(`    Dataset ${dsRes.created ? "created" : "reused"}: ${datasetId}`);

  const examplePayloads = flatChecks.map(({ suite, check }) => ({
    caseId: check.id,
    inputs: {
      check_id: check.id,
      suite: suite.id,
      suite_name: suite.name,
      assertion: check.name
    },
    outputs: {
      expected_pass: true
    },
    metadata: {
      case_id: check.id,
      suite: suite.id,
      suite_name: suite.name
    }
  }));

  const syncRes = await syncDatasetExamples(datasetId, examplePayloads);
  console.log(`    Examples synced: created=${syncRes.created}, updated=${syncRes.updated}, unchanged=${syncRes.unchanged}, mapped=${syncRes.map.size}/${flatChecks.length}`);
  if (syncRes.errors.length) {
    console.error("    Sync warnings:", syncRes.errors.slice(0, 5).join("; "));
  }

  const experimentName = `deterministic-${git.commit}-${compactTimestamp()}`;
  console.log(`3/5 Creating LangSmith experiment "${experimentName}"...`);
  const expRes = await createExperiment({
    name: experimentName,
    referenceDatasetId: datasetId,
    description: `Deterministic Suites A–E (${suiteReport.totals.passed}/${suiteReport.totals.total} passed) on commit ${git.commit} (${git.branch}).`,
    metadata: {
      branch: git.branch,
      commit: git.commit,
      node_version: process.version,
      passed: suiteReport.totals.passed,
      failed: suiteReport.totals.failed,
      total: suiteReport.totals.total,
      pass_rate_pct: Number(((suiteReport.totals.passed / Math.max(1, suiteReport.totals.total)) * 100).toFixed(2)),
      suite_duration_ms: suiteReport.durationMs,
      suites: Object.fromEntries(suiteReport.suites.map((s) => [s.id, { passed: s.passed, total: s.total, status: s.status }]))
    }
  });
  if (!expRes.ok || !expRes.experiment?.id) {
    console.error("Failed to create experiment:", expRes.error);
    process.exit(1);
  }
  const experimentId = expRes.experiment.id;
  console.log(`    Experiment ID: ${experimentId}`);

  console.log(`4/5 Posting ${flatChecks.length} traced runs + ${flatChecks.length * 2} feedback scores...`);
  const perCheckMs = Math.max(1, Math.round(suiteReport.durationMs / Math.max(1, flatChecks.length)));
  const uploadResults = await runPool(flatChecks, 8, async ({ suite, check }) => {
    const exampleId = syncRes.map.get(check.id) || null;
    const runRes = await traceRun({
      name: `${check.id}: ${check.name}`.slice(0, 120),
      runType: "chain",
      sessionId: experimentId,
      referenceExampleId: exampleId,
      inputs: {
        check_id: check.id,
        suite: suite.id,
        suite_name: suite.name,
        assertion: check.name
      },
      outputs: {
        ok: check.ok,
        status: check.ok ? "PASS" : "FAIL",
        detail: check.detail || ""
      },
      metadata: {
        check_id: check.id,
        suite: suite.id,
        suite_name: suite.name,
        branch: git.branch,
        commit: git.commit
      },
      latencyMs: perCheckMs,
      error: check.ok ? null : (check.detail || "Assertion failed"),
      tags: ["deterministic", `suite:${suite.id}`, check.ok ? "pass" : "fail", git.commit]
    });

    let fbPassOk = false;
    let fbSuiteOk = false;
    if (runRes.remotePosted && runRes.runId) {
      const [fb1, fb2] = await Promise.all([
        postFeedback({
          runId: runRes.runId,
          traceId: runRes.traceId,
          key: "pass",
          score: check.ok ? 1 : 0,
          value: check.ok ? "PASS" : "FAIL",
          comment: check.detail || undefined
        }),
        postFeedback({
          runId: runRes.runId,
          traceId: runRes.traceId,
          key: "suite_score",
          score: suite.failed === 0 ? 1 : 0,
          value: `${suite.passed}/${suite.total}`,
          comment: `Suite ${suite.id} (${suite.name}): ${suite.passed}/${suite.total}`
        })
      ]);
      fbPassOk = fb1.ok;
      fbSuiteOk = fb2.ok;
    }

    return {
      checkId: check.id,
      ok: check.ok,
      runPosted: runRes.remotePosted,
      status: runRes.status ?? null,
      fbOk: fbPassOk && fbSuiteOk
    };
  });

  await finishExperiment(experimentId);

  const runsPosted = uploadResults.filter((r) => r.runPosted).length;
  const feedbackPosted = uploadResults.filter((r) => r.fbOk).length;

  console.log("5/5 Verifying LangSmith experiment ingestion...");
  await new Promise((r) => setTimeout(r, 2000));
  const summaryRes = await fetchProjectSummary({ sessionId: experimentId });
  const urls = langSmithUrls({ datasetId, experimentId });
  const totalSec = ((performance.now() - started) / 1000).toFixed(2);

  console.log("");
  console.log("=== LangSmith Deterministic Experiment Summary ===");
  console.log(`  Dataset:       ${DATASET_NAME}`);
  console.log(`  Dataset URL:   ${urls.dataset}`);
  console.log(`  Experiment:    ${experimentName}`);
  console.log(`  Experiment URL:${urls.experiment}`);
  console.log(`  Checks Passed: ${suiteReport.totals.passed}/${suiteReport.totals.total} (${((suiteReport.totals.passed / Math.max(1, suiteReport.totals.total)) * 100).toFixed(1)}%)`);
  console.log(`  Runs Uploaded: ${runsPosted}/${flatChecks.length} (HTTP 2xx) · Feedback Pairs Posted: ${feedbackPosted}/${flatChecks.length}`);
  if (summaryRes.ok && summaryRes.session) {
    console.log(`  LangSmith Verified: run_count=${summaryRes.session.run_count}, error_rate=${summaryRes.session.error_rate ?? 0}`);
  }
  console.log(`  Elapsed:       ${totalSec}s`);

  const allOk = suiteReport.ok && runsPosted === flatChecks.length && feedbackPosted === flatChecks.length;
  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error("eval-langsmith fatal error:", err?.message || err);
  process.exit(1);
});
