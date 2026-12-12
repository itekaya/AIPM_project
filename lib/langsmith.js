// Optional LangSmith run tracer for LemanThink / Prof Hoo (EPFL CS-500 Group 2).
// Zero external dependencies (Node 20+ ESM). Posts runs to https://api.smith.langchain.com/runs
// ONLY when process.env.LANGSMITH_API_KEY is set; otherwise safely records a zero-PII JSONL entry
// to data/eval_traces.jsonl without ever throwing or breaking offline runs.

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const LANGSMITH_API_URL = "https://api.smith.langchain.com/runs";
export const DEFAULT_PROJECT = "lemanthink-prof-hoo";
export const DEFAULT_TRACE_FILE = path.join(ROOT, "data", "eval_traces.jsonl");

const VALID_RUN_TYPES = new Set(["chain", "llm", "tool", "retriever", "embedding", "prompt", "parser"]);
const SENSITIVE_KEY_RE = /(?:api[_-]?key|authorization|token|secret|password|email|sciper)/i;

export function isLangSmithEnabled(env = process.env) {
  const key = env?.LANGSMITH_API_KEY;
  return typeof key === "string" && key.trim().length > 0;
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
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[redacted]";
    } else {
      out[k] = sanitizeTracePayload(v, seen, depth + 1);
    }
  }
  return out;
}

function resolveRunsEndpoint(env = process.env) {
  const base = typeof env?.LANGSMITH_ENDPOINT === "string" && env.LANGSMITH_ENDPOINT.trim()
    ? env.LANGSMITH_ENDPOINT.trim().replace(/\/+$/, "")
    : null;
  if (!base) return LANGSMITH_API_URL;
  return base.endsWith("/runs") ? base : `${base}/runs`;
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

// Records a single evaluation or verification run. Never throws.
export async function traceRun({
  name = "eval_run",
  runType = "chain",
  inputs = {},
  outputs = {},
  metadata = {},
  latencyMs = 0,
  error = null,
  tags = [],
  projectName,
  traceFile = DEFAULT_TRACE_FILE,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  try {
    const runId = randomUUID();
    const safeLatency = Number.isFinite(Number(latencyMs)) && Number(latencyMs) >= 0 ? Math.round(Number(latencyMs)) : 0;
    const endMs = Date.now();
    const startMs = Math.max(0, endMs - safeLatency);
    const normalizedRunType = VALID_RUN_TYPES.has(String(runType).toLowerCase())
      ? String(runType).toLowerCase()
      : "chain";
    const sessionName = String(projectName || env?.LANGSMITH_PROJECT || DEFAULT_PROJECT).trim() || DEFAULT_PROJECT;
    const errorText = error ? String(error?.message || error).slice(0, 1000) : null;

    const safeInputs = sanitizeTracePayload(inputs && typeof inputs === "object" ? inputs : { value: inputs });
    const safeOutputs = sanitizeTracePayload(outputs && typeof outputs === "object" ? outputs : { value: outputs });
    const safeMeta = sanitizeTracePayload(metadata && typeof metadata === "object" ? metadata : {});
    const safeTags = Array.isArray(tags) ? tags.map((t) => String(t)).slice(0, 20) : [];

    const payload = {
      id: runId,
      name: String(name || "eval_run").slice(0, 120),
      run_type: normalizedRunType,
      inputs: safeInputs,
      outputs: safeOutputs,
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      error: errorText,
      tags: safeTags,
      session_name: sessionName,
      extra: {
        metadata: {
          ...safeMeta,
          latency_ms: safeLatency,
          tracer: "lemanthink-langsmith-zero-dep"
        }
      }
    };

    const enabled = isLangSmithEnabled(env);
    if (!enabled) {
      const localRecord = { ...payload, mode: "local", recorded_at: new Date(endMs).toISOString() };
      const localRes = appendLocalTrace(traceFile, localRecord);
      return {
        ok: true,
        mode: localRes.ok ? "local" : "noop",
        runId,
        projectName: sessionName,
        remotePosted: false,
        traceFile: localRes.ok ? traceFile : null,
        error: localRes.ok ? null : localRes.error
      };
    }

    const endpoint = resolveRunsEndpoint(env);
    const apiKey = String(env.LANGSMITH_API_KEY).trim();
    let remotePosted = false;
    let remoteError = null;

    if (typeof fetchImpl === "function") {
      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000)
        });
        if (res && res.ok) {
          remotePosted = true;
        } else {
          remoteError = `HTTP ${res?.status ?? "unknown"}`;
        }
      } catch (err) {
        remoteError = err?.message || String(err);
      }
    } else {
      remoteError = "fetch unavailable";
    }

    // Always keep a local audit trail when remote posting fails (and optionally mirror metadata).
    if (!remotePosted) {
      const fallbackRecord = {
        ...payload,
        mode: "local_fallback",
        remote_error: remoteError,
        recorded_at: new Date(endMs).toISOString()
      };
      const localRes = appendLocalTrace(traceFile, fallbackRecord);
      return {
        ok: true,
        mode: localRes.ok ? "local_fallback" : "noop",
        runId,
        projectName: sessionName,
        remotePosted: false,
        remoteError,
        traceFile: localRes.ok ? traceFile : null
      };
    }

    return {
      ok: true,
      mode: "langsmith",
      runId,
      projectName: sessionName,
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

export default {
  LANGSMITH_API_URL,
  DEFAULT_PROJECT,
  DEFAULT_TRACE_FILE,
  isLangSmithEnabled,
  sanitizeTracePayload,
  traceRun
};
