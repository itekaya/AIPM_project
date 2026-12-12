// Offline unit tests for lib/langsmith.js (mocked fetchImpl — zero live HTTP calls).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadDotEnv,
  isLangSmithEnabled,
  sanitizeTracePayload,
  buildLangSmithHeaders,
  buildDottedOrder,
  normalizeLangSmithProvider,
  langSmithUrls,
  traceRun,
  ensureDataset,
  syncDatasetExamples,
  createExperiment,
  finishExperiment,
  postFeedback,
  fetchProjectSummary
} from "../lib/langsmith.js";

function makeMockResponse(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return text; },
    async json() { return JSON.parse(text); }
  };
}

test("loadDotEnv parses quotes, comments, export prefix, and never overwrites existing env vars", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lt-env-test-"));
  const file = path.join(dir, ".env");
  try {
    writeFileSync(file, [
      "# comment line",
      "EXISTING_KEY=from_file",
      "export QUOTED_VAL=\"hello world\"",
      "SINGLE_VAL='epfl-cs500'",
      "PLAIN_VAL=12345"
    ].join("\n"), "utf8");

    const target = { EXISTING_KEY: "already_set" };
    const res = loadDotEnv(file, target);
    assert.equal(res.found, true);
    assert.equal(target.EXISTING_KEY, "already_set");
    assert.equal(target.QUOTED_VAL, "hello world");
    assert.equal(target.SINGLE_VAL, "epfl-cs500");
    assert.equal(target.PLAIN_VAL, "12345");
    assert.ok(!res.loadedKeys.includes("EXISTING_KEY"));
    assert.equal(loadDotEnv(path.join(dir, "missing.env"), target).found, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizeTracePayload redacts PII & auth secrets while preserving LLM token usage metrics", () => {
  const circular = { safe: "ok" };
  circular.self = circular;
  const out = sanitizeTracePayload({
    email: "alice@epfl.ch",
    studentEmail: "bob@epfl.ch",
    studentName: "Alice Dupont",
    sciper: "314159",
    apiKey: "fake-key",
    authorization: "Bearer xyz",
    token: "secret-auth-token",
    access_token: "secret-access",
    password: "pw",
    prompt_tokens: 1200,
    completion_tokens: 300,
    total_tokens: 1500,
    input_tokens: 1200,
    output_tokens: 300,
    promptTokens: 1200,
    token_usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 },
    circular
  });

  assert.equal(out.email, "[redacted]");
  assert.equal(out.studentEmail, "[redacted]");
  assert.equal(out.studentName, "[redacted]");
  assert.equal(out.sciper, "[redacted]");
  assert.equal(out.apiKey, "[redacted]");
  assert.equal(out.authorization, "[redacted]");
  assert.equal(out.token, "[redacted]");
  assert.equal(out.access_token, "[redacted]");
  assert.equal(out.password, "[redacted]");
  assert.equal(out.prompt_tokens, 1200);
  assert.equal(out.completion_tokens, 300);
  assert.equal(out.total_tokens, 1500);
  assert.equal(out.input_tokens, 1200);
  assert.equal(out.output_tokens, 300);
  assert.equal(out.promptTokens, 1200);
  assert.deepEqual(out.token_usage, { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 });
  assert.equal(out.circular.self, "[circular]");
});

test("test-mode silence blocks automatic remote posting without custom fetchImpl, and respects LANGSMITH_TRACING=false", async () => {
  const fakeEnv = {
    LANGSMITH_API_KEY: "lsv2_test_key",
    LANGSMITH_WORKSPACE_ID: "ws-123",
    NODE_TEST_CONTEXT: "child-v8"
  };
  assert.equal(isLangSmithEnabled(fakeEnv), false);

  // Without custom fetchImpl in test mode -> silent noop (no HTTP, no disk write)
  const noopRes = await traceRun({ name: "silent_in_tests", env: fakeEnv });
  assert.equal(noopRes.ok, true);
  assert.equal(noopRes.mode, "noop");
  assert.equal(noopRes.remotePosted, false);
  assert.equal(noopRes.traceFile, null);

  // With LANGSMITH_TRACING=false -> disabled even with a custom fetchImpl
  let called = 0;
  const mockFetch = async () => {
    called++;
    return makeMockResponse(202, { message: "Run created" });
  };
  const disabledEnv = { ...fakeEnv, LANGSMITH_TRACING: "false" };
  assert.equal(isLangSmithEnabled(disabledEnv, { fetchImpl: mockFetch }), false);
  const dir = mkdtempSync(path.join(os.tmpdir(), "lt-disabled-"));
  try {
    const tmpTrace = path.join(dir, "trace.jsonl");
    const res = await traceRun({ name: "disabled_trace", env: disabledEnv, traceFile: tmpTrace, fetchImpl: mockFetch });
    assert.equal(called, 0);
    assert.equal(res.mode, "local");
    assert.equal(res.remotePosted, false);
    assert.ok(readFileSync(tmpTrace, "utf8").includes("disabled_trace"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("traceRun sends X-Tenant-Id workspace header, native token usage & USD/CHF cost metadata", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    return makeMockResponse(202, { message: "Run created" });
  };

  const env = {
    LANGSMITH_API_KEY: "lsv2_mock_key",
    LANGSMITH_ENDPOINT: "https://api.smith.langchain.com",
    LANGSMITH_WORKSPACE_ID: "c4f72502-b7a0-4dcc-95d2-47211432f8bb",
    LANGSMITH_PROJECT: "lemanthink-prof-hoo",
    LANGSMITH_TRACING: "true"
  };

  const parentOrder = buildDottedOrder(Date.now() - 1000, "parent-1");
  const res = await traceRun({
    runId: "child-1",
    parentRunId: "parent-1",
    traceId: "parent-1",
    parentDottedOrder: parentOrder,
    referenceExampleId: "ex-42",
    sessionId: "sess-99",
    name: "tutor:tutor",
    runType: "llm",
    model: "gemini-3.5-flash",
    provider: "gemini",
    usage: { promptTokens: 1500, completionTokens: 250, totalTokens: 1750 },
    costUsd: 0.000394,
    costChf: 0.000347,
    latencyMs: 620,
    inputs: { feature: "tutor", email: "student@epfl.ch" },
    outputs: { ok: true, chars: 420 },
    metadata: { courseId: "c1", sciper: "999999" },
    tags: ["tutor", "gemini-3.5-flash"],
    env,
    fetchImpl: mockFetch
  });

  assert.equal(res.ok, true);
  assert.equal(res.mode, "langsmith");
  assert.equal(res.remotePosted, true);
  assert.equal(calls.length, 1);

  const req = calls[0];
  assert.equal(req.url, "https://api.smith.langchain.com/runs");
  assert.equal(req.headers["x-api-key"], "lsv2_mock_key");
  assert.equal(req.headers["X-Tenant-Id"], "c4f72502-b7a0-4dcc-95d2-47211432f8bb");
  assert.equal(req.body.id, "child-1");
  assert.equal(req.body.parent_run_id, "parent-1");
  assert.equal(req.body.trace_id, "parent-1");
  assert.ok(req.body.dotted_order.startsWith(`${parentOrder}.`));
  assert.equal(req.body.reference_example_id, "ex-42");
  assert.equal(req.body.session_id, "sess-99");
  assert.equal(req.body.session_name, undefined);
  assert.equal(req.body.inputs.email, "[redacted]");
  assert.equal(req.body.extra.metadata.sciper, "[redacted]");
  assert.equal(req.body.extra.metadata.ls_provider, "google_genai");
  assert.equal(req.body.extra.metadata.ls_model_name, "gemini-3.5-flash");
  assert.equal(req.body.extra.metadata.estimated_cost_usd, 0.000394);
  assert.equal(req.body.extra.metadata.estimated_cost_chf, 0.000347);
  assert.equal(req.body.extra.metadata.prompt_tokens, 1500);
  assert.equal(req.body.extra.metadata.completion_tokens, 250);
  assert.equal(req.body.extra.metadata.total_tokens, 1750);
  assert.deepEqual(req.body.outputs.llm_output.token_usage, {
    prompt_tokens: 1500,
    completion_tokens: 250,
    total_tokens: 1750
  });
  assert.deepEqual(req.body.outputs.usage_metadata, {
    input_tokens: 1500,
    output_tokens: 250,
    total_tokens: 1750
  });
  assert.deepEqual(req.body.extra.tokens, {
    prompt_tokens: 1500,
    completion_tokens: 250,
    total_tokens: 1750
  });
});

test("dataset, example sync, experiment, feedback & project summary REST helpers work cleanly offline", async () => {
  const requests = [];
  const mockFetch = async (url, init) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(init.body) : null;
    requests.push({ method, url, headers: init?.headers || {}, body });

    if (method === "GET" && url.includes("/datasets?name=")) {
      return makeMockResponse(200, []);
    }
    if (method === "POST" && url.endsWith("/datasets")) {
      return makeMockResponse(200, { id: "ds-1", name: body.name });
    }
    if (method === "GET" && url.includes("/examples?dataset=ds-1")) {
      return makeMockResponse(200, [
        { id: "ex-1", inputs: { q: "A" }, outputs: { expect: "1" }, metadata: { case_id: "A01" } },
        { id: "ex-2", inputs: { q: "OLD" }, outputs: { expect: "2" }, metadata: { case_id: "A02" } }
      ]);
    }
    if (method === "PATCH" && url.endsWith("/examples/ex-2")) {
      return makeMockResponse(200, { id: "ex-2" });
    }
    if (method === "POST" && url.endsWith("/examples")) {
      return makeMockResponse(200, { id: "ex-3" });
    }
    if (method === "POST" && url.endsWith("/sessions")) {
      return makeMockResponse(200, { id: "exp-1", name: body.name, reference_dataset_id: body.reference_dataset_id });
    }
    if (method === "PATCH" && url.endsWith("/sessions/exp-1")) {
      return makeMockResponse(200, { id: "exp-1", end_time: body.end_time });
    }
    if (method === "POST" && url.endsWith("/feedback")) {
      return makeMockResponse(200, { id: "fb-1", key: body.key, score: body.score });
    }
    if (method === "GET" && url.includes("/sessions?name=lemanthink-prof-hoo")) {
      return makeMockResponse(200, [{
        id: "proj-1",
        name: "lemanthink-prof-hoo",
        run_count: 30,
        latency_p50: 1.2,
        latency_p99: 2.8,
        total_tokens: 45000,
        prompt_tokens: 38000,
        completion_tokens: 7000,
        total_cost: 0.015,
        error_rate: 0
      }]);
    }
    return makeMockResponse(404, { detail: "not found" });
  };

  const env = {
    LANGSMITH_API_KEY: "lsv2_mock_key",
    LANGSMITH_WORKSPACE_ID: "ws-abc",
    LANGSMITH_ENDPOINT: "https://api.smith.langchain.com",
    LANGSMITH_PROJECT: "lemanthink-prof-hoo"
  };

  const dsRes = await ensureDataset({ name: "LemanThink Test Dataset", description: "desc", env, fetchImpl: mockFetch });
  assert.equal(dsRes.ok, true);
  assert.equal(dsRes.created, true);
  assert.equal(dsRes.dataset.id, "ds-1");

  const syncRes = await syncDatasetExamples("ds-1", [
    { caseId: "A01", inputs: { q: "A" }, outputs: { expect: "1" } },
    { caseId: "A02", inputs: { q: "NEW" }, outputs: { expect: "2" } },
    { caseId: "A03", inputs: { q: "C" }, outputs: { expect: "3" } }
  ], { env, fetchImpl: mockFetch });
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.unchanged, 1);
  assert.equal(syncRes.updated, 1);
  assert.equal(syncRes.created, 1);
  assert.equal(syncRes.map.get("A01"), "ex-1");
  assert.equal(syncRes.map.get("A02"), "ex-2");
  assert.equal(syncRes.map.get("A03"), "ex-3");

  const expRes = await createExperiment({
    name: "exp-demo",
    referenceDatasetId: "ds-1",
    description: "demo",
    metadata: { model: "gemini-3.5-flash" },
    env,
    fetchImpl: mockFetch
  });
  assert.equal(expRes.ok, true);
  assert.equal(expRes.experiment.id, "exp-1");

  const fbRes = await postFeedback({ runId: "run-1", traceId: "run-1", key: "cost_usd", score: 0.000372, value: 0.000372, comment: "PASS", env, fetchImpl: mockFetch });
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.feedback.id, "fb-1");
  assert.equal(fbRes.feedback.score, 0.0004, "LangSmith feedback score is rounded to max 4 decimal places");

  const endRes = await finishExperiment("exp-1", { env, fetchImpl: mockFetch });
  assert.equal(endRes.ok, true);

  const summaryRes = await fetchProjectSummary({ projectName: "lemanthink-prof-hoo", env, fetchImpl: mockFetch });
  assert.equal(summaryRes.ok, true);
  assert.equal(summaryRes.session.run_count, 30);
  assert.equal(summaryRes.session.total_tokens, 45000);
  assert.equal(summaryRes.session.total_cost, 0.015);
  assert.equal(summaryRes.session.error_rate, 0);

  // Every request carried X-Tenant-Id workspace header
  assert.ok(requests.every((r) => r.headers["X-Tenant-Id"] === "ws-abc" && r.headers["x-api-key"] === "lsv2_mock_key"));
});

test("buildLangSmithHeaders, normalizeLangSmithProvider & langSmithUrls helpers", () => {
  const hdrs = buildLangSmithHeaders({ LANGSMITH_API_KEY: "k", LANGSMITH_WORKSPACE_ID: "ws-1" });
  assert.equal(hdrs["x-api-key"], "k");
  assert.equal(hdrs["X-Tenant-Id"], "ws-1");
  assert.equal(normalizeLangSmithProvider("gemini", "gemini-3.5-flash"), "google_genai");
  assert.equal(normalizeLangSmithProvider("groq", "qwen/qwen3.8-27b"), "groq");
  assert.equal(normalizeLangSmithProvider(null, "gpt-4.1-mini"), "openai");

  const urls = langSmithUrls({ workspaceId: "ws-1", projectId: "p-1", datasetId: "d-1", experimentId: "e-1" });
  assert.equal(urls.dataset, "https://smith.langchain.com/o/ws-1/datasets/d-1");
  assert.equal(urls.experiment, "https://smith.langchain.com/o/ws-1/datasets/d-1/compare?selectedSessions=e-1");
  assert.equal(urls.project, "https://smith.langchain.com/o/ws-1/projects/p/p-1");
});
