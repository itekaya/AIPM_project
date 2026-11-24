// Job runner: stages, retries, resume after a crash, rate-limit pauses, dedupe, group serialization.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JobRunner } from "../lib/jobs.js";
import { makeStorage } from "./helpers.js";

const silent = { log() {}, error() {} };

function setup(opts = {}) {
  const storage = makeStorage();
  const clock = { t: 1_000_000 };
  const make = (extra = {}) => new JobRunner({ storage, logger: silent, now: () => clock.t, ...opts, ...extra });
  return { storage, clock, make, runner: make() };
}

test("two stages run in order, finish stores the result, progress is counted", async () => {
  const s = setup();
  try {
    const order = [];
    s.runner.register("demo", {
      stages: ["one", "two"],
      plan: (ctx, stage) => (stage === "one" ? [{ key: "a", input: { n: 1 } }, { key: "b", input: { n: 2 } }] : [{ key: "c", input: { n: 3 } }]),
      run: async (ctx, task) => {
        order.push(`${task.stage}:${task.key}`);
        return { n: task.input.n * 10 };
      },
      finish: async (ctx) => ({ progress: ctx.progress() })
    });
    const id = s.runner.enqueue("demo", { courseId: "c_1", payload: { x: 1 } });
    assert.equal(s.runner.status(id).status, "queued");
    await s.runner.drain();
    assert.deepEqual(order, ["one:a", "one:b", "two:c"]);
    const st = s.runner.status(id);
    assert.equal(st.status, "done");
    assert.deepEqual([st.done, st.failed, st.total], [3, 0, 3]);
    assert.equal(st.stage, "two");
    assert.deepEqual(st.result.progress, { total: 3, done: 3, failed: 0 });
    assert.equal(await s.runner.runOnce(), false, "idle afterwards");
  } finally {
    s.storage.cleanup();
  }
});

test("a task failing twice then succeeding is done; failing three times is failed but the job is done", async () => {
  const s = setup();
  try {
    const tries = {};
    s.runner.register("flaky", {
      stages: ["s"],
      plan: () => [{ key: "flaky" }, { key: "bad" }, { key: "good" }],
      run: async (ctx, task) => {
        tries[task.key] = (tries[task.key] || 0) + 1;
        if (task.key === "flaky" && tries.flaky < 3) throw new Error("boom");
        if (task.key === "bad") throw new Error("always");
        return "ok";
      }
    });
    const id = s.runner.enqueue("flaky", { courseId: "c_1" });
    await s.runner.drain();
    const st = s.runner.status(id);
    assert.equal(st.status, "done");
    assert.deepEqual([st.done, st.failed, st.total], [2, 1, 3]);
    assert.equal(tries.flaky, 3);
    assert.equal(tries.bad, 3);
    const bad = s.storage.db.prepare("SELECT * FROM tasks WHERE key = 'bad'").get();
    assert.equal(bad.status, "failed");
    assert.equal(bad.error, "always");
  } finally {
    s.storage.cleanup();
  }
});

test("a job whose tasks all fail is failed", async () => {
  const s = setup({ maxAttempts: 1 });
  try {
    s.runner.register("allbad", { stages: ["s"], plan: () => [{ key: "a" }], run: async () => { throw new Error("x"); } });
    const id = s.runner.enqueue("allbad", { courseId: "c_1" });
    await s.runner.drain();
    assert.equal(s.runner.status(id).status, "failed");
  } finally {
    s.storage.cleanup();
  }
});

test("after a crash a new runner resumes; finished tasks are not run again", async () => {
  const s = setup();
  try {
    const ran = [];
    const handler = {
      stages: ["s"],
      plan: () => [{ key: "a" }, { key: "b" }, { key: "c" }],
      run: async (ctx, task) => {
        ran.push(task.key);
        return null;
      }
    };
    s.runner.register("resume", handler);
    const id = s.runner.enqueue("resume", { courseId: "c_1" });
    await s.runner.runOnce();   // enters the stage and plans
    await s.runner.runOnce();   // runs a
    assert.deepEqual(ran, ["a"]);

    // Crash while b was running.
    s.storage.db.prepare("UPDATE tasks SET status = 'running' WHERE key = 'b'").run();
    s.storage.db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(id);

    const b = s.make();
    b.register("resume", handler);
    b.start();   // recover(); the timer is stopped right away and the test drives the runner
    b.stop();
    await b.drain();
    assert.deepEqual(ran, ["a", "b", "c"]);
    assert.equal(b.status(id).status, "done");
  } finally {
    s.storage.cleanup();
  }
});

test("keys_unavailable pauses the job without using an attempt", async () => {
  const s = setup({ pool: { nextAvailableAt: () => 0 } });
  try {
    let limited = true;
    let calls = 0;
    s.runner.register("limited", {
      stages: ["s"],
      plan: () => [{ key: "a" }],
      run: async () => {
        calls++;
        if (limited) throw Object.assign(new Error("rate limited"), { code: "keys_unavailable" });
        return "ok";
      }
    });
    const id = s.runner.enqueue("limited", { courseId: "c_1" });
    await s.runner.drain();
    assert.equal(calls, 1);
    assert.equal(s.runner.status(id).status, "running");
    assert.equal(s.storage.db.prepare("SELECT attempts FROM tasks").get().attempts, 0);

    await s.runner.drain();
    assert.equal(calls, 1, "still paused");

    limited = false;
    s.clock.t += 31_000;   // the minimum pause is 30 s
    await s.runner.drain();
    assert.equal(s.runner.status(id).status, "done");
    assert.equal(calls, 2);
  } finally {
    s.storage.cleanup();
  }
});

test("no_role fails the job with the message instead of waiting", async () => {
  const s = setup();
  try {
    s.runner.register("norole", {
      stages: ["s"],
      plan: () => [{ key: "a" }],
      run: async () => { throw Object.assign(new Error("No model is configured for reasoning."), { code: "no_role" }); }
    });
    const id = s.runner.enqueue("norole", { courseId: "c_1" });
    await s.runner.drain();
    const st = s.runner.status(id);
    assert.equal(st.status, "failed");
    assert.match(st.error, /No model is configured for reasoning/);
  } finally {
    s.storage.cleanup();
  }
});

test("enqueue with the same dedupeKey returns the existing active job", () => {
  const s = setup();
  try {
    const a = s.runner.enqueue("k", { courseId: "c_1", payload: { dedupeKey: "same" } });
    const b = s.runner.enqueue("k", { courseId: "c_1", payload: { dedupeKey: "same" } });
    const c = s.runner.enqueue("k", { courseId: "c_1", payload: { dedupeKey: "other" } });
    const d = s.runner.enqueue("k", { courseId: "c_2", payload: { dedupeKey: "same" } });
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.notEqual(a, d);
    s.runner.cancel(a);
    assert.notEqual(s.runner.enqueue("k", { courseId: "c_1", payload: { dedupeKey: "same" } }), a, "cancelled jobs are not reused");
  } finally {
    s.storage.cleanup();
  }
});

test("jobs of the same group and course run one after the other; other groups run in parallel", async () => {
  const s = setup({ concurrency: 4 });
  try {
    const active = new Map();   // job kind -> running task count
    const log = [];
    const handler = (group) => ({
      group,
      stages: ["s"],
      plan: () => [{ key: "1" }, { key: "2" }],
      run: async (ctx) => {
        active.set(ctx.job.kind, (active.get(ctx.job.kind) || 0) + 1);
        log.push([...active.entries()].filter(([, n]) => n > 0).map(([kind]) => kind));
        await new Promise((r) => setTimeout(r, 10));
        active.set(ctx.job.kind, active.get(ctx.job.kind) - 1);
      }
    });
    s.runner.register("ingest", handler("knowledge"));
    s.runner.register("pair", handler("knowledge"));
    s.runner.register("exam", handler("exams"));
    const ids = [s.runner.enqueue("ingest", { courseId: "c_1" }), s.runner.enqueue("pair", { courseId: "c_1" }), s.runner.enqueue("exam", { courseId: "c_1" })];

    // Drive it like the production loop does.
    for (let i = 0; i < 300 && ids.some((id) => ["queued", "running"].includes(s.runner.status(id).status)); i++) {
      while (await s.runner.next());
      await new Promise((r) => setTimeout(r, 5));
    }
    for (const id of ids) assert.equal(s.runner.status(id).status, "done");
    for (const kinds of log) {
      assert.ok(!(kinds.includes("ingest") && kinds.includes("pair")), "ingest and pair never overlap");
    }
    assert.ok(log.some((kinds) => kinds.includes("exam") && (kinds.includes("ingest") || kinds.includes("pair"))), "exams overlaps with the knowledge group");
  } finally {
    s.storage.cleanup();
  }
});

test("cancelled jobs do not run and are not resumed", async () => {
  const s = setup();
  try {
    let ran = 0;
    s.runner.register("c", { stages: ["s"], plan: () => [{ key: "a" }], run: async () => { ran++; } });
    const id = s.runner.enqueue("c", { courseId: "c_1" });
    s.runner.cancel(id);
    s.runner.recover();
    await s.runner.drain();
    assert.equal(ran, 0);
    assert.equal(s.runner.status(id).status, "cancelled");
  } finally {
    s.storage.cleanup();
  }
});

test("a handler can add tasks for a later stage while running", async () => {
  const s = setup();
  try {
    const ran = [];
    s.runner.register("grow", {
      stages: ["a", "b"],
      plan: (ctx, stage) => (stage === "a" ? [{ key: "x" }] : []),
      run: async (ctx, task) => {
        ran.push(task.key);
        if (task.key === "x") ctx.addTasks("b", [{ key: "y" }, { key: "z" }]);
      }
    });
    const id = s.runner.enqueue("grow", { courseId: "c_1" });
    await s.runner.drain();
    assert.deepEqual(ran, ["x", "y", "z"]);
    assert.equal(s.runner.status(id).total, 3);
  } finally {
    s.storage.cleanup();
  }
});

test("unknown job kinds fail with a clear error", async () => {
  const s = setup();
  try {
    const id = s.runner.enqueue("mystery", { courseId: "c_1" });
    await s.runner.drain();
    assert.equal(s.runner.status(id).status, "failed");
    assert.match(s.runner.status(id).error, /Unknown job kind/);
  } finally {
    s.storage.cleanup();
  }
});
