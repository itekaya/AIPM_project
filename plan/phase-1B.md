# Phase 1B: LLM and jobs foundation

Read with: `plan/architecture.md` (§5 models and roles, §6 LLM layer and prompts, §7 jobs, §11 tests).

## Goal
Lay the plumbing every later phase uses, without new user-facing features:
1. **Model roles**: any role (`tutor`, `vision_bulk`, `reasoning`, `fast`, `embed`) can be served by any configured provider/model, free or paid, by editing `config.js` only.
2. **Prompt registry**: prompts are versioned modules in `prompts/`.
3. **LLM layer**: `lib/llm.js` with JSON validation + one retry, a result cache, and a per-feature token log in SQLite.
4. **Background job runner**: resumable, rate-limit-aware, with progress.

The existing tutor keeps working exactly as before but goes through the new layer.

## Prerequisites
Phase 1 done (storage, `createApp({storage})`, `test/helpers.js`).

## Files

### Create
| File | Content |
|---|---|
| `lib/json.js` | Move `replyText`, `extractJson`, `balancedObjects` out of `tutor.js` unchanged. `extractJson(text, { requireKey = "reply" })`: the preferred-key check becomes a parameter (default keeps today's behaviour; `requireKey: null` returns the first object). |
| `prompts/tutor.js` | Prompt module (A§6.1) with today's `SYSTEM_PROMPT` text **unchanged**, `id: "tutor"`, `version: 1`, `role: "tutor"`, `feature: "tutor"`, `temperature: 0.4`, `maxTokens: 3000`, `user(input)` = today's `buildMessages` user content, `validate` = today's `validateTutorReply`. |
| `prompts/README.md` | Table (A§6.1) with one row: `tutor | 1 | tutor | tutor | tutor.js runTurn`. Plus the rule: "Bump `version` whenever you change a prompt's text or validate(); add a row for every new prompt." |
| `lib/llm.js` | `createLlm`, `callJson`, `callText`, `embed`, `LlmError` (A§6.2). `usageSummary(storage, { since, courseId })` → rows grouped by feature and model `{feature, model, calls, cachedCalls, promptTokens, completionTokens}` (used in Phase 8). |
| `lib/jobs.js` | `JobRunner` (A§7) plus `runner.runOnce()` (process one ready task or stage transition; returns false when idle) and `runner.drain()` (loop `runOnce` until idle; for tests). |
| `routes/jobs.js` | `GET /api/jobs/:id`, `POST /api/jobs/:id/cancel`, `GET /api/courses/:id/jobs?active=1`. |
| `test/llm.test.js`, `test/jobs.test.js`, `test/roles.test.js` | See Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Append migration 2 (phase "1B"): `llm_cache`, `llm_calls`, `jobs`, `tasks` DDL from A§6.3 and A§7. |
| `config.js` | Add `providers.*.maxImages` (openrouter 8, groq 3), `providers.openrouter.embeddingsEndpoint = "https://openrouter.ai/api/v1/embeddings"`, `providers.groq.embeddingsEndpoint = null`; add `models` (A§5.1, defaults: every role uses the providers' default models; `embed: []`); add `jobs: { concurrency: 2, maxAttempts: 3 }`. Each line commented (what the role is for, what capability it needs). |
| `keyPool.js` | Roles and slots (below). |
| `tutor.js` | `runTurn(llm, input, opts)` uses `llm.callJson(tutorPrompt, input, { cache: false, feature: "tutor" })`. Keep exporting `SYSTEM_PROMPT`, `buildMessages`, `validateTutorReply`, `sanitizeDiagram`, `extractJson`, `replyText` (re-export from `lib/json.js`), `checkTurnInput`, `TutorError`, `DIAGRAM_TYPES` so existing tests stay valid. The retry-on-invalid-JSON logic moves into `llm.callJson`; `TutorError` messages to the user stay the same ("The tutor reply was not in the expected format after one retry (...). Send again to retry."): map `LlmError` code `invalid_output` to that message, other codes pass the PoolError message through. |
| `server.js` | `createApp` creates `llm = createLlm({ pool, storage, logger })` and `runner = new JobRunner({...})`; mounts `jobsRouter`; returns `{ app, pool, llm, runner, storage }`. `main()` calls `runner.start()`. `/api/tutor` calls `runTurn(llm, ...)`. Logging line unchanged. |
| `public/keyPanel.js` | Show per-key rate-limited models (`limited` list, below) and a small "Roles" section listing `status.roles`. |
| `test/keyPool.test.js`, `test/tutor.test.js`, `test/server.test.js` | Adapt only where signatures changed (e.g. `runTurn(llm, ...)`); behaviour assertions stay. |
| `package.json` | Add the new test files. |

## KeyPool: roles and slots (`keyPool.js`)
Data:
- `this.roles = resolveRoles(config, keys)`: `{ [role]: [ { provider, model, extraBody, maxImages, label: "Groq (qwen/qwen3.8-27b)" } ] }`. Build: for each role in `config.models` (or default lists from A§5.1 when `config.models` is missing / a role is missing: all providers ordered by `PROVIDER_ORDER` then config order, each with its default model; `embed` default is `[]`). `model = candidate.model ?? provider.model`; `extraBody = { ...provider.extraBody, ...candidate.extraBody }`; `maxImages = candidate.maxImages ?? provider.maxImages ?? 8`. Drop candidates whose provider is unknown or not configured, or whose model is a placeholder.
- Per key: `state` ∈ `ready | invalid` (auth failures) and `slots: Map<model, { availableAt, reason, detail }>` for rate limits.
- `isUsable(key, model)`: provider configured, `state !== "invalid"`, and no slot for `model` with `availableAt > now` (expired slots are deleted on read).

`chat(body, { role = "tutor", images = 0 } = {})`:
```
candidates = this.roles[role] filtered by images <= maxImages
if none: throw PoolError(no_role / not_configured / no_keys with clear message:
   "No model is configured for <role>. Set config.models.<role> in config.js.")
for each candidate c (in order):
  for each key k of c.provider (key number order), if isUsable(k, c.model) and not skipped:
     attempt(k, c, body)  -> same classification as today
     ok        -> record usage, return { data, meta: { ...meta(k, c), role } }
     transient -> retry once same key; then skip key (not marked)
     rate      -> set slot k/c.model cooldown; switches.push(...); continue next key
     auth      -> k.state = "invalid"; continue next key
     request   -> remember rejection; break to the next candidate (not just next provider)
if any rejection and nothing else possible -> PoolError request_rejected (as today)
else -> unavailableError (message lists the earliest slot: "<key label> for <model> becomes available at HH:MM UTC")
```
- `attempt` sends `{ ...body, ...c.extraBody, model: c.model }` to `provider.endpoint`.
- Switch messages keep today's wording but use `named(key, model)` → `"Groq key 1 (qwen/qwen3.8-27b)"`.
- `embed(texts, { role = "embed" })`: candidates of the role whose provider has `embeddingsEndpoint`; POST `{ model, input: texts }`; response `data[i].embedding` ordered by `data[i].index`; usage from `usage.prompt_tokens`. Same failover/slots. Returns `{ vectors, model: "<provider>/<model>", meta }`. Throw `PoolError` code `no_embed_role`, status 503, when none.
- `hasRole(role)`, `nextAvailableAt(role)` (min over candidate slots of all keys; `now` if any usable).
- `status()` keeps all existing fields. Per key: `state` is `"active"` (first usable key of the `tutor` role's first candidate), `"ready"`, `"invalid"`, `"exhausted"` (its provider's **default model** slot is cooling down, so the existing panel and tests keep their meaning), or `"not configured"`; `availableAt` / `remainingSeconds` refer to that default-model slot; new `limited: [{ model, remainingSeconds, reason }]` lists all cooling slots. New top-level `roles: { [role]: [label, ...] }`.

## `lib/llm.js` details
Implements A§6.2 exactly. Extra rules:
- `images` count passed to `pool.chat` = number of `image_url` parts in the user content.
- `temperature`/`maxTokens`: opts → prompt module → 0.3 / 2000.
- `feature`: opts → prompt module.
- Cache rows are written only for `ok` results. Cache read happens before any network call. `cache` default `true`; callers pass `cache: false` for conversational prompts.
- `llm_calls`: one row per network attempt group (i.e. per `pool.chat` call, so a JSON retry produces 2 rows), `ms` measured around `pool.chat`, `key_label` and `model` from meta, `ok=0` rows record `error` (first 300 chars, never keys: use the PoolError message).
- `LlmError extends Error { status, code, meta }`; `status` from PoolError or 502 for invalid output.

## `lib/jobs.js` details
Implements A§7 exactly. Additional rules:
- Loop: `start()` runs `tick()` every 500 ms (setTimeout chain, unref'ed timer). `tick` picks queued/running jobs in `created_at` order, respecting: at most one job per `(course_id, group)` where `group = handler.group ?? kind` (2A/2B handlers share group `"knowledge"`), and at most `concurrency` tasks in flight overall.
- Stage machine per job: `job.stage = ""` → first stage; when entering a stage, call `plan(ctx, stage)` inside a transaction that inserts tasks (`INSERT OR IGNORE`), recompute `total = count(tasks)`; when no pending/running tasks remain in the stage → next stage; after the last: `finish(ctx)` → `status = "done"`, `result = JSON`.
- A plan may return `[]` (stage skipped). A handler can add tasks for a *later* stage during `run` via `ctx.addTasks(stage, [{key, input}])`.
- `pausedUntil` (in memory, per job): set on `keys_unavailable`/`no_role` PoolErrors (`no_role` → mark the job `failed` with the message instead, since waiting won't help).
- `cancel`: status `cancelled`, pending tasks stay pending (not run). Cancelled jobs are not resumed.
- `runner.register(kind, handler)` must be called before `start()`. Unknown kinds in the DB → job marked `failed` "Unknown job kind".
- Errors in `run` are stored on the task (`error`, first 500 chars); after `maxAttempts` → `failed`, job `failed` count +1.

## Tests
- `test/roles.test.js` (KeyPool with mocked fetch, no DB):
  - Default roles are built from providers when `config.models` is missing (backward compatibility); `PROVIDER_ORDER` respected.
  - A role candidate overriding `model` sends that model in the request body; `extraBody` merged.
  - A 429 on (groq key 1, model A) does not block (groq key 1, model B) used by another role.
  - `images: 4` skips a candidate with `maxImages: 3`.
  - A 400 on candidate 1 moves to candidate 2 even if both use the same provider with different models.
  - `embed()` posts to `embeddingsEndpoint`, returns vectors in index order; empty `embed` role throws `no_embed_role`.
  - `status()` contains `roles` and never contains a secret.
- `test/llm.test.js` (temp storage + mocked pool fetch):
  - `callJson` returns validated value; a second identical call is served from cache (fetch called once) and logs a `cached=1` row.
  - `cache: false` always calls the network.
  - Invalid JSON first, valid second → success, 2 `llm_calls` rows.
  - Invalid twice → `LlmError` code `invalid_output`, rows with `ok=0`.
  - Changing `prompt.version` misses the cache.
  - `usageSummary` groups by feature/model.
- `test/jobs.test.js` (temp storage, fake handler, `drain()`):
  - Two stages run in order; `finish` result stored; progress counts correct.
  - A task failing twice then succeeding ends `done`; a task failing 3× is `failed` and the job is still `done` with `failed=1`.
  - Restart: create runner A, run part of the tasks, "crash" (drop runner, mark one task running), new runner B `start()`-equivalent resumes (running → pending) and finishes; already-done tasks are not re-run.
  - `keys_unavailable` error pauses without consuming an attempt (fake `now`).
  - `enqueue` with the same `dedupeKey` returns the existing job id.
  - Two jobs of the same group and course never run tasks concurrently.
- `test/tutor.test.js` / `test/server.test.js`: still pass; add one server test asserting a tutor call writes an `llm_calls` row with feature `tutor`.

## CLAUDE.md updates
- §3: `lib/json.js`, `lib/llm.js`, `lib/jobs.js`, `routes/jobs.js`, `prompts/`.
- §4.1 step 5–6: tutor goes through `llm.callJson` → `pool.chat(…, {role: "tutor"})`.
- §4.3: rewrite for roles and (key, model) slots; embeddings.
- New §4.7 "LLM layer, prompts, cache, token log" and §4.8 "Background jobs".
- §5: `models`, `maxImages`, `embeddingsEndpoint`, `jobs`.
- §6: new tests.
- §9: "Every model call goes through `lib/llm.js` with a prompt module; bump prompt versions on change."

## Done when
- `npm test` passes.
- The app behaves exactly as before for the user (tutor works, key panel works and shows roles).
- After one tutor message, `llm_calls` has a row (check with any SQLite viewer or a one-off `node -e`).

## Session policy
**CLEAR** after this phase. Phase S is a standalone spike script; Phase 2A starts the ingestion code in new files.

## Deviations
- `prompts/tutor.js` exports only the text and metadata (plus `MAX_DIAGRAM_ELEMENTS`); `user` and `validate` are attached in `tutor.js` (`tutorPrompt`) because they live next to the sanitizing code and importing back would be a circular import.
- `unavailableError` message now names the model: "The earliest one, Groq key 1 for <model>, becomes available at ..." (one test regex updated).
- `JobRunner` also has `recover()` and `stop()`; `no_keys` and `not_configured` PoolErrors fail a job like `no_role`; an all-tasks-failed job is `failed` without calling `finish`.
- `LlmError` carries `errors` (the validation messages), used by `tutor.js` for its user-facing message.
