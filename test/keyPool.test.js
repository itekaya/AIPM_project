// Key pool tests with a mocked fetch and a controlled clock. No network, no real keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { KeyPool, parseKeys, parseRetryAfter, msUntilNextUtcMidnight } from "../keyPool.js";

const config = {
  providers: {
    openrouter: { label: "OpenRouter", endpoint: "https://example.invalid/or", model: "test-model-or", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} },
    groq: { label: "Groq", endpoint: "https://example.invalid/groq", model: "test-model-groq", defaultRateLimitCooldownSeconds: 30, extraHeaders: {} }
  },
  rateLimitErrorPatterns: ["PUT_QUOTA_ERROR_TEXT_HERE", "quota exceeded"],
  requestTimeoutSeconds: 5
};

const env = {
  OPENROUTER_API_KEY_1: "sk-or-secret-1",
  OPENROUTER_API_KEY_2: "sk-or-secret-2",
  GROQ_API_KEY_1: "gsk-secret-1",
  PROVIDER_ORDER: "openrouter,groq"
};

const okBody = { choices: [{ message: { content: "{}" } }] };
const silent = { log() {}, error() {} };

// Returns a pool plus a log of which key was used for each call.
// `handler(keyName, callIndex)` returns { status, body, headers } or throws for a network error.
function setup(handler, { envOverride = env, cfg = config, start = Date.UTC(2026, 0, 10, 12, 0, 0) } = {}) {
  let now = start;
  const calls = [];
  const bySecret = Object.fromEntries(Object.entries(envOverride).filter(([k]) => k.includes("_API_KEY_")).map(([k, v]) => [v, k]));
  const fetchImpl = async (url, init) => {
    const keyName = bySecret[init.headers.Authorization.replace("Bearer ", "")];
    const body = JSON.parse(init.body);
    calls.push({ url, keyName, model: body.model });
    const r = handler(keyName, calls.length - 1);
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? okBody), { status: r.status ?? 200, headers: r.headers });
  };
  const pool = new KeyPool({ env: envOverride, config: cfg, fetchImpl, now: () => now, logger: silent });
  return { pool, calls, advance: (ms) => { now += ms; }, now: () => now };
}

const keyState = (pool, label) => pool.status().keys.find((k) => k.label === label).state;

test("parseKeys orders by PROVIDER_ORDER then number and ignores empty or placeholder values", () => {
  const keys = parseKeys({
    GROQ_API_KEY_2: "g2",
    GROQ_API_KEY_1: "g1",
    OPENROUTER_API_KEY_10: "o10",
    OPENROUTER_API_KEY_2: "o2",
    OPENROUTER_API_KEY_3: "",
    OPENROUTER_API_KEY_4: "PUT_OPENROUTER_KEY_HERE",
    PROVIDER_ORDER: "groq, openrouter",
    OTHER: "x"
  }, config.providers);
  assert.deepEqual(keys.map((k) => `${k.provider}:${k.number}`), ["groq:1", "groq:2", "openrouter:2", "openrouter:10"]);
});

test("stays on the first key while it works (no round-robin)", async () => {
  const { pool, calls } = setup(() => ({ status: 200 }));
  for (let i = 0; i < 3; i++) await pool.chat({ messages: [] });
  assert.deepEqual(calls.map((c) => c.keyName), ["OPENROUTER_API_KEY_1", "OPENROUTER_API_KEY_1", "OPENROUTER_API_KEY_1"]);
  assert.equal(calls[0].model, "test-model-or");
});

test("429 on key 1 switches to key 2 within the same request", async () => {
  const { pool, calls } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 429, body: { error: { message: "Rate limit exceeded" } } } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.deepEqual(calls.map((c) => c.keyName), ["OPENROUTER_API_KEY_1", "OPENROUTER_API_KEY_2"]);
  assert.equal(meta.provider, "openrouter");
  assert.equal(meta.keyNumber, 2);
  assert.equal(meta.switches.length, 1);
  assert.match(meta.switches[0], /^OpenRouter key 1 \(.+?\) hit a rate limit \(HTTP 429: .*\), resting 1 min, switched to OpenRouter key 2 \(.+\)$/);
  assert.equal(keyState(pool, "OpenRouter key 1"), "exhausted");
  assert.equal(keyState(pool, "OpenRouter key 2"), "active");
});

test("cooldown expiry brings key 1 back and the pool prefers it again", async () => {
  let limited = true;
  const { pool, calls, advance } = setup((key) => (key === "OPENROUTER_API_KEY_1" && limited ? { status: 429 } : { status: 200 }));
  await pool.chat({ messages: [] });
  limited = false;

  advance(30_000);
  await pool.chat({ messages: [] });
  assert.equal(calls.at(-1).keyName, "OPENROUTER_API_KEY_2", "still cooling down after 30 s");

  advance(31_000);
  assert.equal(keyState(pool, "OpenRouter key 1"), "active");
  await pool.chat({ messages: [] });
  assert.equal(calls.at(-1).keyName, "OPENROUTER_API_KEY_1");
});

test("Retry-After header sets the cooldown", async () => {
  const { pool, advance } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 429, headers: { "Retry-After": "5" } } : { status: 200 }));
  await pool.chat({ messages: [] });
  const k1 = pool.status().keys.find((k) => k.number === 1 && k.provider === "openrouter");
  assert.equal(k1.remainingSeconds, 5);
  advance(5_000);
  assert.equal(keyState(pool, "OpenRouter key 1"), "active");
});

test("daily limit text sets the cooldown to the next UTC midnight", async () => {
  const start = Date.UTC(2026, 0, 10, 20, 0, 0);
  const { pool } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 429, body: { error: { message: "Rate limit exceeded: free-models-per-day" } } } : { status: 200 }), { start });
  await pool.chat({ messages: [] });
  const k1 = pool.status().keys.find((k) => k.label === "OpenRouter key 1");
  assert.equal(k1.availableAt, Date.UTC(2026, 0, 11, 0, 0, 0));
  assert.equal(k1.remainingSeconds, 4 * 3600);
});

test("body matching rateLimitErrorPatterns is treated as a quota error", async () => {
  const { pool } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 400, body: { error: { message: "Monthly Quota Exceeded for this key" } } } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(meta.keyNumber, 2);
  assert.equal(keyState(pool, "OpenRouter key 1"), "exhausted");
});

test("an error object inside a 200 response is classified by its code", async () => {
  const { pool } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 200, body: { error: { code: 429, message: "Rate limit" } } } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(meta.keyNumber, 2);
});

test("switches across providers in PROVIDER_ORDER", async () => {
  const { pool, calls } = setup((key) => (key.startsWith("OPENROUTER") ? { status: 429 } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.deepEqual(calls.map((c) => c.keyName), ["OPENROUTER_API_KEY_1", "OPENROUTER_API_KEY_2", "GROQ_API_KEY_1"]);
  assert.equal(calls[2].model, "test-model-groq");
  assert.equal(meta.provider, "groq");
  assert.equal(meta.switches.length, 2);
  assert.match(meta.switches[0], /^OpenRouter key 1 \(.+?\) hit a rate limit .*, switched to OpenRouter key 2 \(.+\)$/);
  assert.match(meta.switches[1], /^OpenRouter key 2 \(.+?\) hit a rate limit .*, switched to Groq key 1 \(.+\)$/);
});

test("extraBody fields are sent only to their provider", async () => {
  const bodies = [];
  const cfg = { ...config, providers: { ...config.providers, groq: { ...config.providers.groq, extraBody: { reasoning_effort: "none" } } } };
  const fetchImpl = async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(init.headers.Authorization.includes("sk-or") ? { error: { code: 429 } } : okBody), { status: 200 });
  };
  const pool = new KeyPool({ env, config: cfg, fetchImpl, logger: silent });
  await pool.chat({ messages: [] });
  assert.equal(bodies[0].body.reasoning_effort, undefined);
  assert.equal(bodies.at(-1).body.reasoning_effort, "none");
  assert.equal(bodies.at(-1).body.model, "test-model-groq");
});

test("all keys exhausted returns an error naming the earliest available key", async () => {
  const { pool } = setup((key) => ({ status: 429, headers: key === "GROQ_API_KEY_1" ? { "Retry-After": "20" } : undefined }));
  await assert.rejects(pool.chat({ messages: [] }), (err) => {
    assert.equal(err.code, "keys_unavailable");
    assert.equal(err.status, 503);
    assert.match(err.message, /All API keys are rate-limited or invalid/);
    assert.match(err.message, /Groq key 1 for test-model-groq, becomes available at 12:00 UTC \(in 20 s\)/);
    return true;
  });
  // A following request fails immediately without calling the provider.
  await assert.rejects(pool.chat({ messages: [] }), /All API keys are rate-limited or invalid/);
});

test("401 marks a key invalid until restart and moves to the next key", async () => {
  const { pool, calls, advance } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 401, body: { error: { message: "Invalid API key" } } } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(meta.keyNumber, 2);
  assert.match(meta.switches[0], /^OpenRouter key 1 \(.+?\) was refused \(HTTP 401: .*wrong, mistyped or revoked.*\), not used again until the server restarts, switched to OpenRouter key 2 \(.+\)$/);
  assert.equal(keyState(pool, "OpenRouter key 1"), "invalid");
  advance(48 * 3600 * 1000);
  assert.equal(keyState(pool, "OpenRouter key 1"), "invalid");
  await pool.chat({ messages: [] });
  assert.equal(calls.filter((c) => c.keyName === "OPENROUTER_API_KEY_1").length, 1);
});

test("402 and 403 also mark keys invalid", async () => {
  const { pool } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 402 } : key === "OPENROUTER_API_KEY_2" ? { status: 403 } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(meta.provider, "groq");
  assert.equal(keyState(pool, "OpenRouter key 1"), "invalid");
  assert.equal(keyState(pool, "OpenRouter key 2"), "invalid");
});

test("all keys invalid returns a plain error", async () => {
  const { pool } = setup(() => ({ status: 401 }));
  await assert.rejects(pool.chat({ messages: [] }), /All API keys are invalid/);
});

test("5xx retries once on the same key, then moves on", async () => {
  const { pool, calls } = setup((key) => (key === "OPENROUTER_API_KEY_1" ? { status: 503 } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.deepEqual(calls.map((c) => c.keyName), ["OPENROUTER_API_KEY_1", "OPENROUTER_API_KEY_1", "OPENROUTER_API_KEY_2"]);
  assert.equal(meta.keyNumber, 2);
  assert.match(meta.switches[0], /OpenRouter key 1 \(.+?\) could not be reached or had a server problem \(HTTP 503.*\).*, switched to OpenRouter key 2 \(.+\)/);
  // The key is not marked unavailable: the next request starts on key 1 again.
  assert.equal(keyState(pool, "OpenRouter key 1"), "active");
});

test("a 5xx followed by success on the retry stays on the same key", async () => {
  const { pool, calls } = setup((key, i) => (i === 0 ? { status: 500 } : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(calls.length, 2);
  assert.equal(meta.keyNumber, 1);
  assert.deepEqual(meta.switches, []);
});

test("network errors retry once, then move on", async () => {
  const { pool, calls } = setup((key) => {
    if (key === "OPENROUTER_API_KEY_1") throw new TypeError("fetch failed");
    return { status: 200 };
  });
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(calls.filter((c) => c.keyName === "OPENROUTER_API_KEY_1").length, 2);
  assert.equal(meta.keyNumber, 2);
});

test("other 4xx errors skip the rest of that provider's keys and try the next provider", async () => {
  const { pool, calls } = setup((key) => (key.startsWith("OPENROUTER")
    ? { status: 404, body: { error: { message: "No endpoints found that support image input" } } }
    : { status: 200 }));
  const { meta } = await pool.chat({ messages: [] });
  assert.deepEqual(calls.map((c) => c.keyName), ["OPENROUTER_API_KEY_1", "GROQ_API_KEY_1"]);
  assert.equal(meta.provider, "groq");
  assert.match(meta.switches[0], /^OpenRouter key 1 \(.+?\) rejected the request \(HTTP 404: .*No endpoints found that support image input.*\), switched to Groq key 1 \(.+\)$/);
  // The key itself is not marked: it is not a key problem.
  assert.equal(keyState(pool, "OpenRouter key 1"), "active");
});

test("when every provider rejects the request, the provider's message is returned", async () => {
  const { pool, calls } = setup(() => ({ status: 400, body: { error: { message: "model not found" } } }));
  await assert.rejects(pool.chat({ messages: [] }), (err) => {
    assert.equal(err.code, "request_rejected");
    assert.match(err.message, /Groq rejected the request \(HTTP 400: .*model not found/);
    return true;
  });
  assert.equal(calls.length, 2, "one call per provider");
});

test("providers with a placeholder model are skipped and reported", async () => {
  const cfg = { ...config, providers: { ...config.providers, openrouter: { ...config.providers.openrouter, model: "PUT_OPENROUTER_MODEL_ID_HERE" } } };
  const { pool, calls } = setup(() => ({ status: 200 }), { cfg });
  const { meta } = await pool.chat({ messages: [] });
  assert.equal(meta.provider, "groq");
  assert.ok(calls.every((c) => c.keyName.startsWith("GROQ")));
  const status = pool.status();
  assert.ok(status.notices.includes("OpenRouter model not set in config.js"));
  assert.equal(status.keys.find((k) => k.label === "OpenRouter key 1").state, "not configured");
});

test("no configured provider and no keys give plain errors without calling fetch", async () => {
  const cfg = {
    ...config,
    providers: {
      openrouter: { ...config.providers.openrouter, model: "PUT_OPENROUTER_MODEL_ID_HERE" },
      groq: { ...config.providers.groq, model: "PUT_GROQ_MODEL_ID_HERE" }
    }
  };
  const a = setup(() => ({ status: 200 }), { cfg });
  await assert.rejects(a.pool.chat({ messages: [] }), /No provider is configured/);
  assert.equal(a.calls.length, 0);

  const b = setup(() => ({ status: 200 }), { envOverride: {} });
  await assert.rejects(b.pool.chat({ messages: [] }), /No API keys found/);
  assert.ok(b.pool.status().notices.includes("No API keys found. Copy .env.example to .env and add keys."));
});

test("keys never appear in status, errors, or switch messages", async () => {
  const { pool } = setup((key) => (key === "OPENROUTER_API_KEY_1"
    ? { status: 401, body: { error: { message: "Key sk-or-secret-1 is invalid" } } }
    : { status: 400, body: { error: { message: "bad request for gsk-secret-1 and sk-or-secret-2" } } }));
  let message = "";
  try {
    await pool.chat({ messages: [] });
  } catch (err) {
    message = err.message + JSON.stringify(err.meta);
  }
  const everything = message + JSON.stringify(pool.status());
  for (const secret of ["sk-or-secret-1", "sk-or-secret-2", "gsk-secret-1"]) {
    assert.ok(!everything.includes(secret), `${secret} leaked`);
  }
  assert.match(message, /\[OpenRouter key 2\]/);
});

test("helpers: Retry-After parsing and UTC midnight", () => {
  const now = Date.UTC(2026, 0, 10, 23, 59, 0);
  assert.equal(parseRetryAfter("12", now), 12_000);
  assert.equal(parseRetryAfter(new Date(now + 90_000).toUTCString(), now), 90_000);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(msUntilNextUtcMidnight(now), 60_000);
});

test("token usage reported by the provider is summed per key", async () => {
  const usage = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 };
  const { pool } = setup((key, i) => {
    if (key === "OPENROUTER_API_KEY_1" && i >= 2) return { status: 429 };
    return { status: 200, body: i === 1 ? okBody : { ...okBody, usage } };
  });
  const first = await pool.chat({ messages: [] });
  assert.deepEqual(first.meta.usage, { promptTokens: 120, completionTokens: 30, totalTokens: 150 });
  const second = await pool.chat({ messages: [] });
  assert.equal(second.meta.usage, null, "a response without usage reports none");
  await pool.chat({ messages: [] });   // key 1 is exhausted, key 2 answers

  const keys = Object.fromEntries(pool.status().keys.map((k) => [k.label, k.usage]));
  assert.deepEqual(keys["OpenRouter key 1"], { requests: 2, promptTokens: 120, completionTokens: 30, totalTokens: 150, unreported: 1 });
  assert.deepEqual(keys["OpenRouter key 2"], { requests: 1, promptTokens: 120, completionTokens: 30, totalTokens: 150, unreported: 0 });
  assert.equal(keys["Groq key 1"].requests, 0);
});
