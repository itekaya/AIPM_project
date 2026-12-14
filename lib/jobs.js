// Background job runner: resumable jobs made of stages, each stage a set of tasks stored in SQLite.
// A handler is { group?, role?, stages: [...], plan(ctx, stage) -> [{key, input}], run(ctx, task) -> result, finish(ctx) -> result }.
// plan() must be synchronous (it runs inside a transaction) and idempotent; run() and finish() may be async.
import { newId } from "./ids.js";
import { tx } from "./db.js";

const BACKOFF_MS = [2000, 10000];
const MIN_PAUSE_MS = 30_000;
const MAX_PAUSE_MS = 15 * 60_000;
const TICK_MS = 500;
const NO_WAIT_CODES = new Set(["no_role", "no_keys", "not_configured", "daily_budget_exceeded"]);   // waiting would not help

export class JobRunner {
  constructor({ storage, llm = null, pool = null, logger = console, concurrency = 2, maxAttempts = 3, now = () => Date.now() }) {
    this.storage = storage;
    this.db = storage.db;
    this.llm = llm;
    this.pool = pool;
    this.logger = logger;
    this.concurrency = concurrency;
    this.maxAttempts = maxAttempts;
    this.now = now;
    this.handlers = new Map();
    this.pausedUntil = new Map();   // job id -> ms
    this.notBefore = new Map();     // task id -> ms (retry backoff)
    this.locked = new Set();        // job ids being planned or finished right now
    this.inFlight = 0;
    this.ignoreBackoff = false;
    this.timer = null;
    this.ticking = false;
    this.stopped = true;
  }

  register(kind, handler) {
    this.handlers.set(kind, handler);
  }

  // Queues a job. With payload.dedupeKey, returns the id of an equal job that is still queued or running.
  enqueue(kind, { courseId = null, payload = {} } = {}) {
    if (payload?.dedupeKey != null) {
      const rows = this.db.prepare("SELECT id, payload FROM jobs WHERE kind = ? AND course_id IS ? AND status IN ('queued','running')").all(kind, courseId);
      for (const r of rows) {
        try {
          if (JSON.parse(r.payload).dedupeKey === payload.dedupeKey) return r.id;
        } catch {
          // ignore unreadable payloads
        }
      }
    }
    const id = newId("j");
    const t = this.now();
    this.db.prepare("INSERT INTO jobs (id, kind, course_id, status, payload, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?)")
      .run(id, kind, courseId, JSON.stringify(payload ?? {}), t, t);
    this.logger.log?.(`[jobs] queued ${kind} (${id})`);
    return id;
  }

  // Interrupted work becomes pending again: running tasks -> pending, running jobs -> queued.
  recover() {
    tx(this.db, () => {
      this.db.prepare("UPDATE tasks SET status = 'pending' WHERE status = 'running'").run();
      this.db.prepare("UPDATE jobs SET status = 'queued' WHERE status = 'running'").run();
    });
  }

  start() {
    this.recover();
    this.stopped = false;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  schedule(ms) {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.tick(), ms);
    this.timer.unref?.();
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      while (!this.stopped && (await this.next())) {
        // keep starting work until the concurrency limit or nothing is ready
      }
    } catch (err) {
      this.logger.error?.("[jobs] runner error:", err);
    } finally {
      this.ticking = false;
      this.schedule(TICK_MS);
    }
  }

  cancel(jobId) {
    const r = this.db.prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('queued','running')").run(this.now(), jobId);
    return r.changes > 0;
  }

  status(jobId) {
    const j = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    return j ? this.present(j) : null;
  }

  listActive(courseId) {
    return this.db.prepare("SELECT * FROM jobs WHERE course_id = ? AND status IN ('queued','running') ORDER BY created_at").all(courseId).map((j) => this.present(j));
  }

  present(j) {
    let result = null;
    try {
      result = j.result ? JSON.parse(j.result) : null;
    } catch {
      // keep null
    }
    return {
      id: j.id, kind: j.kind, courseId: j.course_id, status: j.status, stage: j.stage,
      done: j.done, failed: j.failed, total: j.total, error: j.error, result
    };
  }

  // Processes one ready unit of work (a stage transition, or a task to completion). False when idle.
  async runOnce() {
    const work = await this.next();
    if (!work) return false;
    if (work.promise) await work.promise;
    return true;
  }

  // Runs until nothing is ready (for tests). Retry backoff is skipped; rate-limit pauses are honoured.
  async drain() {
    this.ignoreBackoff = true;
    try {
      while (await this.runOnce());
    } finally {
      this.ignoreBackoff = false;
    }
  }

  // Finds work. Starts at most one task or does one stage transition. Returns null when nothing is ready.
  async next() {
    const t = this.now();
    const jobs = this.db.prepare("SELECT * FROM jobs WHERE status IN ('queued','running') ORDER BY created_at, id").all();
    const seen = new Set();   // one job per (course, group) may work at a time
    for (const job of jobs) {
      const handler = this.handlers.get(job.kind);
      if (!handler) {
        this.failJob(job.id, "Unknown job kind");
        return { promise: null };
      }
      const group = `${job.course_id}|${handler.group ?? job.kind}`;
      if (seen.has(group)) continue;
      seen.add(group);
      if (this.locked.has(job.id)) continue;
      if ((this.pausedUntil.get(job.id) ?? 0) > t) continue;

      const step = await this.advance(job, handler);
      if (step) return step;
    }
    return null;
  }

  // One step for one job: enter its first stage, start a pending task, move on to the next stage, or finish.
  async advance(job, handler) {
    const stages = handler.stages || [];

    if (job.status === "queued") {
      this.db.prepare("UPDATE jobs SET status = 'running', updated_at = ? WHERE id = ?").run(this.now(), job.id);
      this.logger.log?.(`[jobs] ${job.kind} (${job.id}) started`);
    }
    if (stages.length && job.stage === "") {
      this.enterStage(job, handler, stages[0]);
      return { promise: null };
    }

    const count = (status) => this.db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE job_id = ? AND stage = ? AND status = ?").get(job.id, job.stage, status).c;

    if (stages.length && job.stage !== "") {
      const t = this.now();
      if (this.inFlight < this.concurrency) {
        const pending = this.db.prepare("SELECT * FROM tasks WHERE job_id = ? AND stage = ? AND status = 'pending' ORDER BY created_at, rowid").all(job.id, job.stage);
        const task = pending.find((p) => this.ignoreBackoff || (this.notBefore.get(p.id) ?? 0) <= t);
        if (task) return { promise: this.startTask(job, handler, task) };
      }
      if (count("pending") > 0 || count("running") > 0) return null;   // waiting for in-flight tasks or backoff
      const next = stages[stages.indexOf(job.stage) + 1];
      if (next !== undefined) {
        this.enterStage(job, handler, next);
        return { promise: null };
      }
    }

    // All stages done (or none): finish.
    this.locked.add(job.id);
    try {
      const counts = this.refreshCounts(job.id);
      if (counts.total > 0 && counts.failed === counts.total) {
        this.failJob(job.id, "Every task failed. See the task errors and retry.");
        return { promise: null };
      }
      const result = handler.finish ? await handler.finish(this.makeCtx(job)) : null;
      this.db.prepare("UPDATE jobs SET status = 'done', result = ?, updated_at = ? WHERE id = ? AND status = 'running'")
        .run(JSON.stringify(result ?? null), this.now(), job.id);
      const note = counts.failed ? ` (${counts.failed} of ${counts.total} tasks FAILED)` : "";
      this.logger.log?.(`[jobs] ${job.kind} (${job.id}) done${note}: ${JSON.stringify(result ?? null).slice(0, 200)}`);
    } catch (err) {
      this.failJob(job.id, `The job failed while finishing: ${String(err?.message || err).slice(0, 300)}`);
    } finally {
      this.locked.delete(job.id);
    }
    return { promise: null };
  }

  // Sets the stage and plans its tasks in one transaction. Returns false (and fails the job) if plan throws.
  enterStage(job, handler, stage) {
    try {
      tx(this.db, () => {
        this.db.prepare("UPDATE jobs SET stage = ?, updated_at = ? WHERE id = ?").run(stage, this.now(), job.id);
        const planned = handler.plan ? handler.plan(this.makeCtx({ ...job, stage }), stage) : [];
        this.insertTasks(job.id, stage, Array.isArray(planned) ? planned : []);
      });
      const c = this.refreshCounts(job.id);
      this.logger.log?.(`[jobs] ${job.kind} (${job.id}) stage "${stage}": ${c.total - c.done - c.failed} task(s) to do`);
      return true;
    } catch (err) {
      this.failJob(job.id, `The job could not be planned: ${String(err?.message || err).slice(0, 300)}`);
      return false;
    }
  }

  insertTasks(jobId, stage, list) {
    const t = this.now();
    const ins = this.db.prepare("INSERT OR IGNORE INTO tasks (id, job_id, key, stage, status, input, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)");
    for (const item of list) ins.run(newId("t"), jobId, String(item.key), stage, JSON.stringify(item.input ?? {}), t, t);
  }

  refreshCounts(jobId) {
    const row = this.db.prepare(`SELECT COUNT(*) AS total,
        COALESCE(SUM(status = 'done'), 0) AS done, COALESCE(SUM(status = 'failed'), 0) AS failed
      FROM tasks WHERE job_id = ?`).get(jobId);
    this.db.prepare("UPDATE jobs SET total = ?, done = ?, failed = ?, updated_at = ? WHERE id = ?").run(row.total, row.done, row.failed, this.now(), jobId);
    return row;
  }

  failJob(jobId, message) {
    this.db.prepare("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running')").run(message, this.now(), jobId);
    this.logger.log?.(`[jobs] ${jobId} failed: ${message}`);
  }

  makeCtx(job) {
    let payload = {};
    try {
      payload = JSON.parse(job.payload || "{}");
    } catch {
      // empty payload
    }
    return {
      job, payload, storage: this.storage, llm: this.llm, pool: this.pool, logger: this.logger,
      setStage: (name) => this.db.prepare("UPDATE jobs SET stage = ?, updated_at = ? WHERE id = ?").run(name, this.now(), job.id),
      progress: () => this.refreshCounts(job.id),
      addTasks: (stage, list) => {
        tx(this.db, () => this.insertTasks(job.id, stage, list || []));
        this.refreshCounts(job.id);
      }
    };
  }

  // Marks the task running and executes it in the background; the returned promise never rejects.
  startTask(job, handler, row) {
    this.db.prepare("UPDATE tasks SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ?").run(this.now(), row.id);
    this.inFlight++;
    const task = { id: row.id, key: row.key, stage: row.stage, attempts: row.attempts + 1, input: safeParse(row.input) };
    return this.execTask(job, handler, task).finally(() => {
      this.inFlight--;
    });
  }

  async execTask(job, handler, task) {
    const set = (status, fields = {}) => {
      this.db.prepare("UPDATE tasks SET status = ?, result = ?, error = ?, attempts = ?, updated_at = ? WHERE id = ?")
        .run(status, fields.result ?? null, fields.error ?? null, fields.attempts ?? task.attempts, this.now(), task.id);
      this.refreshCounts(job.id);
    };
    const label = `${job.kind} / ${task.stage} / ${String(task.key).slice(0, 40)}`;
    this.logger.log?.(`[jobs] task start: ${label} (attempt ${task.attempts})`);
    try {
      const result = await handler.run(this.makeCtx(job), task);
      set("done", { result: JSON.stringify(result ?? null) });
      this.logger.log?.(`[jobs] task done: ${label}`);
    } catch (err) {
      const message = String(err?.message || err).slice(0, 500);
      this.logger.error?.(`[jobs] task error: ${label} (attempt ${task.attempts}/${this.maxAttempts}): ${message}`);
      if (err?.code === "keys_unavailable") {
        // Waiting for a rate limit is not the task's fault: no attempt is used.
        set("pending", { attempts: task.attempts - 1 });
        const next = this.pool?.nextAvailableAt?.(handler.role || "reasoning");
        const wait = Math.min(MAX_PAUSE_MS, Math.max(MIN_PAUSE_MS, (next ?? this.now() + MAX_PAUSE_MS) - this.now()));
        this.pausedUntil.set(job.id, this.now() + wait);
        this.logger.log?.(`[jobs] ${job.id} waiting for rate limit, ${Math.round(wait / 1000)} s`);
      } else if (NO_WAIT_CODES.has(err?.code)) {
        set("pending", { attempts: task.attempts - 1 });
        this.failJob(job.id, message);
      } else if (task.attempts >= this.maxAttempts) {
        set("failed", { error: message });
      } else {
        set("pending", { error: message });
        this.notBefore.set(task.id, this.now() + (BACKOFF_MS[task.attempts - 1] ?? BACKOFF_MS.at(-1)));
      }
    }
  }
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
