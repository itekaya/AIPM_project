// Access code, per-visitor limits and environment variables for hosted deployments. No external network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp, envFromProcess } from "../server.js";

const config = {
  providers: {
    groq: { label: "Groq", endpoint: "https://example.invalid/groq", model: "test-groq-model", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} }
  },
  rateLimitErrorPatterns: [],
  rateLimit: { windowSeconds: 600, tutorPerWindow: 2, accessAttemptsPerWindow: 3 }
};

const reply = { student_ink_reading: "", reply: { text: "Hi! What are you working on?", diagram: null } };
const fetchImpl = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 });
const quiet = { log() {}, error() {} };

async function start(options) {
  const { app } = createApp({ config, fetchImpl, logger: quiet, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

function postTutor(base, headers = {}) {
  return fetch(`${base}/api/tutor`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ text: "hello" })
  });
}

test("envFromProcess keeps only key, order and access code variables", () => {
  const env = envFromProcess({
    GROQ_API_KEY_1: " gsk-1 ",
    OPENROUTER_API_KEY_2: "or-2",
    PROVIDER_ORDER: "groq",
    ACCESS_CODE: "osmosis",
    GROQ_API_KEY_3: "",
    PATH: "/usr/bin",
    HOME: "/root",
    PORT: "10000"
  });
  assert.deepEqual(env, { GROQ_API_KEY_1: "gsk-1", OPENROUTER_API_KEY_2: "or-2", PROVIDER_ORDER: "groq", ACCESS_CODE: "osmosis" });
});

test("without ACCESS_CODE the API stays open", async () => {
  const { server, base } = await start({ env: { GROQ_API_KEY_1: "dummy" } });
  try {
    assert.deepEqual(await (await fetch(`${base}/api/access`)).json(), { required: false });
    assert.equal((await postTutor(base)).status, 200);
    assert.equal((await fetch(`${base}/api/keys/status`)).status, 200);
  } finally {
    server.close();
  }
});

test("with ACCESS_CODE the API needs the code", async () => {
  const { server, base } = await start({ env: { GROQ_API_KEY_1: "dummy", ACCESS_CODE: "osmosis" } });
  try {
    assert.deepEqual(await (await fetch(`${base}/api/access`)).json(), { required: true });

    const denied = await postTutor(base);
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).code, "access_code");
    assert.equal((await postTutor(base, { "X-Access-Code": "wrong" })).status, 401);
    assert.equal((await fetch(`${base}/api/keys/status`)).status, 401);

    const ok = await postTutor(base, { "X-Access-Code": "osmosis" });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).result.reply.text, reply.reply.text);
    assert.equal((await fetch(`${base}/api/keys/status`, { headers: { "X-Access-Code": "osmosis" } })).status, 200);

    // The page itself and its scripts load without the code.
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/access.js`)).status, 200);
  } finally {
    server.close();
  }
});

test("POST /api/access checks the code and limits attempts", async () => {
  const { server, base } = await start({ env: { GROQ_API_KEY_1: "dummy", ACCESS_CODE: "osmosis" } });
  const attempt = (code) =>
    fetch(`${base}/api/access`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  try {
    assert.equal((await attempt("osmosis")).status, 200);
    assert.equal((await attempt("nope")).status, 401);
    assert.equal((await attempt("nope")).status, 401);
    const limited = await attempt("osmosis");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.match((await limited.json()).error, /Too many access code attempts/);
  } finally {
    server.close();
  }
});

test("tutor messages are limited per visitor", async () => {
  const { server, base } = await start({ env: { GROQ_API_KEY_1: "dummy" } });
  try {
    assert.equal((await postTutor(base)).status, 200);
    assert.equal((await postTutor(base)).status, 200);
    const limited = await postTutor(base);
    assert.equal(limited.status, 429);
    assert.match((await limited.json()).error, /Too many messages/);
  } finally {
    server.close();
  }
});

test("behind a proxy, visitors are told apart by X-Forwarded-For", async () => {
  const { server, base } = await start({ env: { GROQ_API_KEY_1: "dummy" }, trustProxy: true });
  try {
    const as = (ip) => postTutor(base, { "X-Forwarded-For": ip });
    assert.equal((await as("1.1.1.1")).status, 200);
    assert.equal((await as("1.1.1.1")).status, 200);
    assert.equal((await as("1.1.1.1")).status, 429);
    assert.equal((await as("2.2.2.2")).status, 200);
  } finally {
    server.close();
  }
});
