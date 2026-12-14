import test from "node:test";
import assert from "node:assert/strict";
import defaultConfig from "../config.js";
import { createLlm, LlmError } from "../lib/llm.js";
import { JobRunner } from "../lib/jobs.js";
import { openTestStorage } from "../lib/storage.js";
import { createApp } from "../server.js";

function makePrompt(id = "test_prompt") {
  return {
    id,
    version: 1,
    feature: "tutor",
    role: "tutor",
    requireKey: "reply",
    system: "You are a test prompt.",
    user: (input) => String(input?.text || "hello"),
    validate: (obj) => (obj && typeof obj.reply === "string" ? { ok: true, value: obj } : { ok: false, errors: ["missing reply"] })
  };
}

function makeFakePool({ promptTokens = 100000, completionTokens = 10000, model = "gemini-3.5-flash", delayMs = 0 } = {}) {
  let chatCalls = 0;
  let embedCalls = 0;
  return {
    roles: { tutor: [{ provider: "gemini", model }], embed: [{ provider: "gemini", model: "text-embedding" }] },
    get chatCalls() { return chatCalls; },
    get embedCalls() { return embedCalls; },
    async chat() {
      chatCalls++;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return {
        data: { choices: [{ message: { content: JSON.stringify({ reply: `ok #${chatCalls}` }) } }] },
        meta: {
          model,
          provider: "gemini",
          keyLabel: "gemini#1",
          latencyMs: 12,
          usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
        }
      };
    },
    async embed(texts) {
      embedCalls++;
      return {
        vectors: texts.map(() => [0.1, 0.2, 0.3]),
        model: "gemini/text-embedding",
        meta: { model: "gemini/text-embedding", keyLabel: "gemini#1", usage: { promptTokens: 100 } }
      };
    }
  };
}

test("default config enables hard global daily budget and request circuit breaker", () => {
  assert.equal(defaultConfig.budget.dailyMaxChf, 3.0);
  assert.equal(defaultConfig.budget.dailyMaxRequests, 250);
  assert.equal(defaultConfig.budget.maxInFlight, 8);
});

test("daily spend cap trips cleanly, blocks pool.chat, allows cache hits, and resets at UTC midnight", async () => {
  const storage = openTestStorage();
  let clock = Date.UTC(2026, 11, 15, 10, 0, 0);
  // 100k input @ CHF 1.32/1M = 0.132 + 10k output @ CHF 7.92/1M = 0.0792 -> CHF 0.2112 per call.
  const pool = makeFakePool({ promptTokens: 100000, completionTokens: 10000 });
  const config = {
    ...defaultConfig,
    budget: { dailyMaxChf: 0.40, dailyMaxRequests: 100, maxInFlight: 8, inFlightReserveChf: 0.02 }
  };
  const llm = createLlm({ pool, storage, logger: { log() {}, error() {} }, now: () => clock, config });
  const prompt = makePrompt("spend_test");

  // Call 1: CHF 0.2112 -> OK
  const r1 = await llm.callJson(prompt, { text: "first" }, { cache: true });
  assert.equal(r1.value.reply, "ok #1");
  assert.equal(pool.chatCalls, 1);

  // Call 2: CHF 0.4224 total -> OK (check ran while spend was 0.2112 < 0.40)
  const r2 = await llm.callJson(prompt, { text: "second" }, { cache: false });
  assert.equal(r2.value.reply, "ok #2");
  assert.equal(pool.chatCalls, 2);

  const st = llm.budgetStatus();
  assert.equal(st.tripped, true);
  assert.equal(st.reason, "daily_spend_cap");
  assert.ok(st.spendChf >= 0.40);

  // Call 3 (uncached): MUST trip circuit breaker WITHOUT touching pool.chat
  await assert.rejects(
    () => llm.callJson(prompt, { text: "third" }, { cache: false }),
    (err) => err instanceof LlmError && err.status === 429 && err.code === "daily_budget_exceeded"
  );
  assert.equal(pool.chatCalls, 2, "pool.chat must not be invoked once spend cap trips");

  // Cached hit for "first" STILL succeeds for free even while tripped!
  const cached = await llm.callJson(prompt, { text: "first" }, { cache: true });
  assert.equal(cached.value.reply, "ok #1");
  assert.equal(cached.meta.cached, true);
  assert.equal(pool.chatCalls, 2);

  // Advance clock past 00:00 UTC next day -> automatically resets
  clock = Date.UTC(2026, 11, 16, 0, 0, 5);
  assert.equal(llm.budgetStatus().tripped, false);
  assert.equal(llm.budgetStatus().spendChf, 0);
  const r4 = await llm.callJson(prompt, { text: "next_day" }, { cache: false });
  assert.equal(r4.value.reply, "ok #3");
  assert.equal(pool.chatCalls, 3);
});

test("daily request cap blocks both chat and embed calls", async () => {
  const storage = openTestStorage();
  const pool = makeFakePool({ promptTokens: 100, completionTokens: 20 });
  const config = {
    ...defaultConfig,
    budget: { dailyMaxChf: 50, dailyMaxRequests: 2, maxInFlight: 8, inFlightReserveChf: 0.01 }
  };
  const llm = createLlm({ pool, storage, logger: { log() {}, error() {} }, now: () => Date.UTC(2026, 11, 15, 12, 0, 0), config });
  const prompt = makePrompt("req_test");

  await llm.callJson(prompt, { text: "a" }, { cache: false });
  await llm.callJson(prompt, { text: "b" }, { cache: false });
  assert.equal(llm.budgetStatus().tripped, true);
  assert.equal(llm.budgetStatus().reason, "daily_request_cap");

  await assert.rejects(
    () => llm.callJson(prompt, { text: "c" }, { cache: false }),
    (err) => err instanceof LlmError && err.status === 429 && err.code === "daily_budget_exceeded"
  );
  await assert.rejects(
    () => llm.embed(["new uncached text"]),
    (err) => err instanceof LlmError && err.status === 429 && err.code === "daily_budget_exceeded"
  );
  assert.equal(pool.chatCalls, 2);
  assert.equal(pool.embedCalls, 0);
});

test("maxInFlight cap prevents concurrent bursts from exceeding concurrency limit", async () => {
  const storage = openTestStorage();
  const pool = makeFakePool({ promptTokens: 100, completionTokens: 20, delayMs: 60 });
  const config = {
    ...defaultConfig,
    budget: { dailyMaxChf: 50, dailyMaxRequests: 100, maxInFlight: 2, inFlightReserveChf: 0.01 }
  };
  const llm = createLlm({ pool, storage, logger: { log() {}, error() {} }, now: () => Date.UTC(2026, 11, 15, 12, 0, 0), config });
  const prompt = makePrompt("concurrency_test");

  const p1 = llm.callJson(prompt, { text: "1" }, { cache: false });
  const p2 = llm.callJson(prompt, { text: "2" }, { cache: false });
  await assert.rejects(
    () => llm.callJson(prompt, { text: "3" }, { cache: false }),
    (err) => err instanceof LlmError && err.status === 429 && err.code === "concurrency_limit"
  );
  await Promise.all([p1, p2]);
  assert.equal(pool.chatCalls, 2);
  // After in-flight calls settle, new requests work again
  await llm.callJson(prompt, { text: "4" }, { cache: false });
  assert.equal(pool.chatCalls, 3);
});

test("JobRunner fails fast on daily_budget_exceeded without retry loops", async () => {
  const storage = openTestStorage();
  const pool = makeFakePool({ promptTokens: 100, completionTokens: 20 });
  const config = {
    ...defaultConfig,
    budget: { dailyMaxChf: 50, dailyMaxRequests: 1, maxInFlight: 8, inFlightReserveChf: 0.01 }
  };
  const clock = Date.UTC(2026, 11, 15, 14, 0, 0);
  const llm = createLlm({ pool, storage, logger: { log() {}, error() {} }, now: () => clock, config });
  // Exhaust the 1-request budget first
  await llm.callJson(makePrompt("burn"), { text: "burn" }, { cache: false });

  let runCalls = 0;
  const runner = new JobRunner({ storage, llm, pool, logger: { log() {}, error() {} }, maxAttempts: 3, now: () => clock });
  runner.register("exam_generate", {
    stages: ["gen"],
    plan: () => [{ key: "q1", input: {} }],
    run: async ({ llm: jobLlm }) => {
      runCalls++;
      await jobLlm.callJson(makePrompt("exam_q"), { text: "q1" }, { cache: false });
    }
  });
  const jobId = runner.enqueue("exam_generate", { courseId: null, payload: {} });
  await runner.drain();
  const status = runner.status(jobId);
  assert.equal(status.status, "failed");
  assert.match(status.error, /Daily AI request cap reached/);
  assert.equal(runCalls, 1, "JobRunner must fail fast in 1 attempt instead of retrying 3 times");
});

test("HTTP /api/budget, /api/config, /api/tutor, and document upload enforce daily circuit breaker", async () => {
  const storage = openTestStorage();
  const clock = Date.UTC(2026, 11, 15, 16, 0, 0);
  let upstreamCalls = 0;
  const fetchImpl = async () => {
    upstreamCalls++;
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: { text: "What derivative rule applies to x^2?" },
        hint_level: 1,
        turn_stage: "hint"
      }) } }],
      usage: { prompt_tokens: 500, completion_tokens: 100, total_tokens: 600 }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const { app } = createApp({
    storage,
    fetchImpl,
    now: () => clock,
    logger: { log() {}, error() {} },
    env: {
      GEMINI_API_KEY_1: "test-key-1",
      ACCESS_CODE: "SECRET-CODE",
      DAILY_BUDGET_CHF: "3",
      DAILY_MAX_LLM_REQUESTS: "1"
    }
  });

  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const headers = { "x-access-code": "SECRET-CODE", "content-type": "application/json" };

  try {
    // 1. Check /api/budget before any calls
    const b0 = await (await fetch(`${base}/api/budget`, { headers })).json();
    assert.equal(b0.dailyMaxChf, 3);
    assert.equal(b0.dailyMaxRequests, 1);
    assert.equal(b0.tripped, false);

    // 2. First tutor call succeeds
    const r1 = await fetch(`${base}/api/tutor`, { method: "POST", headers, body: JSON.stringify({ text: "Help with x^2" }) });
    assert.equal(r1.status, 200);
    assert.equal(upstreamCalls, 1);

    // 3. Budget is now tripped; /api/config exposes tripped=true
    const cfg = await (await fetch(`${base}/api/config`)).json();
    assert.equal(cfg.budget.tripped, true);
    assert.equal(cfg.budget.reason, "daily_request_cap");

    // 4. Second tutor call is blocked with HTTP 429 + Retry-After and ZERO upstream calls
    const r2 = await fetch(`${base}/api/tutor`, { method: "POST", headers, body: JSON.stringify({ text: "Second question" }) });
    assert.equal(r2.status, 429);
    assert.ok(Number(r2.headers.get("retry-after")) > 0);
    const j2 = await r2.json();
    assert.equal(j2.code, "daily_budget_exceeded");
    assert.equal(upstreamCalls, 1);

    // 5. Heavy PDF upload & exam generation are ALSO blocked before storing blobs/jobs
    const cRes = await (await fetch(`${base}/api/courses`, { method: "POST", headers, body: JSON.stringify({ name: "Test Course" }) })).json();
    const courseId = cRes.course?.id || cRes.id;
    const upRes = await fetch(`${base}/api/courses/${courseId}/documents`, {
      method: "POST",
      headers: { "x-access-code": "SECRET-CODE", "x-filename": "slides.pdf", "content-type": "application/pdf" },
      body: Buffer.from("%PDF-1.4 fake")
    });
    assert.equal(upRes.status, 429);
    const exRes = await fetch(`${base}/api/courses/${courseId}/exams`, {
      method: "POST",
      headers,
      body: JSON.stringify({ preset: "quiz" })
    });
    assert.equal(exRes.status, 429);
  } finally {
    server.close();
  }
});
