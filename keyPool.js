// Ordered pool of API keys across providers.
// Requests use the earliest available key in order. A key is skipped while it is
// rate limited (cooldown), invalid (401/402/403, until restart), or after a repeated
// server/network error within the same request. Keys never appear in logs or responses.

const KEY_VAR = /^([A-Z][A-Z0-9]*)_API_KEY_(\d+)$/;
const DAILY_LIMIT = /daily|per[\s_-]?day|\bRPD\b|\bTPD\b/i;
const MAX_EVENTS = 20;

export function isPlaceholder(value) {
  return typeof value !== "string" || value.trim() === "" || value.trim().startsWith("PUT_");
}

export function isLoopbackUrl(url) {
  try {
    const u = new URL(String(url || ""));
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

// Reads <PROVIDER>_API_KEY_<n> entries and returns them ordered by PROVIDER_ORDER, then key number.
// For local loopback Ollama, synthesizes a default "ollama" token whenever PROVIDER_ORDER includes "ollama".
export function parseKeys(env, configProviders = {}) {
  const found = [];
  for (const [name, value] of Object.entries(env || {})) {
    const m = KEY_VAR.exec(name);
    if (!m || isPlaceholder(value)) continue;
    found.push({ provider: m[1].toLowerCase(), number: Number(m[2]), secret: value.trim() });
  }

  const order = String(env?.PROVIDER_ORDER || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (
    order.includes("ollama") &&
    configProviders?.ollama &&
    isLoopbackUrl(configProviders.ollama.endpoint) &&
    !found.some((k) => k.provider === "ollama")
  ) {
    found.push({ provider: "ollama", number: 1, secret: "ollama" });
  }

  const configOrder = Object.keys(configProviders);
  const rank = (p) => {
    const i = order.indexOf(p);
    if (i !== -1) return i;
    const j = configOrder.indexOf(p);
    return j !== -1 ? order.length + j : order.length + configOrder.length;
  };

  found.sort((a, b) => rank(a.provider) - rank(b.provider) || a.provider.localeCompare(b.provider) || a.number - b.number);
  return found;
}

export function parseRetryAfter(value, nowMs) {
  if (value == null || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(1000, Math.round(seconds * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(1000, date - nowMs);
  return null;
}

export function msUntilNextUtcMidnight(nowMs) {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return next - nowMs;
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return s > 0 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

const UPSTREAM_BUSY = /upstream|provider returned error|temporarily|overloaded|capacity/i;

// Plain-language explanation of a failed attempt, for logs and the UI. `detail` is the
// provider's own (key-free) message and is quoted so nothing is hidden.
export function explainFailure(kind, status, detail, cooldownMs = 0) {
  const said = detail && detail !== "no details" ? `; provider said "${detail}"` : "";
  if (kind === "rate") {
    let why;
    if (UPSTREAM_BUSY.test(detail || "")) why = "the free model is busy on the provider's side (shared by all users), so this is not necessarily your key's own usage";
    else if (DAILY_LIMIT.test(detail || "")) why = "this key's daily limit was reached";
    else why = "too many requests in a short time, or this key's free quota is used up";
    return `hit a rate limit (HTTP ${status}: ${why}${said}), resting ${formatDuration(cooldownMs)}`;
  }
  if (kind === "billing") {
    return `has no remaining credit for this model (HTTP ${status}: the account has no credit left or needs payment details${said}), marking this (key, model) unavailable and failing over`;
  }
  if (kind === "auth") {
    const why = {
      401: "the provider does not accept this key: it is wrong, mistyped or revoked",
      402: "the account has no credit left or needs payment details",
      403: "the key is not allowed to use this model or region"
    }[status] || "the provider refused this key";
    return `was refused (HTTP ${status}: ${why}${said}), not used again until the server restarts`;
  }
  if (kind === "transient") {
    return `could not be reached or had a server problem (${detail || `HTTP ${status}`}); this is on the provider's side, not the key`;
  }
  const why = {
    400: "the request itself was malformed or unsupported, often a wrong model id or a model that does not accept images",
    404: "the model or endpoint does not exist, or no provider serves it with image input",
    413: "the request was too large",
    422: "the provider could not process the request content"
  }[status] || "the provider refused the request itself";
  return `rejected the request (HTTP ${status}: ${why}${said})`;
}

export class PoolError extends Error {
  constructor(message, { status = 502, code = "provider_error", meta = null } = {}) {
    super(message);
    this.name = "PoolError";
    this.status = status;
    this.code = code;
    this.meta = meta;
  }
}
const DEFAULT_ROLES = ["tutor", "vision_bulk", "reasoning", "fast"];

// Provider ids in PROVIDER_ORDER first, then config order.
function providerOrder(env, configProviders = {}) {
  const order = String(env?.PROVIDER_ORDER || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const out = [...order.filter((p) => configProviders[p])];
  for (const p of Object.keys(configProviders)) if (!out.includes(p)) out.push(p);
  return out;
}

// { [role]: [ { provider, model, extraBody, maxImages, label } ] } from config.models.
// Missing roles (or a missing config.models) default to every provider with its default model; embed defaults to none.
// When disableFreeFallback is enabled (FADP pilot default), candidates whose model id ends with ":free" are skipped.
export function isFreeFallbackModel(model) {
  return typeof model === "string" && /:free$/i.test(model.trim());
}

export function resolveRoles(config, providers, env = {}) {
  const explicitOrder = String(env?.PROVIDER_ORDER || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const defaults = providerOrder(env, config.providers).map((provider) => ({ provider }));
  const wanted = { ...Object.fromEntries(DEFAULT_ROLES.map((r) => [r, defaults])), embed: [], ...(config.models || {}) };
  const disableFree = env?.DISABLE_FREE_FALLBACK !== undefined
    ? String(env.DISABLE_FREE_FALLBACK).toLowerCase() !== "false"
    : Boolean(config.disableFreeFallback);
  const roles = {};
  for (const [role, list] of Object.entries(wanted)) {
    const resolved = [];
    for (const c of Array.isArray(list) ? list : []) {
      const p = config.providers?.[c?.provider];
      if (!p || !providers[c.provider]?.configured) continue;
      const model = c.model ?? p.model;
      if (isPlaceholder(model)) continue;
      if (disableFree && isFreeFallbackModel(model)) continue;
      resolved.push({
        provider: c.provider,
        model,
        extraBody: { ...(p.extraBody || {}), ...(c.extraBody || {}) },
        maxImages: c.maxImages ?? p.maxImages ?? 8,
        label: `${providers[c.provider].label} (${model})`
      });
    }
    if (explicitOrder.length && role !== "embed") {
      const rankOf = (prov) => {
        const idx = explicitOrder.indexOf(prov);
        return idx === -1 ? explicitOrder.length : idx;
      };
      resolved.sort((a, b) => rankOf(a.provider) - rankOf(b.provider));
    }
    roles[role] = resolved;
  }
  return roles;
}

export class KeyPool {
  constructor({ env = {}, config, envFileFound = true, fetchImpl = globalThis.fetch, now = () => Date.now(), logger = console }) {
    this.config = config;
    this.envFileFound = envFileFound;
    this.fetch = fetchImpl;
    this.now = now;
    this.logger = logger;
    this.events = [];

    this.providers = {};
    for (const [id, p] of Object.entries(config.providers || {})) {
      this.providers[id] = this.describeProvider(id, p);
    }

    this.keys = parseKeys(env, config.providers).map((k) => {
      if (!this.providers[k.provider]) {
        this.providers[k.provider] = {
          id: k.provider,
          label: capitalize(k.provider),
          configured: false,
          issue: `${capitalize(k.provider)} has keys in .env but no entry in config.js`
        };
      }
      return {
        provider: k.provider,
        number: k.number,
        label: `${this.providers[k.provider].label} key ${k.number}`,
        secret: k.secret,
        state: "ready",          // "ready" or "invalid" (auth failure, until restart)
        slots: new Map(),        // model -> { availableAt, reason, detail, permanent? } while rate limited or credit-depleted
        invalidModels: new Set(),// models marked unavailable on this key (e.g. HTTP 402 depleted credits)
        detail: null,
        reason: null,
        usage: emptyUsage()
      };
    });

    this.roles = resolveRoles(config, this.providers, env);

    this.patterns = (config.rateLimitErrorPatterns || [])
      .filter((p) => !isPlaceholder(p))
      .map((p) => p.toLowerCase());
  }

  describeProvider(id, p) {
    const label = p.label || capitalize(id);
    let issue = null;
    if (isPlaceholder(p.model)) issue = `${label} model not set in config.js`;
    else if (isPlaceholder(p.endpoint)) issue = `${label} endpoint not set in config.js`;
    return { id, label, configured: issue === null, issue };
  }

  // The cooldown slot of (key, model) if it is still cooling down; expired slots are deleted.
  slot(key, model) {
    const s = key.slots.get(model);
    if (s && !s.permanent && this.now() >= s.availableAt) {
      key.slots.delete(model);
      return null;
    }
    return s || null;
  }

  isUsable(key, model) {
    return Boolean(this.providers[key.provider]?.configured)
      && key.state !== "invalid"
      && !key.invalidModels.has(model)
      && !this.slot(key, model);
  }

  usableKeyCount() {
    return this.keys.filter((k) => this.providers[k.provider]?.configured).length;
  }

  keysOf(provider) {
    return this.keys.filter((k) => k.provider === provider);
  }

  // "Groq key 1 (qwen/qwen3.8-27b)": the key together with the model it is used with.
  named(key, model) {
    return model && !isPlaceholder(model) ? `${key.label} (${model})` : key.label;
  }

  hasRole(role) {
    return (this.roles[role] || []).some((c) => this.keysOf(c.provider).length > 0);
  }

  // Earliest time a key of the role can be used: now when one is usable, null when none will ever be (all invalid).
  nextAvailableAt(role) {
    const t = this.now();
    let earliest = null;
    for (const c of this.roles[role] || []) {
      for (const k of this.keysOf(c.provider)) {
        if (k.state === "invalid" || k.invalidModels.has(c.model)) continue;
        const s = this.slot(k, c.model);
        if (!s) return t;
        if (s.permanent) continue;
        if (earliest === null || s.availableAt < earliest) earliest = s.availableAt;
      }
    }
    return earliest;
  }

  addEvent(text) {
    this.events.push({ at: this.now(), text });
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.logger.log(`[keys] ${text}`);
  }

  // Sends an OpenAI-compatible chat completion request. `body` must not contain `model`.
  // Returns { data, meta } or throws PoolError.
  async chat(body, { role = "tutor", images = 0 } = {}) {
    return this.dispatch(role, body, { images, endpointOf: (p) => p.endpoint, isOk: (d) => Array.isArray(d?.choices) });
  }

  // Embeddings through the role's providers that have an embeddingsEndpoint.
  // Returns { vectors, model: "<provider>/<model>", meta }.
  async embed(texts, { role = "embed" } = {}) {
    const usable = (this.roles[role] || []).filter((c) => this.config.providers[c.provider]?.embeddingsEndpoint);
    if (!usable.length) {
      throw new PoolError(`No embedding model is configured. Set config.models.${role} in config.js (provider with an embeddingsEndpoint).`, { status: 503, code: "no_embed_role", meta: { switches: [] } });
    }
    const { data, meta } = await this.dispatch(role, { input: texts }, {
      candidates: usable,
      endpointOf: (p) => p.embeddingsEndpoint,
      isOk: (d) => Array.isArray(d?.data)
    });
    const vectors = [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding);
    return { vectors, model: `${meta.provider}/${meta.model}`, meta };
  }

  // Shared failover loop over the role's candidates (in order) and their provider's keys (by number).
  async dispatch(role, body, { images = 0, candidates = null, endpointOf, isOk }) {
    const switches = [];
    if (this.keys.length === 0) {
      throw new PoolError("No API keys found. Copy .env.example to .env and add keys, then restart the server.", { status: 503, code: "no_keys", meta: { switches } });
    }
    if (this.usableKeyCount() === 0) {
      throw new PoolError("No provider is configured. Set a model id in config.js for a provider that has keys in .env, then restart the server.", { status: 503, code: "not_configured", meta: { switches } });
    }
    const all = candidates || this.roles[role] || [];
    const fitting = all.filter((c) => images <= c.maxImages);
    if (!all.length) {
      throw new PoolError(`No model is configured for ${role}. Set config.models.${role} in config.js.`, { status: 503, code: "no_role", meta: { switches } });
    }
    if (!fitting.length) {
      throw new PoolError(`No model configured for ${role} accepts ${images} images in one request. Send fewer images or raise maxImages in config.js.`, { status: 503, code: "no_role", meta: { switches } });
    }
    const list = fitting.filter((c) => this.keysOf(c.provider).length > 0);
    if (!list.length) {
      throw new PoolError(`No API key is available for the ${role} role (${fitting.map((c) => c.label).join(", ")}). Add a key for one of these providers in .env, then restart the server.`, { status: 503, code: "no_role", meta: { switches } });
    }

    const skip = new Set();           // "<key label>|<model>" pairs that failed with a server/network error in this request
    const rejectedModels = new Set(); // candidates whose provider refused the request itself
    let previous = null;              // { key, model, reason }
    let rejected = null;

    for (;;) {
      const pick = this.pick(list, skip, rejectedModels);
      if (previous) {
        const from = this.named(previous.key, previous.model);
        const text = pick
          ? `${from} ${previous.reason}, switched to ${this.named(pick.key, pick.cand.model)}`
          : `${from} ${previous.reason}, no other key available`;
        switches.push(text);
        this.addEvent(text);
      }
      if (!pick && rejected) {
        const provider = this.providers[rejected.key.provider].label;
        throw new PoolError(
          `${provider} ${rejected.outcome.reason}. Check the model id and endpoint in config.js.`,
          { status: 502, code: "request_rejected", meta: this.meta(rejected.key, rejected.cand, switches, role) }
        );
      }
      if (!pick) throw this.unavailableError(list, skip, switches);

      const { key, cand } = pick;
      let outcome = await this.attempt(key, cand, body, endpointOf, isOk);
      if (outcome.kind === "transient") {
        this.logger.log(`[keys] ${key.label}: ${outcome.detail}. Retrying once on the same key.`);
        outcome = await this.attempt(key, cand, body, endpointOf, isOk);
      }

      if (outcome.kind === "ok") {
        const usage = this.recordUsage(key, outcome.data);
        return {
          data: outcome.data,
          meta: {
            ...this.meta(key, cand, switches, role),
            usage,
            ttftMs: outcome.ttftMs ?? null,
            latencyMs: outcome.latencyMs ?? null
          }
        };
      }

      previous = { key, model: cand.model, reason: outcome.reason };
      if (outcome.kind === "rate") {
        key.slots.set(cand.model, { availableAt: this.now() + outcome.cooldownMs, reason: outcome.reason, detail: outcome.detail });
      } else if (outcome.kind === "billing") {
        // HTTP 402 (depleted prepayment credits): mark this (key, model) unavailable and immediately fail over.
        key.invalidModels.add(cand.model);
        key.slots.set(cand.model, { availableAt: Infinity, permanent: true, reason: outcome.reason, detail: outcome.detail });
      } else if (outcome.kind === "auth") {
        key.state = "invalid";
        key.detail = outcome.detail;
        key.reason = outcome.reason;
      } else if (outcome.kind === "transient") {
        skip.add(`${key.label}|${cand.model}`);
      } else {
        // Other 4xx: the provider rejected the request itself (for example a model without image
        // input). Other keys of the same provider would get the same answer for this model, so move on
        // to the next candidate.
        rejectedModels.add(cand);
        rejected = { key, cand, outcome };
      }
    }
  }

  pick(candidates, skip, rejectedModels) {
    for (const cand of candidates) {
      if (rejectedModels.has(cand)) continue;
      for (const key of this.keysOf(cand.provider)) {
        if (this.isUsable(key, cand.model) && !skip.has(`${key.label}|${cand.model}`)) return { key, cand };
      }
    }
    return null;
  }

  // Adds the token counts the provider reported for one successful request to the key's totals.
  // Returns this request's usage, or null when the provider sent none.
  recordUsage(key, data) {
    const u = data?.usage;
    key.usage.requests++;
    if (!u || typeof u !== "object") {
      key.usage.unreported++;
      return null;
    }
    const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const prompt = count(u.prompt_tokens);
    const completion = count(u.completion_tokens);
    const total = u.total_tokens != null ? count(u.total_tokens) : prompt + completion;
    key.usage.promptTokens += prompt;
    key.usage.completionTokens += completion;
    key.usage.totalTokens += total;
    return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
  }

  meta(key, cand, switches, role) {
    return {
      provider: key.provider,
      providerLabel: this.providers[key.provider].label,
      keyNumber: key.number,
      keyLabel: key.label,
      model: cand.model,
      role,
      switches: [...switches]
    };
  }

  unavailableError(candidates, skip, switches) {
    const pairs = [];
    for (const c of candidates) for (const k of this.keysOf(c.provider)) pairs.push({ k, c });
    const waiting = pairs
      .map(({ k, c }) => ({ k, c, s: this.slot(k, c.model) }))
      .filter((x) => x.k.state !== "invalid" && !x.k.invalidModels.has(x.c.model) && x.s && !x.s.permanent)
      .sort((a, b) => a.s.availableAt - b.s.availableAt);
    const failedNow = pairs.filter(({ k, c }) => skip.has(`${k.label}|${c.model}`));
    let message;
    if (failedNow.length > 0) {
      // These keys are not marked as unavailable; the next request tries them again.
      message = "Every available API key failed with a server or network error. Check the connection and send again.";
    } else if (waiting.length > 0) {
      const first = waiting[0];
      const when = new Date(first.s.availableAt).toISOString().slice(11, 16);
      message = `All API keys are rate-limited or invalid. The earliest one, ${first.k.label} for ${first.c.model}, becomes available at ${when} UTC (in ${formatDuration(first.s.availableAt - this.now())}). Why it stopped: ${first.s.reason || first.s.detail}.`;
    } else {
      message = "All API keys are invalid. Check the keys in .env and restart the server.";
    }
    return new PoolError(message, { status: 503, code: "keys_unavailable", meta: { switches: [...switches] } });
  }

  async attempt(key, cand, body, endpointOf, isOk) {
    const p = this.config.providers[key.provider];
    const timeoutMs = (this.config.requestTimeoutSeconds || 90) * 1000;
    const t0 = Date.now();
    let res;
    try {
      res = await this.fetch(endpointOf(p), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key.secret}`,
          ...(p.extraHeaders || {})
        },
        body: JSON.stringify({ ...body, ...cand.extraBody, model: cand.model }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      const reason = err?.name === "TimeoutError" ? "request timed out" : "network error";
      return { kind: "transient", detail: reason, reason: explainFailure("transient", 0, reason) };
    }
    const ttftMs = Math.max(0, Date.now() - t0);

    let text = "";
    try {
      text = await res.text();
    } catch {
      return { kind: "transient", detail: "response could not be read", reason: explainFailure("transient", 0, "response could not be read") };
    }
    const latencyMs = Math.max(ttftMs, Date.now() - t0);

    if (res.ok) {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return { kind: "transient", detail: "response was not JSON", reason: explainFailure("transient", 0, "response was not JSON") };
      }
      // Some providers report errors inside a 200 response.
      if (data && data.error && !isOk(data)) {
        const code = Number(data.error.code);
        const status = Number.isInteger(code) && code >= 400 && code < 600 ? code : 500;
        return this.classify(status, JSON.stringify(data.error), res.headers, key);
      }
      return { kind: "ok", data, ttftMs, latencyMs };
    }
    return this.classify(res.status, text, res.headers, key);
  }

  classify(status, text, headers, key) {
    const detail = this.excerpt(text);
    const lower = String(text || "").toLowerCase();
    const patternHit = this.patterns.some((p) => lower.includes(p));

    if (status === 429 || patternHit) {
      const p = this.config.providers[key.provider];
      const retryAfter = parseRetryAfter(headers?.get?.("retry-after"), this.now());
      let cooldownMs;
      if (retryAfter != null) cooldownMs = retryAfter;
      else if (DAILY_LIMIT.test(text || "")) cooldownMs = msUntilNextUtcMidnight(this.now());
      else cooldownMs = (p.defaultRateLimitCooldownSeconds ?? 60) * 1000;
      return { kind: "rate", status, cooldownMs, detail, reason: explainFailure("rate", status, detail, cooldownMs) };
    }
    if (status === 402) return { kind: "billing", status, detail, reason: explainFailure("billing", status, detail) };
    if (status === 401 || status === 403) return { kind: "auth", status, detail, reason: explainFailure("auth", status, detail) };
    if (status >= 500) return { kind: "transient", status, detail: `HTTP ${status}`, reason: explainFailure("transient", status, `HTTP ${status}: ${detail}`) };
    return { kind: "request", status, detail, reason: explainFailure("request", status, detail) };
  }

  // Short, key-free summary of a provider error body.
  excerpt(text) {
    let s = String(text || "");
    try {
      const j = JSON.parse(s);
      const msg = j?.error?.message ?? j?.message ?? (typeof j?.error === "string" ? j.error : null);
      if (msg) s = String(msg);
    } catch {
      // not JSON, keep raw text
    }
    s = this.redact(s).replace(/\s+/g, " ").trim();
    if (s.length > 240) s = s.slice(0, 240) + "...";
    return s || "no details";
  }

  redact(s) {
    let out = String(s);
    for (const k of this.keys) {
      if (k.secret) out = out.split(k.secret).join(`[${k.label}]`);
    }
    return out;
  }

  status() {
    const t = this.now();
    // "active": the key the next tutor request would use.
    let active = null;
    for (const c of this.roles.tutor || []) {
      active = this.keysOf(c.provider).find((k) => this.isUsable(k, c.model)) || null;
      if (active) break;
    }
    const notices = [];
    if (this.keys.length === 0) {
      notices.push("No API keys found. Copy .env.example to .env and add keys.");
    }
    for (const p of Object.values(this.providers)) {
      if (p.issue) notices.push(p.issue);
    }
    if (this.keys.length > 0 && this.usableKeyCount() === 0) {
      notices.push("No provider is configured. Set a model id in config.js for a provider that has keys in .env.");
    }

    return {
      now: t,
      envFileFound: this.envFileFound,
      activeKey: active ? active.label : null,
      providers: Object.values(this.providers).map((p) => ({
        id: p.id,
        label: p.label,
        configured: p.configured,
        issue: p.issue,
        keyCount: this.keys.filter((k) => k.provider === p.id).length
      })),
      roles: Object.fromEntries(Object.entries(this.roles).map(([role, list]) => [role, list.map((c) => c.label)])),
      keys: this.keys.map((k) => {
        const configured = this.providers[k.provider]?.configured;
        const model = configured ? this.config.providers[k.provider].model : null;
        const own = model ? this.slot(k, model) : null;
        const ownBillingInvalid = Boolean(model && k.invalidModels.has(model));
        let state = k.state;
        if (!configured) state = "not configured";
        else if (k === active) state = "active";
        else if (ownBillingInvalid) state = "invalid";
        else if (k.state === "ready" && own) state = "exhausted";
        const limited = [...k.slots.keys()]
          .map((m) => ({ model: m, s: this.slot(k, m) }))
          .filter((x) => x.s)
          .map(({ model: m, s }) => ({
            model: m,
            remainingSeconds: s.permanent ? null : Math.max(0, Math.ceil((s.availableAt - t) / 1000)),
            reason: s.reason
          }));
        return {
          label: k.label,
          provider: k.provider,
          providerLabel: this.providers[k.provider].label,
          number: k.number,
          model,
          state,
          availableAt: own && !own.permanent ? own.availableAt : null,
          remainingSeconds: own && !own.permanent ? Math.max(0, Math.ceil((own.availableAt - t) / 1000)) : null,
          limited,
          usage: { ...k.usage }
        };
      }),
      events: [...this.events],
      notices
    };
  }
}

// Token counts since the server started, as reported by the provider in each response.
function emptyUsage() {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, unreported: 0 };
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
