// Shared test helpers: temp storage, mocked provider fetch, and an app on a random local port.
import { createApp } from "../server.js";
import { openTestStorage } from "../lib/storage.js";

export const quietLogger = { log() {}, error() {} };

export function makeStorage() {
  return openTestStorage();
}

// OpenAI-style chat response whose message content is the JSON of `obj`.
export function chatResponse(obj, status = 200) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(obj) } }] }), { status });
}

// fetch replacement: `handlers` is a function (url, init) -> Response, or an array used as a queue.
export function mockFetch(handlers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return typeof handlers === "function" ? handlers(url, init) : handlers.shift();
  };
  fn.calls = calls;
  return fn;
}

const defaultConfig = {
  providers: {
    groq: { label: "Groq", endpoint: "https://example.invalid/groq", model: "test-groq-model", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} }
  },
  rateLimitErrorPatterns: []
};

export async function startApp({ config = defaultConfig, env = { GROQ_API_KEY_1: "dummy" }, fetchImpl, storage = makeStorage(), ...rest } = {}) {
  const { app, pool, llm, runner } = createApp({ config, env, fetchImpl, storage, logger: quietLogger, ...rest });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    app,
    pool,
    llm,
    runner,
    storage,
    close() {
      server.close();
      storage.cleanup?.();
    }
  };
}

// Minimal valid 1x1 PNG.
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
