// LLM layer: every model call goes through here (prompt module + role + feature tag).
// Adds JSON validation with one retry, a result cache and a per-call token log in SQLite.
import { createHash } from "node:crypto";
import { replyText, extractJson } from "./json.js";
import { traceRun } from "./langsmith.js";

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

export function createLlm({ pool, storage, logger = console, now = () => Date.now(), config = {} }) {
  const { db } = storage;
  const insertCall = db.prepare(`INSERT INTO llm_calls
    (at, feature, prompt_id, prompt_version, role, model, key_label, prompt_tokens, completion_tokens, ms, cached, ok, error, course_id,
     ttft_ms, estimated_cost_chf, hint_level, turn_stage, input_mode, is_internal)
    VALUES (@at, @feature, @promptId, @promptVersion, @role, @model, @keyLabel, @promptTokens, @completionTokens, @ms, @cached, @ok, @error, @courseId,
     @ttftMs, @estimatedCostChf, @hintLevel, @turnStage, @inputMode, @isInternal)`);
  const getCache = db.prepare("SELECT value, model FROM llm_cache WHERE key = ?");
  // The last two values are created_at and last_used_at.
  const putCache = db.prepare(`INSERT OR REPLACE INTO llm_cache (key, prompt_id, prompt_version, value, model, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const touchCache = db.prepare("UPDATE llm_cache SET last_used_at = ? WHERE key = ?");
  const dailyUsageStmt = db.prepare(`SELECT
      COUNT(*) AS requests,
      COALESCE(SUM(COALESCE(estimated_cost_chf, 0)), 0) AS spendChf
    FROM llm_calls
    WHERE at >= ? AND cached = 0 AND (error IS NULL OR error NOT LIKE '[budget]%')`);
  let inFlight = 0;

  function budgetSettings() {
    const b = config?.budget || {};
    const num = (v, fallback = 0) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : fallback;
    };
    return {
      dailyMaxChf: num(b.dailyMaxChf, 0),
      dailyMaxRequests: Math.floor(num(b.dailyMaxRequests, 0)),
      maxInFlight: Math.floor(num(b.maxInFlight, 0)),
      inFlightReserveChf: num(b.inFlightReserveChf, 0.02)
    };
  }

  function budgetStatus() {
    const t = now();
    const dayStart = Math.floor(t / 86400000) * 86400000;
    const resetAt = dayStart + 86400000;
    const resetInSeconds = Math.max(1, Math.ceil((resetAt - t) / 1000));
    const { dailyMaxChf, dailyMaxRequests, maxInFlight, inFlightReserveChf } = budgetSettings();
    let requests = 0;
    let spendChf = 0;
    try {
      const row = dailyUsageStmt.get(dayStart);
      requests = Number(row?.requests) || 0;
      spendChf = Number(row?.spendChf) || 0;
    } catch {
      // Fail open on schema-less mocks, never crash status check
    }
    const reservedChf = Number((inFlight * inFlightReserveChf).toFixed(6));
    const effectiveSpendChf = Number((spendChf + reservedChf).toFixed(6));
    const effectiveRequests = requests + inFlight;
    let reason = null;
    if (dailyMaxChf > 0 && effectiveSpendChf >= dailyMaxChf) reason = "daily_spend_cap";
    else if (dailyMaxRequests > 0 && effectiveRequests >= dailyMaxRequests) reason = "daily_request_cap";
    else if (maxInFlight > 0 && inFlight >= maxInFlight) reason = "concurrency_cap";
    return {
      dayStartIso: new Date(dayStart).toISOString(),
      resetAtIso: new Date(resetAt).toISOString(),
      resetInSeconds,
      dailyMaxChf,
      dailyMaxRequests,
      maxInFlight,
      spendChf: Number(spendChf.toFixed(6)),
      reservedChf,
      effectiveSpendChf,
      remainingChf: dailyMaxChf > 0 ? Number(Math.max(0, dailyMaxChf - effectiveSpendChf).toFixed(6)) : null,
      requests,
      inFlight,
      remainingRequests: dailyMaxRequests > 0 ? Math.max(0, dailyMaxRequests - effectiveRequests) : null,
      tripped: reason !== null,
      reason
    };
  }

  function enforceBudget(feature, promptId) {
    const st = budgetStatus();
    if (!st.tripped) return st;
    if (st.reason === "concurrency_cap") {
      logger.error?.(`[budget] blocked ${feature}/${promptId || "?"}: ${st.inFlight}/${st.maxInFlight} concurrent LLM calls`);
      throw new LlmError("Too many AI requests are running at the same time. Wait a few seconds and try again.", {
        status: 429,
        code: "concurrency_limit",
        meta: { budget: st, retryAfterSeconds: 5 }
      });
    }
    const detail = st.reason === "daily_spend_cap"
      ? `Daily AI spend cap reached (CHF ${st.spendChf.toFixed(2)} / CHF ${st.dailyMaxChf.toFixed(2)}).`
      : `Daily AI request cap reached (${st.requests} / ${st.dailyMaxRequests} calls).`;
    logger.error?.(`[budget] TRIPPED on ${feature}/${promptId || "?"}: ${detail} Resets at ${st.resetAtIso}`);
    throw new LlmError(`${detail} Service resumes automatically at 00:00 UTC.`, {
      status: 429,
      code: "daily_budget_exceeded",
      meta: { budget: st, retryAfterSeconds: st.resetInSeconds }
    });
  }

  function logCall(row) {
    try {
      const full = {
        at: now(), feature: "unknown", promptId: null, promptVersion: null, role: null, model: null, keyLabel: null,
        promptTokens: 0, completionTokens: 0, ms: 0, cached: 0, ok: 1, error: null, courseId: null,
        ttftMs: null, estimatedCostChf: null, hintLevel: null, turnStage: null, inputMode: null, isInternal: 0, ...row
      };
      const info = insertCall.run(full);
      // One readable line per model call (shown in the Debug tab).
      const what = `${full.feature}/${full.promptId || "?"} (role ${full.role || "?"})`;
      if (full.cached) logger.log?.(`[llm] ${what}: answered from the cache`);
      else if (!full.ok) logger.error?.(`[llm] ${what} FAILED after ${(full.ms / 1000).toFixed(1)} s: ${full.error}`);
      else logger.log?.(`[llm] ${what}: ${full.model || "?"} via ${full.keyLabel || "?"}, ${full.promptTokens} in / ${full.completionTokens} out, ${(full.ms / 1000).toFixed(1)} s`);
      return Number(info.lastInsertRowid);
    } catch (err) {
      logger.error?.("[llm] could not write the call log:", err?.message);
      return null;
    }
  }

  // One pool.chat call, logged (ok or not). Returns { data, meta } or throws LlmError.
  async function chat(prompt, messages, ctx) {
    enforceBudget(ctx.feature, prompt?.id);
    inFlight++;
    const started = Date.now();
    const base = {
      feature: ctx.feature, promptId: prompt.id, promptVersion: prompt.version, role: ctx.role, courseId: ctx.courseId,
      hintLevel: ctx.hintLevel ?? null, turnStage: ctx.turnStage ?? null, inputMode: ctx.inputMode ?? null, isInternal: ctx.isInternal ? 1 : 0
    };
    try {
      const res = await pool.chat(
        { messages, temperature: ctx.temperature, max_tokens: ctx.maxTokens },
        { role: ctx.role, images: ctx.images }
      );
      const totalMs = res.meta?.latencyMs ?? Math.max(0, Date.now() - started);
      const ttftMs = res.meta?.ttftMs ?? totalMs;
      const promptTokens = res.meta?.usage?.promptTokens || 0;
      const completionTokens = res.meta?.usage?.completionTokens || 0;
      const totalTokens = res.meta?.usage?.totalTokens ?? (promptTokens + completionTokens);
      const estimatedCostChf = estimateCostChf(config, res.meta?.model, promptTokens, completionTokens);
      const estimatedCostUsd = estimatedCostChf != null ? Number((estimatedCostChf / (Number(config?.usdToChf) || 0.88)).toFixed(8)) : null;
      const callId = logCall({
        ...base,
        model: res.meta?.model ?? null,
        keyLabel: res.meta?.keyLabel ?? null,
        promptTokens,
        completionTokens,
        ms: totalMs,
        ttftMs,
        estimatedCostChf
      });
      if (!ctx.skipTrace) {
        const model = res.meta?.model ?? null;
        const provider = res.meta?.provider ?? null;
        const chars = replyText(res.data).length;
        void traceRun({
          name: `${base.feature}:${base.promptId || "chat"}`,
          runType: "llm",
          model,
          provider,
          parentRunId: ctx.traceParent?.parentRunId ?? null,
          traceId: ctx.traceParent?.traceId ?? null,
          parentDottedOrder: ctx.traceParent?.parentDottedOrder ?? null,
          sessionId: ctx.traceParent?.sessionId ?? null,
          inputs: {
            feature: base.feature,
            promptId: base.promptId,
            promptVersion: base.promptVersion,
            role: base.role,
            messageCount: Array.isArray(messages) ? messages.length : 0,
            imageCount: ctx.images || 0
          },
          outputs: { ok: true, chars },
          usage: res.meta?.usage ? { promptTokens, completionTokens, totalTokens } : null,
          costChf: estimatedCostChf,
          costUsd: estimatedCostUsd,
          latencyMs: totalMs,
          metadata: {
            ttftMs,
            courseId: base.courseId,
            hintLevel: base.hintLevel,
            turnStage: base.turnStage,
            inputMode: base.inputMode,
            isInternal: Boolean(base.isInternal),
            callId
          },
          tags: [base.feature, model].filter(Boolean)
        }).catch(() => {});
      }
      res.meta = { ...res.meta, callId, ttftMs, latencyMs: totalMs, estimatedCostChf, estimatedCostUsd };
      return res;
    } catch (err) {
      const failMs = Math.max(0, Date.now() - started);
      const errMsg = String(err?.message || err).slice(0, 300);
      logCall({ ...base, ms: failMs, ok: 0, error: errMsg });
      if (!ctx.skipTrace) {
        void traceRun({
          name: `${base.feature}:${base.promptId || "chat"}`,
          runType: "llm",
          model: err?.meta?.model ?? null,
          provider: err?.meta?.provider ?? null,
          parentRunId: ctx.traceParent?.parentRunId ?? null,
          traceId: ctx.traceParent?.traceId ?? null,
          parentDottedOrder: ctx.traceParent?.parentDottedOrder ?? null,
          sessionId: ctx.traceParent?.sessionId ?? null,
          inputs: {
            feature: base.feature,
            promptId: base.promptId,
            promptVersion: base.promptVersion,
            role: base.role,
            messageCount: Array.isArray(messages) ? messages.length : 0,
            imageCount: ctx.images || 0
          },
          outputs: { ok: false, chars: 0 },
          latencyMs: failMs,
          error: errMsg,
          metadata: {
            courseId: base.courseId,
            hintLevel: base.hintLevel,
            turnStage: base.turnStage,
            inputMode: base.inputMode,
            isInternal: Boolean(base.isInternal),
            errorCode: err?.code ?? null
          },
          tags: [base.feature, err?.meta?.model, "error"].filter(Boolean)
        }).catch(() => {});
      }
      if (err instanceof LlmError) throw err;
      throw new LlmError(err?.message || "The model request failed.", { status: err?.status || 502, code: err?.code || "provider_error", meta: err?.meta || null });
    } finally {
      inFlight = Math.max(0, inFlight - 1);
    }
  }

  function settings(prompt, opts) {
    return {
      // config.promptRoles wins, so one prompt can be routed to another model without code changes
      role: config.promptRoles?.[prompt.id] ?? opts.role ?? prompt.role ?? "tutor",
      feature: opts.feature ?? prompt.feature ?? "unknown",
      temperature: opts.temperature ?? prompt.temperature ?? 0.3,
      maxTokens: opts.maxTokens ?? prompt.maxTokens ?? 2000,
      courseId: opts.courseId ?? null,
      hintLevel: opts.hintLevel ?? null,
      turnStage: opts.turnStage ?? null,
      inputMode: opts.inputMode ?? null,
      isInternal: Boolean(opts.isInternal),
      skipTrace: Boolean(opts.skipTrace),
      traceParent: opts.traceParent ?? null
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
          touchCache.run(now(), key);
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
      const sumCost = (a, b) => (a == null && b == null ? null : Number(((a || 0) + (b || 0)).toFixed(6)));
      meta = {
        ...second.meta,
        cached: false,
        switches: [...(first.meta.switches || []), ...(second.meta.switches || [])],
        usage: addUsage(first.meta.usage, second.meta.usage),
        latencyMs: (first.meta.latencyMs || 0) + (second.meta.latencyMs || 0),
        ttftMs: first.meta.ttftMs ?? second.meta.ttftMs ?? null,
        estimatedCostChf: sumCost(first.meta.estimatedCostChf, second.meta.estimatedCostChf),
        estimatedCostUsd: sumCost(first.meta.estimatedCostUsd, second.meta.estimatedCostUsd)
      };
      result = check(replyText(second.data));
      if (!result.ok) {
        throw new LlmError(`The model reply was not in the expected format after one retry (${result.errors[0]}).`, {
          status: 502, code: "invalid_output", meta, errors: result.errors
        });
      }
    }

    if (key) putCache.run(key, prompt.id, prompt.version, JSON.stringify(result.value), meta.model ?? null, now(), now());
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
    if (key) putCache.run(key, prompt.id, prompt.version, JSON.stringify(text), res.meta?.model ?? null, now(), now());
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
      if (hit) touchCache.run(now(), keyOf(t));
      if (hit) results[i] = Array.from(new Float32Array(Uint8Array.from(Buffer.from(hit.value, "base64")).buffer));
      else todo.push(i);
    });
    let model = todo.length ? null : cacheModel;
    for (let i = 0; i < todo.length; i += 64) {
      enforceBudget(feature, "embed");
      inFlight++;
      const started = Date.now();
      const idx = todo.slice(i, i + 64);
      const batch = idx.map((j) => texts[j]);
      try {
        const res = await pool.embed(batch, { role });
        model = res.model;
        idx.forEach((j, n) => {
          results[j] = res.vectors[n];
          const f = Float32Array.from(res.vectors[n]);
          putCache.run(keyOf(texts[j]), "embed", 1, Buffer.from(f.buffer).toString("base64"), cacheModel, now(), now());
        });
        logCall({
          feature, role: opts.role ?? "embed", model: res.meta?.model ?? null, keyLabel: res.meta?.keyLabel ?? null,
          promptTokens: res.meta?.usage?.promptTokens || 0, ms: Date.now() - started, courseId: opts.courseId ?? null
        });
      } catch (err) {
        logCall({ feature, role: opts.role ?? "embed", ms: Date.now() - started, ok: 0, error: String(err?.message || err).slice(0, 300), courseId: opts.courseId ?? null });
        throw new LlmError(err?.message || "The embedding request failed.", { status: err?.status || 502, code: err?.code || "provider_error", meta: err?.meta || null });
      } finally {
        inFlight = Math.max(0, inFlight - 1);
      }
    }
    return { vectors: results, model };
  }

  return { callJson, callText, embed, budgetStatus };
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

// Deletes cache rows that have not been used for `olderThanDays` days. Returns how many were removed.
export function pruneCache(storage, { olderThanDays = 180, now = Date.now() } = {}) {
  const cutoff = now - olderThanDays * 86400000;
  return storage.db.prepare("DELETE FROM llm_cache WHERE COALESCE(last_used_at, created_at) < ?").run(cutoff).changes;
}

// Updates post-validation telemetry fields (e.g. clamped hint_level & turn_stage) on a logged llm_calls row.
export function updateCallTelemetry(storage, callId, { hintLevel, turnStage, inputMode, isInternal } = {}) {
  if (!storage?.db || !callId) return;
  try {
    storage.db.prepare(
      `UPDATE llm_calls SET
         hint_level = COALESCE(?, hint_level),
         turn_stage = COALESCE(?, turn_stage),
         input_mode = COALESCE(?, input_mode),
         is_internal = COALESCE(?, is_internal)
       WHERE id = ?`
    ).run(
      hintLevel !== undefined ? hintLevel : null,
      turnStage !== undefined ? turnStage : null,
      inputMode !== undefined ? inputMode : null,
      isInternal !== undefined ? (isInternal ? 1 : 0) : null,
      callId
    );
  } catch {
    // Telemetry update is best-effort and must never fail a user turn.
  }
}

// The price of a model in USD per million tokens from config.pricing, whose keys are "<provider>/<model>" or "<model>".
// Calls log only the model id, so a key matches on the model part.
export function priceFor(pricing, model) {
  if (!pricing || !model) return null;
  if (Object.prototype.hasOwnProperty.call(pricing, model)) return pricing[model];
  for (const [key, price] of Object.entries(pricing)) {
    const id = key.includes("/") && !model.includes("/") ? key.slice(key.indexOf("/") + 1) : key;
    if (key === model || id === model) return price;
  }
  return null;
}

// Computes estimated call cost in CHF from config.pricingChfPer1M (preferred) or config.pricing * usdToChf.
export function estimateCostChf(config, model, promptTokens = 0, completionTokens = 0) {
  if (!model) return null;
  const chfPrice = priceFor(config?.pricingChfPer1M, model);
  if (chfPrice) {
    const inp = chfPrice.input ?? chfPrice.inputPerMillion ?? 0;
    const out = chfPrice.output ?? chfPrice.outputPerMillion ?? 0;
    return Number((((promptTokens || 0) * inp + (completionTokens || 0) * out) / 1e6).toFixed(6));
  }
  const usdPrice = priceFor(config?.pricing, model);
  if (usdPrice) {
    const rate = Number(config?.usdToChf) || 0.88;
    const usd = ((promptTokens || 0) * (usdPrice.inputPerMillion || 0) + (completionTokens || 0) * (usdPrice.outputPerMillion || 0)) / 1e6;
    return Number((usd * rate).toFixed(6));
  }
  if (/:free$/i.test(String(model))) return 0;
  return null;
}

// Usage for the Usage view: by feature, by model, totals, and an estimated cost in USD when config.pricing knows the models
// (null when no used model has a price: free or unknown).
export function usageReport(storage, { since = 0, courseId = null, pricing = {} } = {}) {
  const rows = usageSummary(storage, { since, courseId });
  const sum = (list) => list.reduce((a, r) => ({
    calls: a.calls + r.calls, cachedCalls: a.cachedCalls + r.cachedCalls,
    promptTokens: a.promptTokens + r.promptTokens, completionTokens: a.completionTokens + r.completionTokens
  }), { calls: 0, cachedCalls: 0, promptTokens: 0, completionTokens: 0 });
  const group = (keyOf) => {
    const map = new Map();
    for (const r of rows) {
      const k = keyOf(r);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(r);
    }
    return [...map].map(([k, list]) => ({ key: k, ...sum(list), list }));
  };
  const cost = (list) => {
    let total = null;
    for (const r of list) {
      const price = priceFor(pricing, r.model);
      if (!price) continue;
      total = (total ?? 0) + (r.promptTokens * (price.inputPerMillion || 0) + r.completionTokens * (price.outputPerMillion || 0)) / 1e6;
    }
    return total;
  };
  const pct = (a) => (a.calls ? Math.round((a.cachedCalls / a.calls) * 100) : 0);
  const byFeature = group((r) => r.feature).map((g) => ({ feature: g.key, calls: g.calls, cachedCalls: g.cachedCalls, cachedPct: pct(g), promptTokens: g.promptTokens, completionTokens: g.completionTokens, estimatedCost: cost(g.list) }));
  const byModel = group((r) => r.model || "(cache or unknown)").map((g) => ({ model: g.key, calls: g.calls, cachedCalls: g.cachedCalls, promptTokens: g.promptTokens, completionTokens: g.completionTokens, estimatedCost: cost(g.list) }));
  const totals = sum(rows);
  return { byFeature, byModel, totals: { ...totals, cachedPct: pct(totals) }, estimatedCost: cost(rows) };
}
