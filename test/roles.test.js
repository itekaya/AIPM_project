// Model roles on the key pool: candidate lists, per-(key, model) cooldowns, image limits, embeddings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { KeyPool } from "../keyPool.js";

const silent = { log() {}, error() {} };
const okBody = { choices: [{ message: { content: "{}" } }] };

const providers = {
  openrouter: { label: "OpenRouter", endpoint: "https://example.invalid/or", embeddingsEndpoint: "https://example.invalid/or-embed", model: "or-default", maxImages: 8, defaultRateLimitCooldownSeconds: 60, extraBody: { a: 1 } },
  groq: { label: "Groq", endpoint: "https://example.invalid/groq", embeddingsEndpoint: null, model: "groq-default", maxImages: 3, defaultRateLimitCooldownSeconds: 60 }
};
const env = { OPENROUTER_API_KEY_1: "sk-or-1", GROQ_API_KEY_1: "gsk-1", GROQ_API_KEY_2: "gsk-2" };

// handler(call) -> { status, body }; call = { url, key, body }
function setup(config, handler = () => ({}), envOverride = env) {
  const calls = [];
  const secrets = Object.fromEntries(Object.entries(envOverride).map(([k, v]) => [v, k]));
  const fetchImpl = async (url, init) => {
    const call = { url, key: secrets[init.headers.Authorization.replace("Bearer ", "")], body: JSON.parse(init.body) };
    calls.push(call);
    const r = handler(call, calls.length - 1);
    return new Response(JSON.stringify(r.body ?? okBody), { status: r.status ?? 200 });
  };
  const pool = new KeyPool({ env: envOverride, config: { providers, rateLimitErrorPatterns: [], ...config }, fetchImpl, logger: silent });
  return { pool, calls };
}

test("default roles come from the providers when config.models is missing, in PROVIDER_ORDER", async () => {
  const a = setup({}, undefined, { ...env, PROVIDER_ORDER: "groq,openrouter" });
  assert.deepEqual(a.pool.status().roles.tutor, ["Groq (groq-default)", "OpenRouter (or-default)"]);
  assert.deepEqual(a.pool.status().roles.embed, []);
  await a.pool.chat({ messages: [] }, { role: "fast" });
  assert.equal(a.calls[0].key, "GROQ_API_KEY_1");

  const b = setup({}, undefined, { ...env, PROVIDER_ORDER: "openrouter,groq" });
  assert.deepEqual(b.pool.status().roles.reasoning, ["OpenRouter (or-default)", "Groq (groq-default)"]);
});

test("a candidate can override the model and extraBody", async () => {
  const { pool, calls } = setup({ models: { tutor: [{ provider: "openrouter", model: "or-big", extraBody: { b: 2 } }] } });
  const { meta } = await pool.chat({ messages: [] }, { role: "tutor" });
  assert.equal(calls[0].body.model, "or-big");
  assert.equal(calls[0].body.a, 1, "provider extraBody is kept");
  assert.equal(calls[0].body.b, 2);
  assert.equal(meta.model, "or-big");
  assert.equal(meta.role, "tutor");
});

test("a 429 on (key, model A) does not block (key, model B) used by another role", async () => {
  const models = {
    tutor: [{ provider: "groq", model: "model-a" }],
    fast: [{ provider: "groq", model: "model-b" }]
  };
  const { pool, calls } = setup({ models }, (c) => (c.key === "GROQ_API_KEY_1" && c.body.model === "model-a" ? { status: 429 } : {}));
  const t = await pool.chat({ messages: [] }, { role: "tutor" });
  assert.equal(t.meta.keyLabel, "Groq key 2", "key 1 is limited for model-a, key 2 takes over");
  const f = await pool.chat({ messages: [] }, { role: "fast" });
  assert.equal(f.meta.keyLabel, "Groq key 1", "key 1 still works for model-b");
  assert.equal(calls.at(-1).body.model, "model-b");
  const s = pool.status();
  assert.deepEqual(s.keys.find((k) => k.label === "Groq key 1").limited.map((l) => l.model), ["model-a"]);
  assert.match(s.keys.find((k) => k.label === "Groq key 1").limited[0].reason, /rate limit/);
});

test("images above a candidate's maxImages skip that candidate", async () => {
  const models = { tutor: [{ provider: "groq" }, { provider: "openrouter" }] };
  const { pool, calls } = setup({ models });
  const { meta } = await pool.chat({ messages: [] }, { role: "tutor", images: 4 });
  assert.equal(meta.provider, "openrouter");
  assert.equal(calls.length, 1);
  await pool.chat({ messages: [] }, { role: "tutor", images: 3 });
  assert.equal(calls.at(-1).url, "https://example.invalid/groq");
});

test("a 400 moves to the next candidate even when both use the same provider", async () => {
  const models = { tutor: [{ provider: "groq", model: "bad" }, { provider: "groq", model: "good" }] };
  const { pool, calls } = setup({ models }, (c) => (c.body.model === "bad" ? { status: 400, body: { error: { message: "no such model" } } } : {}));
  const { meta } = await pool.chat({ messages: [] }, { role: "tutor" });
  assert.equal(meta.model, "good");
  assert.deepEqual(calls.map((c) => `${c.key}:${c.body.model}`), ["GROQ_API_KEY_1:bad", "GROQ_API_KEY_1:good"]);
  assert.match(meta.switches[0], /switched to Groq key 1 \(good\)$/);
});

test("a role with no models gives a clear error", async () => {
  const { pool } = setup({ models: { tutor: [] } });
  await assert.rejects(pool.chat({ messages: [] }, { role: "tutor" }), (err) => {
    assert.equal(err.code, "no_role");
    assert.match(err.message, /No model is configured for tutor\. Set config\.models\.tutor in config\.js\./);
    return true;
  });
  assert.equal(pool.hasRole("tutor"), false);
});

test("embed() posts to the embeddings endpoint and returns vectors in index order", async () => {
  const models = { embed: [{ provider: "groq", model: "nope" }, { provider: "openrouter", model: "embed-1" }] };
  const { pool, calls } = setup({ models }, () => ({
    body: { data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }], usage: { prompt_tokens: 7 } }
  }));
  const out = await pool.embed(["a", "b"]);
  assert.deepEqual(out.vectors, [[1, 0], [0, 1]]);
  assert.equal(out.model, "openrouter/embed-1");
  assert.equal(calls[0].url, "https://example.invalid/or-embed");
  assert.deepEqual(calls[0].body.input, ["a", "b"]);
  assert.equal(calls[0].body.model, "embed-1");
  assert.equal(out.meta.usage.promptTokens, 7);
});

test("embed() without an embed role throws no_embed_role", async () => {
  const { pool } = setup({ models: { embed: [] } });
  await assert.rejects(pool.embed(["a"]), (err) => {
    assert.equal(err.code, "no_embed_role");
    assert.equal(err.status, 503);
    return true;
  });
});

test("nextAvailableAt reports now when usable, else the earliest slot", async () => {
  const models = { tutor: [{ provider: "openrouter" }] };
  const { pool } = setup({ models }, () => ({ status: 429 }));
  assert.equal(pool.nextAvailableAt("tutor"), pool.now());
  await assert.rejects(pool.chat({ messages: [] }, { role: "tutor" }), /rate-limited/);
  assert.ok(pool.nextAvailableAt("tutor") > pool.now());
});

test("status() lists roles and never contains a secret", async () => {
  const { pool } = setup({ models: { tutor: [{ provider: "groq" }] } }, () => ({ status: 401, body: { error: { message: "bad key gsk-1" } } }));
  await pool.chat({ messages: [] }, { role: "tutor" }).catch(() => {});
  const s = pool.status();
  assert.deepEqual(s.roles.tutor, ["Groq (groq-default)"]);
  const text = JSON.stringify(s);
  for (const secret of ["sk-or-1", "gsk-1", "gsk-2"]) assert.ok(!text.includes(secret), `${secret} leaked`);
});
