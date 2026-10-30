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

// Reads <PROVIDER>_API_KEY_<n> entries and returns them ordered by PROVIDER_ORDER, then key number.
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
        state: "ready",
        availableAt: 0,
        detail: null,
        usage: emptyUsage()
      };
    });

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

  // Exhausted keys whose cooldown has passed become ready again.
  refresh() {
    const t = this.now();
    for (const k of this.keys) {
      if (k.state === "exhausted" && t >= k.availableAt) {
        k.state = "ready";
        k.availableAt = 0;
        k.detail = null;
      }
    }
  }

  isUsable(k) {
    return this.providers[k.provider]?.configured && k.state === "ready";
  }

  pickKey(skip = new Set()) {
    this.refresh();
    return this.keys.find((k) => this.isUsable(k) && !skip.has(k)) || null;
  }

  usableKeyCount() {
    return this.keys.filter((k) => this.providers[k.provider]?.configured).length;
  }

  // "Groq key 1 (qwen/qwen3.8-27b)": the key together with the model it is used with.
  named(key) {
    const model = this.config.providers[key.provider]?.model;
    return model && !isPlaceholder(model) ? `${key.label} (${model})` : key.label;
  }

  addEvent(text) {
    this.events.push({ at: this.now(), text });
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.logger.log(`[keys] ${text}`);
  }

  // Sends an OpenAI-compatible chat completion request. `body` must not contain `model`.
  // Returns { data, meta } or throws PoolError.
  async chat(body) {
    const switches = [];
    const skip = new Set();
    let previous = null;
    let previousReason = null;
    let rejected = null;

    if (this.keys.length === 0) {
      throw new PoolError("No API keys found. Copy .env.example to .env and add keys, then restart the server.", { status: 503, code: "no_keys", meta: { switches } });
    }
    if (this.usableKeyCount() === 0) {
      throw new PoolError("No provider is configured. Set a model id in config.js for a provider that has keys in .env, then restart the server.", { status: 503, code: "not_configured", meta: { switches } });
    }

    for (;;) {
      const key = this.pickKey(skip);
      if (previous && previousReason) {
        const text = key
          ? `${this.named(previous)} ${previousReason}, switched to ${this.named(key)}`
          : `${this.named(previous)} ${previousReason}, no other key available`;
        switches.push(text);
        this.addEvent(text);
      }
      if (!key && rejected) {
        const provider = this.providers[rejected.key.provider].label;
        throw new PoolError(
          `${provider} ${rejected.outcome.reason}. Check the model id and endpoint in config.js.`,
          { status: 502, code: "request_rejected", meta: this.meta(rejected.key, switches) }
        );
      }
      if (!key) throw this.unavailableError(switches, skip);

      let outcome = await this.attempt(key, body);
      if (outcome.kind === "transient") {
        this.logger.log(`[keys] ${key.label}: ${outcome.detail}. Retrying once on the same key.`);
        outcome = await this.attempt(key, body);
      }

      if (outcome.kind === "ok") {
        const usage = this.recordUsage(key, outcome.data);
        return { data: outcome.data, meta: { ...this.meta(key, switches), usage } };
      }

      previous = key;
      if (outcome.kind === "rate") {
        key.state = "exhausted";
        key.availableAt = this.now() + outcome.cooldownMs;
        key.detail = outcome.detail;
        previousReason = outcome.reason;
        key.reason = outcome.reason;
      } else if (outcome.kind === "auth") {
        key.state = "invalid";
        key.detail = outcome.detail;
        previousReason = outcome.reason;
        key.reason = outcome.reason;
      } else if (outcome.kind === "transient") {
        skip.add(key);
        previousReason = outcome.reason;
      } else {
        // Other 4xx: the provider rejected the request itself (for example a model without
        // image input). Other keys of the same provider would get the same answer, so skip
        // that provider for this request and try the next one.
        for (const k of this.keys) if (k.provider === key.provider) skip.add(k);
        rejected = { key, outcome };
        previousReason = outcome.reason;
      }
    }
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

  meta(key, switches) {
    return {
      provider: key.provider,
      providerLabel: this.providers[key.provider].label,
      keyNumber: key.number,
      keyLabel: key.label,
      model: this.config.providers[key.provider]?.model ?? null,
      switches: [...switches]
    };
  }

  unavailableError(switches, skip) {
    const configured = this.keys.filter((k) => this.providers[k.provider]?.configured);
    const waiting = configured.filter((k) => k.state === "exhausted").sort((a, b) => a.availableAt - b.availableAt);
    const failedNow = configured.filter((k) => skip.has(k));
    let message;
    if (failedNow.length > 0) {
      // These keys are not marked as unavailable; the next request tries them again.
      message = "Every available API key failed with a server or network error. Check the connection and send again.";
    } else if (waiting.length > 0) {
      const first = waiting[0];
      const when = new Date(first.availableAt).toISOString().slice(11, 16);
      message = `All API keys are rate-limited or invalid. The earliest one, ${first.label}, becomes available at ${when} UTC (in ${formatDuration(first.availableAt - this.now())}). Why it stopped: ${first.reason || first.detail}.`;
    } else {
      message = "All API keys are invalid. Check the keys in .env and restart the server.";
    }
    return new PoolError(message, { status: 503, code: "keys_unavailable", meta: { switches: [...switches] } });
  }

  async attempt(key, body) {
    const p = this.config.providers[key.provider];
    const timeoutMs = (this.config.requestTimeoutSeconds || 90) * 1000;
    let res;
    try {
      res = await this.fetch(p.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key.secret}`,
          ...(p.extraHeaders || {})
        },
        body: JSON.stringify({ ...body, ...(p.extraBody || {}), model: p.model }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      const reason = err?.name === "TimeoutError" ? "request timed out" : "network error";
      return { kind: "transient", detail: reason, reason: explainFailure("transient", 0, reason) };
    }

    let text = "";
    try {
      text = await res.text();
    } catch {
      return { kind: "transient", detail: "response could not be read", reason: explainFailure("transient", 0, "response could not be read") };
    }

    if (res.ok) {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return { kind: "transient", detail: "response was not JSON", reason: explainFailure("transient", 0, "response was not JSON") };
      }
      // Some providers report errors inside a 200 response.
      if (data && data.error && !Array.isArray(data.choices)) {
        const code = Number(data.error.code);
        const status = Number.isInteger(code) && code >= 400 && code < 600 ? code : 500;
        return this.classify(status, JSON.stringify(data.error), res.headers, key);
      }
      return { kind: "ok", data };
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
    if (status === 401 || status === 402 || status === 403) return { kind: "auth", status, detail, reason: explainFailure("auth", status, detail) };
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
    this.refresh();
    const t = this.now();
    const active = this.pickKey();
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
      keys: this.keys.map((k) => {
        const configured = this.providers[k.provider]?.configured;
        let state = k.state;
        if (!configured) state = "not configured";
        else if (k === active) state = "active";
        return {
          label: k.label,
          provider: k.provider,
          providerLabel: this.providers[k.provider].label,
          number: k.number,
          model: configured ? this.config.providers[k.provider].model : null,
          state,
          availableAt: k.state === "exhausted" ? k.availableAt : null,
          remainingSeconds: k.state === "exhausted" ? Math.max(0, Math.ceil((k.availableAt - t) / 1000)) : null,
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
