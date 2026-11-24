// Usage report and cost estimate, prompt routing overrides, cache housekeeping, course progress.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLlm, usageReport, priceFor, pruneCache } from "../lib/llm.js";
import { createCourse } from "../lib/courses.js";
import { makeStorage, startApp } from "./helpers.js";

const silent = { log() {}, error() {} };
const prompt = {
  id: "demo", version: 1, role: "fast", feature: "classify", temperature: 0.1, maxTokens: 100,
  system: "sys", user: (i) => `hello ${i.name}`, validate: (o) => ({ ok: true, value: o })
};

function setup(config = {}) {
  const storage = makeStorage();
  const calls = [];
  const pool = {
    roles: { fast: [{ provider: "groq", model: "m1" }], reasoning: [{ provider: "groq", model: "m2" }] },
    async chat(body, opts) {
      calls.push(opts);
      return {
        data: { choices: [{ message: { content: JSON.stringify({ ok: 1, reply: "x" }) } }] },
        meta: { model: opts.role === "fast" ? "m1" : "m2", keyLabel: "k", switches: [], usage: { promptTokens: 1000000, completionTokens: 500000, totalTokens: 1500000 } }
      };
    }
  };
  return { storage, calls, llm: createLlm({ pool, storage, logger: silent, config }) };
}

test("usageReport totals per feature and model, cached share, and a cost only for priced models", async () => {
  const t = setup();
  try {
    await t.llm.callJson(prompt, { name: "a" });
    await t.llm.callJson(prompt, { name: "a" });   // cache hit
    await t.llm.callJson({ ...prompt, id: "demo2", feature: "other", role: "reasoning" }, { name: "b" });
    const free = usageReport(t.storage, {});
    assert.equal(free.totals.calls, 3);
    assert.equal(free.totals.cachedCalls, 1);
    assert.equal(free.totals.cachedPct, 33);
    assert.deepEqual(free.byFeature.map((f) => f.feature), ["classify", "other"]);
    assert.equal(free.estimatedCost, null);
    assert.equal(free.byModel.find((m) => m.model === "m1").calls, 2);

    const priced = usageReport(t.storage, { pricing: { "groq/m1": { inputPerMillion: 2, outputPerMillion: 4 } } });
    assert.equal(priced.estimatedCost, 4);   // 1M in * 2 + 0.5M out * 4 for the one real call to m1
    assert.equal(priced.byModel.find((m) => m.model === "m2").estimatedCost, null);
    assert.equal(priceFor({ m2: { inputPerMillion: 1 } }, "m2").inputPerMillion, 1);
    assert.equal(priceFor({}, "m1"), null);

    assert.equal(usageReport(t.storage, { since: Date.now() + 100000 }).totals.calls, 0);
  } finally {
    t.storage.cleanup();
  }
});

test("config.promptRoles wins over the role asked for", async () => {
  const t = setup({ promptRoles: { demo: "reasoning" } });
  try {
    await t.llm.callJson(prompt, { name: "x" }, { role: "fast" });
    assert.equal(t.calls[0].role, "reasoning");
  } finally {
    t.storage.cleanup();
  }
});

test("a cache hit updates last_used_at and pruneCache deletes only old unused rows", async () => {
  const t = setup();
  try {
    const db = t.storage.db;
    await t.llm.callJson(prompt, { name: "keep" });
    const key = db.prepare("SELECT key FROM llm_cache").get().key;
    db.prepare("UPDATE llm_cache SET created_at = 1, last_used_at = 1 WHERE key = ?").run(key);
    await t.llm.callJson(prompt, { name: "keep" });   // hit: used again
    assert.ok(db.prepare("SELECT last_used_at FROM llm_cache WHERE key = ?").get(key).last_used_at > 1);
    db.prepare("INSERT INTO llm_cache (key, prompt_id, prompt_version, value, model, created_at, last_used_at) VALUES ('old', 'x', 1, '{}', 'm', 1, 1)").run();
    assert.equal(pruneCache(t.storage, { olderThanDays: 180 }), 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM llm_cache").get().n, 1);
  } finally {
    t.storage.cleanup();
  }
});

test("GET /api/usage and /api/courses/:id/progress", async () => {
  const t = await startApp({ config: { providers: { groq: { label: "Groq", endpoint: "https://example.invalid/c", model: "m", extraHeaders: {} } }, rateLimitErrorPatterns: [], pricing: {} } });
  try {
    t.storage.db.prepare("INSERT INTO llm_calls (at, feature, model, prompt_tokens, completion_tokens, cached) VALUES (?, 'tutor', 'm', 10, 5, 0)").run(Date.now());
    const usage = await (await fetch(`${t.base}/api/usage`)).json();
    assert.deepEqual(Object.keys(usage).sort(), ["byFeature", "byModel", "estimatedCost", "totals"]);
    assert.equal(usage.byFeature[0].feature, "tutor");

    const { course } = createCourse(t.storage.db, { title: "C" });
    const p = await (await fetch(`${t.base}/api/courses/${course.id}/progress`)).json();
    assert.deepEqual(p, { documents: 0, hasMap: false, turns: 0, explainSessions: 0, gradedAttempts: 0, cardReviews: 0 });
    assert.equal((await fetch(`${t.base}/api/courses/nope/progress`)).status, 404);
  } finally {
    t.close();
  }
});
