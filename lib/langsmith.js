// LangSmith tracing, cost telemetry, datasets, experiments & feedback for LemanThink / Prof Hoo (EPFL CS-500 Group 2).
// Zero external dependencies (Node 20+ ESM, built-in fetch). Never logs or leaks API keys or student PII.
// Automatically silent during `node --test` (NODE_TEST_CONTEXT) unless a custom fetchImpl is injected.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_ENDPOINT = "https://api.smith.langchain.com";
export const LANGSMITH_API_URL = `${DEFAULT_ENDPOINT}/runs`;
export const DEFAULT_PROJECT = "lemanthink-prof-hoo";
export const DEFAULT_TRACE_FILE = path.join(ROOT, "data", "eval_traces.jsonl");

const VALID_RUN_TYPES = new Set(["chain", "llm", "tool", "retriever", "embedding", "prompt", "parser"]);
// Preserve LLM token-count telemetry keys while redacting auth tokens, credentials, and student PII.
const TOKEN_METRIC_KEY_RE = /^(?:(?:prompt|completion|total|input|output|cached|reasoning|max)[_-]?tokens|token[_-]?usage|tokenUsage)$/i;
const SENSITIVE_KEY_RE = /(?:api[_-]?key|authorization|token|secret|password|email|sciper|student[_-]?name|phone)/i;

let autoDotEnvLoaded = false;

// Lightweight zero-dep .env loader. Only populates unset keys in targetEnv. Never prints or returns secret values.
export function loadDotEnv(filePath = path.join(ROOT, ".env"), targetEnv = process.env) {
  try {
    if (!existsSync(filePath)) return { found: false, filePath, loadedKeys: [] };
    const text = readFileSync(filePath, "utf8");
    const loadedKeys = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (targetEnv[key] === undefined || targetEnv[key] === "") {
        targetEnv[key] = val;
        loadedKeys.push(key);
      }
    }
    return { found: true, filePath, loadedKeys };
  } catch {
    return { found: false, filePath, loadedKeys: [] };
  }
}

export function isTestEnvironment(env = process.env) {
  return Boolean(env?.NODE_TEST_CONTEXT || (env === process.env && process.env.NODE_TEST_CONTEXT));
}

function maybeAutoLoadDotEnv(env) {
  if (env !== process.env || autoDotEnvLoaded || isTestEnvironment(env)) return;
  autoDotEnvLoaded = true;
  if (!env.LANGSMITH_API_KEY) {
    loadDotEnv(path.join(ROOT, ".env"), env);
  }
}

export function isLangSmithEnabled(env = process.env, { fetchImpl } = {}) {
  maybeAutoLoadDotEnv(env);
  if (String(env?.LANGSMITH_TRACING ?? "").trim().toLowerCase() === "false") return false;
  const key = env?.LANGSMITH_API_KEY;
  if (typeof key !== "string" || key.trim().length === 0) return false;
  const isCustomFetch = typeof fetchImpl === "function" && fetchImpl !== globalThis.fetch;
  if (isTestEnvironment(env) && !isCustomFetch) return false;
  return true;
}

export function resolveBaseEndpoint(env = process.env) {
  const raw = typeof env?.LANGSMITH_ENDPOINT === "string" && env.LANGSMITH_ENDPOINT.trim()
    ? env.LANGSMITH_ENDPOINT.trim().replace(/\/+$/, "")
    : DEFAULT_ENDPOINT;
  return raw.endsWith("/runs") ? raw.slice(0, -"/runs".length) : raw;
}

function resolveRunsEndpoint(env = process.env) {
  return `${resolveBaseEndpoint(env)}/runs`;
}

export function buildLangSmithHeaders(env = process.env) {
  const apiKey = String(env?.LANGSMITH_API_KEY || "").trim();
  const workspaceId = String(env?.LANGSMITH_WORKSPACE_ID || "").trim();
  return {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    ...(workspaceId ? { "X-Tenant-Id": workspaceId } : {})
  };
}

export function buildDottedOrder(startTimeMs, runId, parentDottedOrder = null) {
  const d = new Date(Number.isFinite(Number(startTimeMs)) ? Number(startTimeMs) : Date.now());
  const compact = d.toISOString().replace(/[-:]/g, "").replace(/\.(\d+)Z$/, (_, ms) => `${ms.padEnd(6, "0")}Z`);
  const seg = `${compact}${runId}`;
  return parentDottedOrder ? `${parentDottedOrder}.${seg}` : seg;
}

export function normalizeLangSmithProvider(provider = null, model = null) {
  const p = String(provider || "").trim().toLowerCase();
  const m = String(model || "").trim().toLowerCase();
  if (p === "gemini" || p === "google" || p === "google_genai" || m.startsWith("gemini")) return "google_genai";
  if (p === "openai" || m.startsWith("gpt-") || m.startsWith("o1") || m.startsWith("o3")) return "openai";
  if (p === "anthropic" || m.startsWith("claude")) return "anthropic";
  if (p === "groq") return "groq";
  if (p === "ollama") return "ollama";
  if (p === "openrouter") return "openrouter";
  return p || "custom";
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : null);
  const promptTokens = num(usage.promptTokens ?? usage.prompt_tokens ?? usage.inputTokens ?? usage.input_tokens);
  const completionTokens = num(usage.completionTokens ?? usage.completion_tokens ?? usage.outputTokens ?? usage.output_tokens);
  const totalRaw = num(usage.totalTokens ?? usage.total_tokens);
  if (promptTokens === null && completionTokens === null && totalRaw === null) return null;
  const p = promptTokens ?? 0;
  const c = completionTokens ?? 0;
  return { promptTokens: p, completionTokens: c, totalTokens: totalRaw ?? p + c };
}

// Recursively redacts credentials and student PII keys and breaks circular references.
export function sanitizeTracePayload(value, seen = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (depth > 8) return "[truncated]";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => sanitizeTracePayload(item, seen, depth + 1));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!TOKEN_METRIC_KEY_RE.test(k) && SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[redacted]";
    } else {
      out[k] = sanitizeTracePayload(v, seen, depth + 1);
    }
  }
  return out;
}

function appendLocalTrace(filePath, record) {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    appendFileSync(filePath, `${JSON.stringify(record)}\n`, "utf8");
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

async function langSmithJson(method, apiPath, { body = null, timeoutMs = 15000, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  try {
    if (!isLangSmithEnabled(env, { fetchImpl })) {
      return { ok: false, status: 0, data: null, error: "LangSmith disabled" };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, status: 0, data: null, error: "fetch unavailable" };
    }
    const url = `${resolveBaseEndpoint(env)}${apiPath}`;
    const res = await fetchImpl(url, {
      method,
      headers: buildLangSmithHeaders(env),
      ...(body !== null && body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text || null;
    }
    if (!res.ok) {
      const detail = typeof data === "object" && data?.detail ? String(data.detail) : String(text || "").slice(0, 240);
      return { ok: false, status: res.status, data, error: `HTTP ${res.status}${detail ? `: ${detail}` : ""}` };
    }
    return { ok: true, status: res.status, data, error: null };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err?.message || String(err) };
  }
}

export function langSmithUrls({ workspaceId = process.env.LANGSMITH_WORKSPACE_ID, projectId = null, datasetId = null, experimentId = null } = {}) {
  const ws = String(workspaceId || "").trim();
  const prefix = ws ? `https://smith.langchain.com/o/${ws}` : "https://smith.langchain.com";
  return {
    workspace: ws ? prefix : "https://smith.langchain.com",
    project: projectId ? `${prefix}/projects/p/${projectId}` : null,
    dataset: datasetId ? `${prefix}/datasets/${datasetId}` : null,
    experiment: datasetId && experimentId
      ? `${prefix}/datasets/${datasetId}/compare?selectedSessions=${experimentId}`
      : experimentId
        ? `${prefix}/projects/p/${experimentId}`
        : null
  };
}

// Records a single LLM, chain, or evaluation run with native LangSmith token & cost telemetry. Never throws.
export async function traceRun({
  runId: givenRunId = null,
  parentRunId = null,
  traceId: givenTraceId = null,
  dottedOrder: givenDottedOrder = null,
  parentDottedOrder = null,
  referenceExampleId = null,
  sessionId = null,
  name = "eval_run",
  runType = "chain",
  model = null,
  provider = null,
  usage = null,
  costUsd = null,
  costChf = null,
  inputs = {},
  outputs = {},
  metadata = {},
  startTime = null,
  endTime = null,
  latencyMs = 0,
  error = null,
  tags = [],
  projectName,
  traceFile = null,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    maybeAutoLoadDotEnv(env);
    const runId = givenRunId || randomUUID();
    const safeLatency = Number.isFinite(Number(latencyMs)) && Number(latencyMs) >= 0 ? Math.round(Number(latencyMs)) : 0;
    const endMs = endTime != null ? new Date(endTime).getTime() : Date.now();
    const startMs = startTime != null ? new Date(startTime).getTime() : Math.max(0, endMs - safeLatency);
    const traceId = givenTraceId || parentRunId || runId;
    const dottedOrder = givenDottedOrder || buildDottedOrder(startMs, runId, parentDottedOrder);
    const normalizedRunType = VALID_RUN_TYPES.has(String(runType).toLowerCase())
      ? String(runType).toLowerCase()
      : "chain";
    const sessionName = String(projectName || env?.LANGSMITH_PROJECT || DEFAULT_PROJECT).trim() || DEFAULT_PROJECT;
    const errorText = error ? String(error?.message || error).slice(0, 1000) : null;

    const isCustomFetch = typeof fetchImpl === "function" && fetchImpl !== globalThis.fetch;
    // Stay completely silent (no HTTP, no disk writes) during `npm test` unless caller injected fetchImpl or explicit traceFile.
    if (isTestEnvironment(env) && !isCustomFetch && !traceFile) {
      return {
        ok: true,
        mode: "noop",
        runId,
        traceId,
        dottedOrder,
        projectName: sessionName,
        remotePosted: false,
        traceFile: null,
        error: null
      };
    }

    const safeInputs = sanitizeTracePayload(inputs && typeof inputs === "object" ? inputs : { value: inputs });
    const safeOutputs = sanitizeTracePayload(outputs && typeof outputs === "object" ? outputs : { value: outputs });
    const safeMeta = sanitizeTracePayload(metadata && typeof metadata === "object" ? metadata : {});
    const safeTags = Array.isArray(tags) ? tags.filter(Boolean).map((t) => String(t)).slice(0, 20) : [];

    const normUsage = normalizeUsage(usage);
    const numUsd = costUsd !== null && costUsd !== undefined && Number.isFinite(Number(costUsd)) ? Number(Number(costUsd).toFixed(8)) : null;
    const numChf = costChf !== null && costChf !== undefined && Number.isFinite(Number(costChf)) ? Number(Number(costChf).toFixed(8)) : null;

    const extraMetadata = {
      ...safeMeta,
      latency_ms: safeLatency,
      tracer: "lemanthink-langsmith-zero-dep"
    };
    if (provider || model) {
      extraMetadata.ls_provider = normalizeLangSmithProvider(provider, model);
    }
    if (model) {
      extraMetadata.ls_model_name = String(model);
    }
    if (numUsd !== null) extraMetadata.estimated_cost_usd = numUsd;
    if (numChf !== null) extraMetadata.estimated_cost_chf = numChf;

    const extra = { metadata: extraMetadata };
    const enrichedOutputs = { ...safeOutputs };
    if (normUsage) {
      const tokenUsage = {
        prompt_tokens: normUsage.promptTokens,
        completion_tokens: normUsage.completionTokens,
        total_tokens: normUsage.totalTokens
      };
      extraMetadata.prompt_tokens = normUsage.promptTokens;
      extraMetadata.completion_tokens = normUsage.completionTokens;
      extraMetadata.total_tokens = normUsage.totalTokens;
      extra.tokens = tokenUsage;
      enrichedOutputs.usage_metadata = {
        input_tokens: normUsage.promptTokens,
        output_tokens: normUsage.completionTokens,
        total_tokens: normUsage.totalTokens
      };
      enrichedOutputs.llm_output = {
        ...(safeOutputs.llm_output && typeof safeOutputs.llm_output === "object" ? safeOutputs.llm_output : {}),
        ...(model ? { model_name: String(model) } : {}),
        token_usage: tokenUsage
      };
    }

    const payload = {
      id: runId,
      trace_id: traceId,
      dotted_order: dottedOrder,
      ...(parentRunId ? { parent_run_id: parentRunId } : {}),
      ...(referenceExampleId ? { reference_example_id: referenceExampleId } : {}),
      name: String(name || "eval_run").slice(0, 120),
      run_type: normalizedRunType,
      inputs: safeInputs,
      outputs: enrichedOutputs,
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      error: errorText,
      tags: safeTags,
      ...(sessionId ? { session_id: sessionId } : { session_name: sessionName }),
      extra
    };

    const enabled = isLangSmithEnabled(env, { fetchImpl });
    const effectiveTraceFile = traceFile || DEFAULT_TRACE_FILE;
    if (!enabled) {
      const localRecord = { ...payload, mode: "local", recorded_at: new Date(endMs).toISOString() };
      const localRes = appendLocalTrace(effectiveTraceFile, localRecord);
      return {
        ok: true,
        mode: localRes.ok ? "local" : "noop",
        runId,
        traceId,
        dottedOrder,
        projectName: sessionName,
        remotePosted: false,
        traceFile: localRes.ok ? effectiveTraceFile : null,
        error: localRes.ok ? null : localRes.error
      };
    }

    const endpoint = resolveRunsEndpoint(env);
    let remotePosted = false;
    let remoteStatus = null;
    let remoteError = null;

    if (typeof fetchImpl === "function") {
      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: buildLangSmithHeaders(env),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000)
        });
        remoteStatus = res?.status ?? null;
        if (res && res.ok) {
          remotePosted = true;
        } else {
          const detail = res?.text ? (await res.text().catch(() => "")).slice(0, 200) : "";
          remoteError = `HTTP ${res?.status ?? "unknown"}${detail ? `: ${detail}` : ""}`;
        }
      } catch (err) {
        remoteError = err?.message || String(err);
      }
    } else {
      remoteError = "fetch unavailable";
    }

    if (!remotePosted) {
      const fallbackRecord = {
        ...payload,
        mode: "local_fallback",
        remote_error: remoteError,
        recorded_at: new Date(endMs).toISOString()
      };
      const localRes = appendLocalTrace(effectiveTraceFile, fallbackRecord);
      return {
        ok: true,
        mode: localRes.ok ? "local_fallback" : "noop",
        runId,
        traceId,
        dottedOrder,
        projectName: sessionName,
        remotePosted: false,
        remoteStatus,
        remoteError,
        traceFile: localRes.ok ? effectiveTraceFile : null
      };
    }

    return {
      ok: true,
      mode: "langsmith",
      status: remoteStatus,
      runId,
      traceId,
      dottedOrder,
      projectName: sessionName,
      sessionId: sessionId || null,
      endpoint,
      remotePosted: true,
      traceFile: null
    };
  } catch (err) {
    return {
      ok: false,
      mode: "noop",
      runId: null,
      remotePosted: false,
      error: err?.message || String(err)
    };
  }
}

// Finds an existing LangSmith dataset by exact name, or creates it. Never throws.
export async function ensureDataset({
  name,
  description = "",
  dataType = "kv",
  metadata = null,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    maybeAutoLoadDotEnv(env);
    const listRes = await langSmithJson("GET", `/datasets?name=${encodeURIComponent(name)}`, { env, fetchImpl });
    if (listRes.ok && Array.isArray(listRes.data)) {
      const exact = listRes.data.find((d) => d?.name === name);
      if (exact) return { ok: true, created: false, dataset: exact, error: null };
    }
    const body = {
      name,
      description,
      data_type: dataType,
      ...(metadata ? { extra: { metadata: sanitizeTracePayload(metadata) } } : {})
    };
    const createRes = await langSmithJson("POST", "/datasets", { body, env, fetchImpl });
    if (!createRes.ok || !createRes.data?.id) {
      return { ok: false, created: false, dataset: null, error: createRes.error || "Failed to create dataset" };
    }
    return { ok: true, created: true, dataset: createRes.data, error: null };
  } catch (err) {
    return { ok: false, created: false, dataset: null, error: err?.message || String(err) };
  }
}

// Syncs examples into a LangSmith dataset matched by metadata.case_id. Returns { ok, map: Map<caseId, exampleId>, ... }.
export async function syncDatasetExamples(datasetId, examples = [], { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const map = new Map();
  const errors = [];
  let created = 0;
  let updated = 0;
  let unchanged = 0;

  try {
    maybeAutoLoadDotEnv(env);
    const existingByCaseId = new Map();
    let offset = 0;
    const limit = 100;
    for (;;) {
      const res = await langSmithJson("GET", `/examples?dataset=${encodeURIComponent(datasetId)}&limit=${limit}&offset=${offset}`, { env, fetchImpl });
      if (!res.ok || !Array.isArray(res.data)) {
        if (!res.ok) errors.push(res.error || "Failed to list examples");
        break;
      }
      for (const ex of res.data) {
        const cid = ex?.metadata?.case_id;
        if (cid) existingByCaseId.set(String(cid), ex);
      }
      if (res.data.length < limit) break;
      offset += limit;
    }

    for (const item of examples) {
      const caseId = String(item.caseId ?? item.metadata?.case_id ?? "").trim();
      if (!caseId) continue;
      const safeInputs = sanitizeTracePayload(item.inputs ?? {});
      const safeOutputs = sanitizeTracePayload(item.outputs ?? {});
      const safeMeta = sanitizeTracePayload({ ...(item.metadata || {}), case_id: caseId });

      const existing = existingByCaseId.get(caseId);
      if (!existing) {
        const createRes = await langSmithJson("POST", "/examples", {
          body: {
            dataset_id: datasetId,
            inputs: safeInputs,
            outputs: safeOutputs,
            metadata: safeMeta
          },
          env,
          fetchImpl
        });
        if (createRes.ok && createRes.data?.id) {
          map.set(caseId, createRes.data.id);
          created++;
        } else {
          errors.push(`create ${caseId}: ${createRes.error}`);
        }
      } else {
        const same = JSON.stringify(existing.inputs ?? {}) === JSON.stringify(safeInputs)
          && JSON.stringify(existing.outputs ?? {}) === JSON.stringify(safeOutputs)
          && JSON.stringify(existing.metadata ?? {}) === JSON.stringify(safeMeta);
        if (same) {
          map.set(caseId, existing.id);
          unchanged++;
        } else {
          const patchRes = await langSmithJson("PATCH", `/examples/${encodeURIComponent(existing.id)}`, {
            body: { inputs: safeInputs, outputs: safeOutputs, metadata: safeMeta },
            env,
            fetchImpl
          });
          if (patchRes.ok) {
            map.set(caseId, existing.id);
            updated++;
          } else {
            map.set(caseId, existing.id);
            errors.push(`update ${caseId}: ${patchRes.error}`);
          }
        }
      }
    }

    return { ok: errors.length === 0, map, created, updated, unchanged, errors };
  } catch (err) {
    return { ok: false, map, created, updated, unchanged, errors: [...errors, err?.message || String(err)] };
  }
}

// Creates a LangSmith Experiment (session linked to a reference dataset). Never throws.
export async function createExperiment({
  name,
  referenceDatasetId,
  description = "",
  metadata = {},
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    maybeAutoLoadDotEnv(env);
    const body = {
      name,
      reference_dataset_id: referenceDatasetId,
      description,
      start_time: new Date().toISOString(),
      extra: { metadata: sanitizeTracePayload(metadata) }
    };
    const res = await langSmithJson("POST", "/sessions", { body, env, fetchImpl });
    if (!res.ok || !res.data?.id) {
      return { ok: false, experiment: null, error: res.error || "Failed to create experiment" };
    }
    return { ok: true, experiment: res.data, error: null };
  } catch (err) {
    return { ok: false, experiment: null, error: err?.message || String(err) };
  }
}

// Marks an experiment session finished with end_time. Never throws.
export async function finishExperiment(sessionId, { endTime = new Date().toISOString(), env = process.env, fetchImpl = globalThis.fetch } = {}) {
  try {
    maybeAutoLoadDotEnv(env);
    if (!sessionId) return { ok: false, error: "sessionId required" };
    const res = await langSmithJson("PATCH", `/sessions/${encodeURIComponent(sessionId)}`, {
      body: { end_time: endTime },
      env,
      fetchImpl
    });
    return { ok: res.ok, data: res.data, error: res.error };
  } catch (err) {
    return { ok: false, data: null, error: err?.message || String(err) };
  }
}

// Posts structured evaluation feedback attached to a LangSmith run. Never throws.
export async function postFeedback({
  runId,
  traceId = null,
  key,
  score = null,
  value = null,
  comment = null,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    maybeAutoLoadDotEnv(env);
    if (!runId || !key) return { ok: false, feedback: null, error: "runId and key are required" };
    const hasScore = score !== null && score !== undefined && Number.isFinite(Number(score));
    // LangSmith enforces a maximum precision of 4 decimal places on numeric feedback scores.
    const roundedScore = hasScore ? Math.round(Number(score) * 10000) / 10000 : null;
    const body = {
      run_id: runId,
      ...(traceId ? { trace_id: traceId } : {}),
      key: String(key),
      ...(hasScore ? { score: roundedScore } : {}),
      ...(value !== null && value !== undefined ? { value } : {}),
      ...(comment ? { comment: String(comment).slice(0, 1000) } : {})
    };
    const res = await langSmithJson("POST", "/feedback", { body, env, fetchImpl });
    if (!res.ok) return { ok: false, feedback: null, error: res.error };
    return { ok: true, feedback: res.data, error: null };
  } catch (err) {
    return { ok: false, feedback: null, error: err?.message || String(err) };
  }
}

// Queries LangSmith's computed telemetry summary (run_count, latency, tokens, total_cost, error_rate) for a project or experiment.
export async function fetchProjectSummary({
  projectName = null,
  sessionId = null,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    maybeAutoLoadDotEnv(env);
    const targetName = String(projectName || env?.LANGSMITH_PROJECT || DEFAULT_PROJECT).trim();
    const qs = sessionId
      ? `id=${encodeURIComponent(sessionId)}&include_stats=true`
      : `name=${encodeURIComponent(targetName)}&include_stats=true`;
    const res = await langSmithJson("GET", `/sessions?${qs}`, { env, fetchImpl });
    if (!res.ok || !Array.isArray(res.data)) {
      return { ok: false, session: null, error: res.error || "Failed to fetch project summary" };
    }
    const found = sessionId
      ? res.data.find((s) => s?.id === sessionId) || res.data[0]
      : res.data.find((s) => s?.name === targetName) || res.data[0];
    if (!found) {
      return { ok: false, session: null, error: `Session not found: ${sessionId || targetName}` };
    }
    return {
      ok: true,
      session: {
        id: found.id,
        name: found.name,
        reference_dataset_id: found.reference_dataset_id ?? null,
        run_count: found.run_count ?? 0,
        latency_p50: found.latency_p50 ?? null,
        latency_p99: found.latency_p99 ?? null,
        first_token_p50: found.first_token_p50 ?? null,
        first_token_p99: found.first_token_p99 ?? null,
        total_tokens: found.total_tokens ?? 0,
        prompt_tokens: found.prompt_tokens ?? 0,
        completion_tokens: found.completion_tokens ?? 0,
        total_cost: found.total_cost ?? null,
        prompt_cost: found.prompt_cost ?? null,
        completion_cost: found.completion_cost ?? null,
        error_rate: found.error_rate ?? null,
        feedback_stats: found.feedback_stats ?? null
      },
      error: null
    };
  } catch (err) {
    return { ok: false, session: null, error: err?.message || String(err) };
  }
}

export default {
  DEFAULT_ENDPOINT,
  LANGSMITH_API_URL,
  DEFAULT_PROJECT,
  DEFAULT_TRACE_FILE,
  loadDotEnv,
  isTestEnvironment,
  isLangSmithEnabled,
  resolveBaseEndpoint,
  buildLangSmithHeaders,
  buildDottedOrder,
  normalizeLangSmithProvider,
  sanitizeTracePayload,
  langSmithUrls,
  traceRun,
  ensureDataset,
  syncDatasetExamples,
  createExperiment,
  finishExperiment,
  postFeedback,
  fetchProjectSummary
};
