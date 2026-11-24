// LLM layer: JSON validation + retry, cache, call log, usage summary.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLlm, LlmError, usageSummary } from "../lib/llm.js";
import { makeStorage } from "./helpers.js";

const silent = { log() {}, error() {} };

function setup(replies) {
  const storage = makeStorage();
  const queue = [...replies];
  const calls = [];
  const pool = {
    roles: { fast: [{ provider: "groq", model: "m1" }] },
    async chat(body, opts) {
      calls.push({ body, opts });
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return {
        data: { choices: [{ message: { content: typeof next === "string" ? next : JSON.stringify(next) } }] },
        meta: { model: "m1", keyLabel: "Groq key 1", switches: [], usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
      };
    }
  };
  return { storage, calls, llm: createLlm({ pool, storage, logger: silent }), rows: () => storage.db.prepare("SELECT * FROM llm_calls ORDER BY id").all() };
}

const prompt = {
  id: "demo", version: 1, role: "fast", feature: "classify", temperature: 0.1, maxTokens: 100,
  system: "sys",
  user: (input) => `type of ${input.name}`,
  validate: (obj) => (obj && typeof obj.type === "string" ? { ok: true, value: obj } : { ok: false, errors: ["type must be a string"] })
};

test("callJson returns the validated value; an identical second call comes from the cache", async () => {
  const t = setup([{ type: "slides" }]);
  try {
    const a = await t.llm.callJson(prompt, { name: "x.pdf" });
    assert.deepEqual(a.value, { type: "slides" });
    assert.equal(a.meta.cached, false);
    const b = await t.llm.callJson(prompt, { name: "x.pdf" });
    assert.deepEqual(b.value, { type: "slides" });
    assert.equal(b.meta.cached, true);
    assert.equal(t.calls.length, 1);
    assert.equal(t.calls[0].opts.role, "fast");
    assert.equal(t.calls[0].body.temperature, 0.1);
    assert.equal(t.calls[0].body.max_tokens, 100);
    const rows = t.rows();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.cached), [0, 1]);
    assert.equal(rows[0].feature, "classify");
    assert.equal(rows[0].prompt_tokens, 10);
    assert.equal(rows[0].key_label, "Groq key 1");
    assert.equal(rows[1].prompt_tokens, 0);
  } finally {
    t.storage.cleanup();
  }
});

test("cache: false always calls the network", async () => {
  const t = setup([{ type: "a" }, { type: "b" }]);
  try {
    await t.llm.callJson(prompt, { name: "x" }, { cache: false });
    const second = await t.llm.callJson(prompt, { name: "x" }, { cache: false });
    assert.equal(second.value.type, "b");
    assert.equal(t.calls.length, 2);
  } finally {
    t.storage.cleanup();
  }
});

test("invalid JSON first and valid second succeeds with two logged calls", async () => {
  const t = setup(["not json at all", { type: "ok" }]);
  try {
    const out = await t.llm.callJson(prompt, { name: "x" }, { courseId: "c_1" });
    assert.equal(out.value.type, "ok");
    assert.equal(out.meta.usage.promptTokens, 20, "usage of both attempts is summed");
    assert.match(t.calls[1].body.messages.at(-1).content, /Return only one JSON object/);
    const rows = t.rows();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.ok === 1 && r.course_id === "c_1"));
  } finally {
    t.storage.cleanup();
  }
});

test("invalid twice throws LlmError invalid_output and logs the calls", async () => {
  const t = setup(["nope", { wrong: true }]);
  try {
    await assert.rejects(t.llm.callJson(prompt, { name: "x" }), (err) => {
      assert.ok(err instanceof LlmError);
      assert.equal(err.code, "invalid_output");
      assert.equal(err.status, 502);
      assert.deepEqual(err.errors, ["type must be a string"]);
      return true;
    });
    assert.equal(t.rows().length, 2);
    assert.equal(t.storage.db.prepare("SELECT COUNT(*) AS c FROM llm_cache").get().c, 0, "failures are never cached");
  } finally {
    t.storage.cleanup();
  }
});

test("provider errors are logged with ok=0 and rethrown with their code", async () => {
  const err = Object.assign(new Error("All API keys are rate-limited"), { status: 503, code: "keys_unavailable" });
  const t = setup([err]);
  try {
    await assert.rejects(t.llm.callJson(prompt, { name: "x" }), (e) => e.code === "keys_unavailable" && e.status === 503);
    const [row] = t.rows();
    assert.equal(row.ok, 0);
    assert.match(row.error, /rate-limited/);
  } finally {
    t.storage.cleanup();
  }
});

test("changing prompt.version misses the cache", async () => {
  const t = setup([{ type: "v1" }, { type: "v2" }]);
  try {
    await t.llm.callJson(prompt, { name: "x" });
    const out = await t.llm.callJson({ ...prompt, version: 2 }, { name: "x" });
    assert.equal(out.value.type, "v2");
    assert.equal(t.calls.length, 2);
  } finally {
    t.storage.cleanup();
  }
});

test("images in the user content are counted for the pool", async () => {
  const t = setup([{ type: "a" }]);
  try {
    const withImages = { ...prompt, user: () => [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }, { type: "image_url", image_url: { url: "data:image/png;base64,BB" } }] };
    await t.llm.callJson(withImages, {});
    assert.equal(t.calls[0].opts.images, 2);
  } finally {
    t.storage.cleanup();
  }
});

test("usageSummary groups by feature and model", async () => {
  const t = setup([{ type: "a" }, { type: "b" }]);
  try {
    await t.llm.callJson(prompt, { name: "1" });
    await t.llm.callJson(prompt, { name: "2" });
    await t.llm.callJson(prompt, { name: "2" });
    const rows = usageSummary(t.storage, {});
    assert.deepEqual(rows, [{ feature: "classify", model: "m1", calls: 3, cachedCalls: 1, promptTokens: 20, completionTokens: 10 }]);
    assert.deepEqual(usageSummary(t.storage, { courseId: "nope" }), []);
  } finally {
    t.storage.cleanup();
  }
});
