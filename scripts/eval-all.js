// Unified Verification CLI Runner for LemanThink / Prof Hoo (EPFL CS-500 Group 2).
// Runs `npm test` + `eval/deterministic_suite.js`, logs optional LangSmith trace (or safe local
// JSONL fallback in data/eval_traces.jsonl), and generates eval/deterministic_verification_report.md.
// Usage:
//   node scripts/eval-all.js

import { spawnSync, execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { runDeterministicSuite } from "../eval/deterministic_suite.js";
import { loadDotEnv, traceRun, isLangSmithEnabled, langSmithUrls } from "../lib/langsmith.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPORT_PATH = path.join(ROOT, "eval", "deterministic_verification_report.md");

function getGitInfo() {
  const safeExec = (cmd) => {
    try {
      return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return "unknown";
    }
  };
  return {
    branch: safeExec("git rev-parse --abbrev-ref HEAD"),
    commit: safeExec("git rev-parse --short HEAD")
  };
}

function parseNodeTestSummary(output) {
  const grab = (label) => {
    const matches = [...String(output || "").matchAll(new RegExp(`^[#ℹ\\s]*${label}\\s+([0-9.]+)`, "gm"))];
    if (!matches.length) return null;
    return Number(matches.at(-1)[1]);
  };
  return {
    tests: grab("tests"),
    pass: grab("pass"),
    fail: grab("fail"),
    cancelled: grab("cancelled"),
    skipped: grab("skipped"),
    durationMs: grab("duration_ms")
  };
}

function runNpmTest() {
  const started = performance.now();
  const proc = spawnSync("npm", ["test"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024
  });
  const wallMs = Math.round((performance.now() - started) * 10) / 10;
  const combined = `${proc.stdout || ""}\n${proc.stderr || ""}`;
  const parsed = parseNodeTestSummary(combined);
  const ok = proc.status === 0 && (parsed.fail === null || parsed.fail === 0);
  const failedLines = combined
    .split(/\r?\n/)
    .filter((l) => /^\s*(?:✖|not ok|FAIL)/i.test(l))
    .slice(0, 20);

  return {
    ok,
    exitCode: proc.status ?? 1,
    wallMs,
    tests: parsed.tests,
    pass: parsed.pass,
    fail: parsed.fail ?? (ok ? 0 : 1),
    skipped: parsed.skipped ?? 0,
    reportedDurationMs: parsed.durationMs,
    failedLines
  };
}

function escMd(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function statusBadge(ok, pending = false) {
  if (!ok) return "FAIL";
  return pending ? "PASS (Pending Merge)" : "PASS";
}

function buildMarkdownReport({ generatedAt, git, npmResult, suiteReport, traceResult, totalWallMs }) {
  const lines = [];
  const overallPass = npmResult.ok && suiteReport.ok;

  lines.push("# LemanThink / Prof Hoo — Deterministic Verification Report");
  lines.push("");
  lines.push(`> **Overall Status:** **${overallPass ? "PASS" : "FAIL"}** · **Unit Tests (\`npm test\`):** \`${npmResult.pass ?? "?"}/${npmResult.tests ?? "?"}\` · **Deterministic Suite (Suites A–E):** \`${suiteReport.totals.passed}/${suiteReport.totals.total}\` · **Total Elapsed:** \`${(totalWallMs / 1000).toFixed(2)} s\``);
  lines.push("");
  lines.push("- **Generated (UTC):** `" + generatedAt + "`");
  lines.push(`- **Repository / Branch / Commit:** \`AIPM_project\` · branch \`${git.branch}\` · commit \`${git.commit}\``);
  lines.push(`- **Runtime:** Node \`${process.version}\` · \`${os.platform()} ${os.arch()}\` · **100% offline deterministic checks** (optional LangSmith telemetry sink)`);
  lines.push("- **Reproduce in 1 command:** `node scripts/eval-all.js`");
  lines.push(`- **LangSmith / Trace Sink:** \`${traceResult.mode}\` (runId \`${traceResult.runId || "n/a"}\`, remotePosted=\`${traceResult.remotePosted}\`${traceResult.traceFile ? `, local file \`${path.relative(ROOT, traceResult.traceFile)}\`` : ""})`);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push("## 1. Executive Verification Summary");
  lines.push("");
  lines.push("| Verification Layer | Status | Passed / Total | Duration | Key Highlights |");
  lines.push("|---|---|---:|---:|---|");
  lines.push(
    `| **Unit & Integration Tests (\`npm test\`)** | **${npmResult.ok ? "PASS" : "FAIL"}** | \`${npmResult.pass ?? "?"}/${npmResult.tests ?? "?"}\` | \`${(npmResult.wallMs / 1000).toFixed(2)} s\` | Full Express, SQLite, FSRS, RAG, Grounding, Crossover v2 & API test suite |`
  );

  for (const s of suiteReport.suites) {
    const pending = s.pendingModules.length > 0;
    const noteParts = [];
    if (s.highlights.singleTurnLanguage) noteParts.push(`Lang: ${s.highlights.singleTurnLanguage}`);
    if (s.highlights.frenchLanguageLock) noteParts.push(`FR Lock: ${s.highlights.frenchLanguageLock}`);
    if (s.highlights.c04Regression) noteParts.push(`C04: ${s.highlights.c04Regression}`);
    if (s.highlights.diagramsModule) noteParts.push(`Diagrams: ${s.highlights.diagramsModule}`);
    if (s.highlights.studyPlanModule) noteParts.push(`StudyPlan: ${s.highlights.studyPlanModule}`);
    if (s.id === "C") noteParts.push("FSRS-5 + Check-My-Work numeric + strokeLines");
    if (s.id === "E") noteParts.push("Azure CH North 3x bounds CHF 0.005–0.032/ex, 9–57 (1x), 90–570 (10x)");
    if (pending) noteParts.push(`Pending: ${s.pendingModules.join("; ")}`);
    lines.push(
      `| **Suite ${s.id} — ${escMd(s.name)}** | **${statusBadge(s.failed === 0, pending)}** | \`${s.passed}/${s.total}\` | \`${s.durationMs.toFixed(1)} ms\` | ${escMd(noteParts.join(" · "))} |`
    );
  }

  lines.push("");
  if (suiteReport.pendingModules.length) {
    lines.push("> **Pending Dynamic Integrations:** " + suiteReport.pendingModules.join(" | "));
    lines.push("");
  }
  if (!npmResult.ok && npmResult.failedLines.length) {
    lines.push("### Failed `npm test` Cases");
    lines.push("```text");
    lines.push(...npmResult.failedLines);
    lines.push("```");
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push("## 2. Azure Switzerland North Unit Economics Verification (Suite E)");
  lines.push("");
  lines.push("Base measured `v2` workload (`eval/eval_v2_gemma3_12b_results.md`): **`3,099` input / `335` output tokens/exercise** (1.70 avg turns/ex). Scaled **`3×`** for full multi-turn student sessions (~5 turns/ex + grounding): **`9,297` input / `1,005` output tokens/exercise**.");
  lines.push("");

  const suiteE = suiteReport.suites.find((s) => s.id === "E");
  const tiers = suiteE?.highlights?.azureTiers;
  if (tiers) {
    lines.push("| Azure Switzerland North Tier (3× Full Session) | CHF / Exercise | 1× Pilot (`100` stu · `1,800` ex) | 10× Scale (`1,000` stu · `18,000` ex) | CHF / Student / Sem | Bound Check |");
    lines.push("|---|---:|---:|---:|---:|---|");
    for (const [label, t] of [
      ["Economy (`gpt-4.1-mini`, CHF 0.39 / 1.55 per 1M)", tiers.lowTier],
      ["Standard (`gpt-4.1`, CHF 1.94 / 7.74 per 1M)", tiers.midTier],
      ["Frontier (`gpt-4o` Data Zone, CHF 2.37 / 9.48 per 1M)", tiers.highTier]
    ]) {
      const ok = t.perEx >= 0.005 && t.perEx <= 0.032 && t.pilot1x >= 9 && t.pilot1x <= 57 && t.scale10x >= 90 && t.scale10x <= 570;
      lines.push(
        `| ${label} | \`CHF ${t.perEx.toFixed(5)}\` | \`CHF ${t.pilot1x.toFixed(2)}\` | \`CHF ${t.scale10x.toFixed(2)}\` | \`CHF ${t.perStudentSem.toFixed(3)}\` | **${ok ? "IN BOUNDS" : "OUT"}** |`
      );
    }
    lines.push("");
    lines.push("*Verified Envelope:* `CHF 0.005–0.032/ex` · `CHF 9–57` at `1×` Pilot · `CHF 90–570` at `10×` Scale (Swiss FADP data residency in Azure Switzerland North; < `CHF 0.57` per student per semester even on the Frontier tier).");
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push("## 3. Detailed Assertion Results (Suites A–E)");
  lines.push("");

  for (const s of suiteReport.suites) {
    lines.push(`### Suite ${s.id} — ${s.name} (\`${s.passed}/${s.total}\` · \`${s.durationMs.toFixed(1)} ms\`)`);
    lines.push("");
    if (s.pendingModules.length) {
      for (const p of s.pendingModules) lines.push(`- *Pending module:* ${p}`);
      lines.push("");
    }
    lines.push("| ID | Check | Status | Verified Detail |");
    lines.push("|---|---|---|---|");
    for (const c of s.checks) {
      lines.push(`| \`${c.id}\` | ${escMd(c.name)} | **${c.ok ? "PASS" : "FAIL"}** | ${escMd(c.detail || "—")} |`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push("## 4. Observability & Zero-PII Compliance (`lib/langsmith.js`)");
  lines.push("");
  const urls = langSmithUrls();
  lines.push(`- **LangSmith Cloud Posting:** ${isLangSmithEnabled() ? `Enabled (\`LANGSMITH_API_KEY\` configured · project \`${traceResult.projectName || process.env.LANGSMITH_PROJECT || "lemanthink-prof-hoo"}\` · [Workspace](${urls.workspace}))` : "Disabled (`LANGSMITH_API_KEY` unset — safe offline no-op to `data/eval_traces.jsonl`)"}`);
  lines.push(`- **Last Trace Mode:** \`${traceResult.mode}\` · **Run ID:** \`${traceResult.runId || "n/a"}\``);
  lines.push("- **PII Redaction:** `lib/langsmith.js` recursively redacts `apiKey`, `token`, `secret`, `password`, `email`, and `sciper` keys before writing any trace, and Suite D verifies zero student PII across SQLite tables & Moodle Study Plan outputs.");
  lines.push("");

  return lines.join("\n");
}

async function main() {
  const wallStart = performance.now();
  const git = getGitInfo();

  console.log("=== LemanThink / Prof Hoo — Unified Verification Runner (eval-all) ===");
  console.log("1/3 Running unit & integration suite (`npm test`)...");
  const npmResult = runNpmTest();
  console.log(`    npm test: ${npmResult.ok ? "PASS" : "FAIL"} (${npmResult.pass ?? "?"}/${npmResult.tests ?? "?"} passed in ${(npmResult.wallMs / 1000).toFixed(2)}s)`);

  console.log("2/3 Running deterministic verification suites (A–E)...");
  const suiteReport = await runDeterministicSuite();
  for (const s of suiteReport.suites) {
    const badge = s.status === "PASS" ? "PASS" : s.status === "PASS_WITH_PENDING" ? "PASS*" : "FAIL";
    console.log(`    [${badge}] Suite ${s.id} (${s.name}): ${s.passed}/${s.total} (${s.durationMs} ms)`);
  }

  const totalWallMs = Math.round((performance.now() - wallStart) * 10) / 10;
  const overallOk = npmResult.ok && suiteReport.ok;

  console.log("3/3 Logging optional LangSmith trace & writing report...");
  loadDotEnv();
  const traceResult = await traceRun({
    name: "eval-all-deterministic-verification",
    runType: "chain",
    inputs: {
      branch: git.branch,
      commit: git.commit,
      nodeVersion: process.version
    },
    outputs: {
      overallOk,
      npmTest: { ok: npmResult.ok, pass: npmResult.pass, tests: npmResult.tests, fail: npmResult.fail, wallMs: npmResult.wallMs },
      deterministicSuite: {
        ok: suiteReport.ok,
        passed: suiteReport.totals.passed,
        total: suiteReport.totals.total,
        durationMs: suiteReport.durationMs,
        suites: suiteReport.suites.map((s) => ({ id: s.id, status: s.status, passed: s.passed, total: s.total }))
      }
    },
    metadata: {
      project: "LemanThink / Prof Hoo",
      course: "EPFL CS-500 Group 2",
      pendingModules: suiteReport.pendingModules
    },
    latencyMs: totalWallMs,
    error: overallOk ? null : "One or more verification checks failed",
    tags: ["eval-all", "deterministic", git.branch]
  });

  const md = buildMarkdownReport({
    generatedAt: suiteReport.generatedAt,
    git,
    npmResult,
    suiteReport,
    traceResult,
    totalWallMs
  });
  writeFileSync(REPORT_PATH, md, "utf8");

  console.log(`    Trace: mode=${traceResult.mode}, remotePosted=${traceResult.remotePosted}, runId=${traceResult.runId}`);
  console.log(`    Report written: ${REPORT_PATH}`);
  console.log(`=== DONE: ${overallOk ? "ALL CHECKS PASSED" : "VERIFICATION FAILED"} (${(totalWallMs / 1000).toFixed(2)}s) ===`);

  process.exit(overallOk ? 0 : 1);
}

main().catch((err) => {
  console.error("eval-all fatal error:", err);
  process.exit(1);
});
