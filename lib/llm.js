// LLM layer: every model call goes through here (prompt module + role + feature tag).
// Adds JSON validation with one retry, a result cache and a per-call token log in SQLite.
import { createHash } from "node:crypto";
import { replyText, extractJson } from "./json.js";

export class LlmError extends Error {
  constructor(message, { status = 502, code = "invalid_output", meta = null, errors = null } = {}) {
    super(message);
    this.name = "LlmError";
    this.status = status;
    this.code = code;
    this.meta = meta;
    this.errors = errors;
  }
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

function countImages(messages) {
  let n = 0;
  for (const m of messages) {
    if (Array.isArray(m.content)) n += m.content.filter((p) => p?.type === "image_url").length;
  }
  return n;
}

// Sums the token usage of several requests; null when none reported any.
function addUsage(a, b) {
  if (!a && !b) return null;
  const keys = ["promptTokens", "completionTokens", "totalTokens"];
  return Object.fromEntries(keys.map((k) => [k, (a?.[k] || 0) + (b?.[k] || 0)]));
}

export function createLlm({ pool, storage, logger = console, now = () => Date.now() }) {
  const { db } = storage;
  const insertCall = db.prepare(`INSERT INTO llm_calls
    (at, feature, prompt_id, prompt_version, role, model, key_label, prompt_tokens, completion_tokens, ms, cached, ok, error, course_id)
    VALUES (@at, @feature, @promptId, @promptVersion, @role, @model, @keyLabel, @promptTokens, @completionTokens, @ms, @cached, @ok, @error, @courseId)`);
  const getCache = db.prepare("SELECT value, model FROM llm_cache WHERE key = ?");
  const putCache = db.prepare(`INSERT OR REPLACE INTO llm_cache (key, prompt_id, prompt_version, value, model, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`);

  function logCall(row) {
    try {
      insertCall.run({
        at: now(), feature: "unknown", promptId: null, promptVersion: null, role: null, model: null, keyLabel: null,
        promptTokens: 0, completionTokens: 0, ms: 0, cached: 0, ok: 1, error: null, courseId: null, ...row
      });
    } catch (err) {
      logger.error?.("[llm] could not write the call log:", err?.message);
    }
  }

  // One pool.chat call, logged (ok or not). Returns { data, meta } or throws LlmError.
  async function chat(prompt, messages, ctx) {
    const started = Date.now();
    const base = { feature: ctx.feature, promptId: prompt.id, promptVersion: prompt.version, role: ctx.role, courseId: ctx.courseId };
    try {
      const res = await pool.chat(
        { messages, temperature: ctx.temperature, max_tokens: ctx.maxTokens },
        { role: ctx.role, images: ctx.images }
      );
      logCall({
        ...base,
        model: res.meta?.model ?? null,
        keyLabel: res.meta?.keyLabel ?? null,
        promptTokens: res.meta?.usage?.promptTokens || 0,
        completionTokens: res.meta?.usage?.completionTokens || 0,
        ms: Date.now() - started
      });
      return res;
    } catch (err) {
      logCall({ ...base, ms: Date.now() - started, ok: 0, error: String(err?.message || err).slice(0, 300) });
      if (err instanceof LlmError) throw err;
      throw new LlmError(err?.message || "The model request failed.", { status: err?.status || 502, code: err?.code || "provider_error", meta: err?.meta || null });
    }
  }

  function settings(prompt, opts) {
    return {
      role: opts.role ?? prompt.role ?? "tutor",
      feature: opts.feature ?? prompt.feature ?? "unknown",
      temperature: opts.temperature ?? prompt.temperature ?? 0.3,
      maxTokens: opts.maxTokens ?? prompt.maxTokens ?? 2000,
      courseId: opts.courseId ?? null
    };
  }

  function buildMessages(prompt, input) {
    const system = typeof prompt.system === "function" ? prompt.system(input) : prompt.system;
    const user = typeof prompt.user === "function" ? prompt.user(input) : prompt.user;
    return [
      { role: "system", content: system },
      { role: "user", content: user }
    ];
  }

  function cacheKey(prompt, ctx, messages, extra) {
    const signature = (pool.roles?.[ctx.role] || []).map((c) => `${c.provider}/${c.model}`).join(",");
    return sha256([`${prompt.id}@${prompt.version}`, ctx.role, signature, ctx.temperature, JSON.stringify(messages), extra].join("|"));
  }

  async function callJson(prompt, input, opts = {}) {
    const ctx = { ...settings(prompt, opts), cache: opts.cache !== false };
    const messages = buildMessages(prompt, input);
    ctx.images = countImages(messages);
    const key = ctx.cache ? cacheKey(prompt, ctx, messages, opts.cacheKeyExtra || "") : null;

    if (key) {
      const hit = getCache.get(key);
      if (hit) {
        try {
          const value = JSON.parse(hit.value);
          logCall({ feature: ctx.feature, promptId: prompt.id, promptVersion: prompt.version, role: ctx.role, model: hit.model, cached: 1, courseId: ctx.courseId });
          return { value, meta: { model: hit.model, keyLabel: null, usage: null, cached: true, switches: [] } };
        } catch {
          // Unreadable cache row: ignore it and ask the model again.
        }
      }
    }

    const first = await chat(prompt, messages, ctx);
    const text1 = replyText(first.data);
    const check = (text) => {
      const obj = extractJson(text, { requireKey: prompt.requireKey === undefined ? "reply" : prompt.requireKey });
      return prompt.validate ? prompt.validate(obj, input) : obj == null ? { ok: false, errors: ["the reply is not a JSON object"] } : { ok: true, value: obj };
    };
    let result = check(text1);
    let meta = { ...first.meta, cached: false };

    if (!result.ok) {
      const retryMessages = [
        ...messages,
        { role: "assistant", content: text1.slice(0, 6000) || "(empty reply)" },
        {
          role: "user",
          content: `That reply could not be used: ${result.errors.slice(0, 5).join("; ")}. Return only one JSON object in the required format, with no other text.`
        }
      ];
      let second;
      try {
        second = await chat(prompt, retryMessages, ctx);
      } catch (err) {
        if (err.meta) err.meta.switches = [...(first.meta.switches || []), ...(err.meta.switches || [])];
        throw err;
      }
      meta = {
        ...second.meta,
        cached: false,
        switches: [...(first.meta.switches || []), ...(second.meta.switches || [])],
        usage: addUsage(first.meta.usage, second.meta.usage)
      };
      result = check(replyText(second.data));
      if (!result.ok) {
        throw new LlmError(`The model reply was not in the expected format after one retry (${result.errors[0]}).`, {
          status: 502, code: "invalid_output", meta, errors: result.errors
        });
      }
    }

    if (key) putCache.run(key, prompt.id, prompt.version, JSON.stringify(result.value), meta.model ?? null, now());
    return { value: result.value, meta };
  }

  async function callText(prompt, input, opts = {}) {
    const ctx = { ...settings(prompt, opts), cache: opts.cache !== false };
    const messages = buildMessages(prompt, input);
    ctx.images = countImages(messages);
    const key = ctx.cache ? cacheKey(prompt, ctx, messages, opts.cacheKeyExtra || "") : null;

    if (key) {
      const hit = getCache.get(key);
      if (hit) {
        logCall({ feature: ctx.feature, promptId: prompt.id, promptVersion: prompt.version, role: ctx.role, model: hit.model, cached: 1, courseId: ctx.courseId });
        return { text: JSON.parse(hit.value), meta: { model: hit.model, keyLabel: null, usage: null, cached: true, switches: [] } };
      }
    }
    const res = await chat(prompt, messages, ctx);
    const text = replyText(res.data);
    if (key) putCache.run(key, prompt.id, prompt.version, JSON.stringify(text), res.meta?.model ?? null, now());
    return { text, meta: { ...res.meta, cached: false } };
  }

  // Embeds texts in batches of 64. Returns { vectors, model }.
  // Each text's vector is cached in llm_cache (key: embed|model|text, value: base64 Float32), so only new texts reach the pool.
  async function embed(texts, opts = {}) {
    const feature = opts.feature ?? "embed";
    const role = opts.role ?? "embed";
    const first = (pool.roles?.[role] || [])[0];
    const cacheModel = first ? `${first.provider}/${first.model}` : "unknown";
    const keyOf = (t) => sha256(`embed|${cacheModel}|${t}`);
    const results = new Array(texts.length);
    const todo = [];
    texts.forEach((t, i) => {
      const hit = getCache.get(keyOf(t));
      if (hit) results[i] = Array.from(new Float32Array(Uint8Array.from(Buffer.from(hit.value, "base64")).buffer));
      else todo.push(i);
    });
    let model = todo.length ? null : cacheModel;
    for (let i = 0; i < todo.length; i += 64) {
      const started = Date.now();
      const idx = todo.slice(i, i + 64);
      const batch = idx.map((j) => texts[j]);
      try {
        const res = await pool.embed(batch, { role });
        model = res.model;
        idx.forEach((j, n) => {
          results[j] = res.vectors[n];
          const f = Float32Array.from(res.vectors[n]);
          putCache.run(keyOf(texts[j]), "embed", 1, Buffer.from(f.buffer).toString("base64"), cacheModel, now());
        });
        logCall({
          feature, role: opts.role ?? "embed", model: res.meta?.model ?? null, keyLabel: res.meta?.keyLabel ?? null,
          promptTokens: res.meta?.usage?.promptTokens || 0, ms: Date.now() - started, courseId: opts.courseId ?? null
        });
      } catch (err) {
        logCall({ feature, role: opts.role ?? "embed", ms: Date.now() - started, ok: 0, error: String(err?.message || err).slice(0, 300), courseId: opts.courseId ?? null });
        throw new LlmError(err?.message || "The embedding request failed.", { status: err?.status || 502, code: err?.code || "provider_error", meta: err?.meta || null });
      }
    }
    return { vectors: results, model };
  }

  return { callJson, callText, embed };
}

// Token use grouped by feature and model, for the usage view.
export function usageSummary(storage, { since = 0, courseId = null } = {}) {
  const where = ["at >= ?"];
  const args = [since];
  if (courseId) {
    where.push("course_id = ?");
    args.push(courseId);
  }
  return storage.db.prepare(`SELECT feature, model, COUNT(*) AS calls, COALESCE(SUM(cached), 0) AS cachedCalls,
      COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens
    FROM llm_calls WHERE ${where.join(" AND ")} GROUP BY feature, model ORDER BY feature, model`).all(...args);
}
