// HTTP-level tests on a local port with a mocked provider fetch. No external network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp, parseEnv } from "../server.js";

const config = {
  providers: {
    openrouter: { label: "OpenRouter", endpoint: "https://example.invalid/or", model: "PUT_OPENROUTER_MODEL_ID_HERE", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} },
    groq: { label: "Groq", endpoint: "https://example.invalid/groq", model: "test-groq-model", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} }
  },
  rateLimitErrorPatterns: ["PUT_QUOTA_ERROR_TEXT_HERE"]
};

const env = parseEnv(`
# comment
OPENROUTER_API_KEY_1=dummy-or-1
GROQ_API_KEY_1="dummy-groq-1"
GROQ_API_KEY_2=dummy-groq-2
PROVIDER_ORDER=openrouter,groq
`);

const reply = {
  student_ink_reading: "what does this mean",
  reply: { text: "It says force equals mass times acceleration.", diagram: { width: 100, height: 60, elements: [{ type: "arrow", x1: 0, y1: 30, x2: 90, y2: 30 }] } }
};

let server;
let base;
let appStorage;
const calls = [];

before(async () => {
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    if (init.headers.Authorization === "Bearer dummy-groq-1") return new Response("{}", { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 });
  };
  const { app, storage } = createApp({ config, env, envFileFound: true, fetchImpl, logger: { log() {}, error() {} } });
  appStorage = storage;
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test("GET / serves the canvas page", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<canvas id="board"/);
});

test("GET /api/keys/status lists keys with labels only", async () => {
  const res = await fetch(`${base}/api/keys/status`);
  const s = await res.json();
  assert.deepEqual(s.keys.map((k) => `${k.label}:${k.state}`), ["OpenRouter key 1:not configured", "Groq key 1:active", "Groq key 2:ready"]);
  assert.ok(s.notices.includes("OpenRouter model not set in config.js"));
  assert.ok(!JSON.stringify(s).includes("dummy-"));
});

test("POST /api/tutor returns the validated result and meta with switches", async () => {
  const res = await fetch(`${base}/api/tutor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "what is this?", inkImage: "data:image/png;base64,iVBORw0KGgo=", regionImage: "data:image/jpeg;base64,/9j/4AAQ", history: [] })
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.result.reply.text, reply.reply.text);
  assert.equal(data.result.reply.diagram, null, "freehand diagram kill-switch defaults to off");
  assert.equal(data.meta.keyLabel, "Groq key 2");
  assert.match(data.meta.switches[0], /^Groq key 1 \(.+?\) hit a rate limit .*, switched to Groq key 2 \(.+\)$/);
  assert.ok(calls.every((c) => !c.url.includes("/or")), "unconfigured provider is never called");
});

test("a tutor call is written to the llm_calls log", async () => {
  const before = appStorage.db.prepare("SELECT COUNT(*) AS c FROM llm_calls WHERE feature = 'tutor'").get().c;
  await fetch(`${base}/api/tutor`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "log me" }) });
  const rows = appStorage.db.prepare("SELECT * FROM llm_calls WHERE feature = 'tutor' ORDER BY id").all();
  assert.equal(rows.length, before + 1);
  assert.equal(rows.at(-1).prompt_id, "tutor");
  assert.equal(rows.at(-1).role, "tutor");
  assert.equal(rows.at(-1).ok, 1);
});

test("GET /api/keys/status lists the roles", async () => {
  const s = await (await fetch(`${base}/api/keys/status`)).json();
  assert.deepEqual(s.roles.tutor, ["Groq (test-groq-model)"]);
});

test("job routes answer for known and unknown jobs", async () => {
  assert.equal((await fetch(`${base}/api/jobs/j_missing`)).status, 404);
  const list = await (await fetch(`${base}/api/courses/c_missing/jobs?active=1`)).json();
  assert.deepEqual(list.jobs, []);
});

test("POST /api/tutor answers a plain text message", async () => {
  const res = await fetch(`${base}/api/tutor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "hello" })
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).result.reply.text, reply.reply.text);
});

test("POST /api/tutor rejects an empty turn", async () => {
  const res = await fetch(`${base}/api/tutor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "", inkImage: null, regionImage: null })
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Type a message/);
});

test("server works with no .env file and reports it", async () => {
  const { app } = createApp({ config, env: {}, envFileFound: false, logger: { log() {}, error() {} } });
  const s2 = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${s2.address().port}/api/keys/status`);
    const s = await res.json();
    assert.equal(s.envFileFound, false);
    assert.ok(s.notices.includes("No API keys found. Copy .env.example to .env and add keys."));
  } finally {
    s2.close();
  }
});
