# plan/architecture.md

Shared technical blueprint for every phase. Implementers read this file plus **one** phase file. Phase files may refer to sections here by number (e.g. "see A§6").

Status: this describes the **target** architecture. What actually exists in the code is described in `CLAUDE.md`; each phase moves the code closer to this document.

---

## 0. Answers from the user (architect session, 2026-11-24)

| Question | Answer | Consequence |
|---|---|---|
| Models / providers / budget | No commitment. Must work with free tiers **or** cheap paid models without code changes. | Every model call goes through a **role** (§5). Roles map to `{provider, model}` lists in `config.js`. Changing models = editing config. Embeddings are optional: without them search is lexical only. |
| Languages | French + English (also mixed in one course). | Prompts say: "Course material may be in French or English. Reply in the language the student uses; keep the course's notation and terminology." Lexical search folds accents and uses FR+EN stopwords. Filename auto-detection uses FR+EN keywords. |
| Phone / LAN access | Out of scope; the user already reaches the laptop over Wi-Fi with its IP when needed. | Keep current host / `ACCESS_CODE` behaviour unchanged. No phase adds network settings. Mobile layouts (Phase 6) are still responsive. |
| Test course | The user has many courses and will test with them. | Specs do not ship test data. "Done when" checks are run by the user on a real course. Automated tests use tiny synthetic fixtures (generated in the test, or a 2-page PDF committed under `test/fixtures/`). |

---

## 1. Principles

- Local single-user app. Data lives in `data/` on disk. No accounts.
- Node ≥ 20, ES modules, Express, no build step, no frontend framework. Vanilla JS + Canvas stays.
- Dependencies allowed: `express` (existing), `better-sqlite3` (Phase 1), `mupdf` (Phase 2A). **No others** without writing a justification in CLAUDE.md §2.
- Every model call: through `lib/llm.js` (§6), with a named **feature** (for token logging), a **role** (model choice), and a **prompt module** (versioned).
- Long work (> ~20 s) runs as a **job** (§7). HTTP requests never wait for a job; the client polls.
- UI strings live in `public/strings.js` (§10).
- Tests: Node test runner, mocked `fetch`, temp data dir, never the network. New test files are added to the `npm test` script.

---

## 2. Repository layout (target, after all phases)

```
server.js               createApp({config, env, ..., storage}) mounts routers; main() opens storage
config.js               providers, models (roles), dataDir, jobs, ingest, limits
keyPool.js              key pool: per-role candidates, failover, usage; chat() and embed()
tutor.js                Ask-mode tutor turn (kept at root; grows in Phase 3)
lib/
  db.js                 openDb(file), migrate(db), tx helpers
  migrations.js         ordered list of SQL migrations (append only)
  storage.js            openStorage({dataDir}) -> { db, dataDir, blobs }; openTestStorage()
  blobs.js              putBlob, getBlobPath, blobUrl
  ids.js                newId(prefix) -> "c_k3j9x2..." (time-sortable, URL safe)
  courses.js            courses / notebooks / pages repository (Phase 1)
  json.js               extractJson, replyText, balancedObjects (moved from tutor.js in 1B)
  llm.js                callJson / callText / embed + cache + call log (1B)
  jobs.js               JobRunner (1B)
  documents.js          documents / doc_pages repository (2A)
  ingest/
    detect.js           detectDocType(filename, firstPagesText)
    pdf.js              openPdf, renderPage, pageText (mupdf wrapper)
    convert.js          office -> pdf through LibreOffice (optional)
    extract.js          job handler "ingest_document"
    exercises.js        exercise segmentation + pairing (job "pair_exercises")
  knowledge/
    lectures.js         lecture notes (job "consolidate_course")
    courseMap.js        course map
    exerciseKnowledge.js
    chunks.js           build chunks, content hashes
  search/
    text.js             normalize(), tokenize(), FR/EN stopwords
    bm25.js             BM25 index build/query
    vectors.js          float32 pack/unpack, cosine
    retrieve.js         retrieve(storage, courseId, query, opts)
  turns.js              conversation turns per notebook (3)
  grounding.js          buildContext(): query step + retrieval + course map text (3; reused by 5, 7)
  exams/                profile.js, generate.js, verify.js, assemble.js, grade.js (4A/4B)
  mastery.js            topic_mastery updates (4B)
  explain.js            Explain-mode turn + summary (5)
  cards.js, fsrs.js     flashcards + scheduler (6)
  review/               strokeSteps.js, check.js, annotate.js (7)
prompts/
  README.md             table of prompt ids, versions, roles, features
  tutor.js, slide_extract.js, doc_classify.js, ... (one module per prompt)
routes/
  courses.js, pages.js, blobs.js, jobs.js, documents.js, search.js, tutor.js, exams.js, explain.js, cards.js, review.js, usage.js
public/
  index.html, styles.css, app.js (page view), canvas.js, render.js, mathexpr.js, keyPanel.js, access.js
  api.js                fetch wrapper (JSON, access header, errors)
  strings.js            all UI strings
  shell.js              hash router + course list / course / notebook views
  pageView.js           page loading/autosave glue around Board (Phase 1)
  markdown.js           tiny safe markdown renderer (2B)
  latex.js              latexToPlain() (4A)
  materials.js, courseMap.js, exams.js   course view panels (2A, 2B, 4A)
  sourceChips.js        source chips overlay (3)
  slideViewer.js        modal to view a document page image (3)
  slidePicker.js        browse course slides and insert one onto the page (3)
  review.html, review.js  flashcards / train mode (6)
  strokeLines.js        stroke line segmentation, shared with server (7)
spike/handwriting/      Phase S (throwaway, not imported by the app)
eval/                   Phase 8 evaluation scripts (network, run manually)
scripts/                ensure-deps.js, eval-explain.js (5)
test/                   *.test.js + fixtures/
data/                   (gitignored) app.db, files/
plan/                   this folder
```

Rule: `lib/` modules never import from `routes/`; routes are thin (parse, validate, call lib, respond). `public/` never imports from `lib/`, except `public/mathexpr.js` and `public/strokeLines.js` are imported by the server (they must stay free of DOM access).

---

## 3. Storage

### 3.1 Database
- `better-sqlite3`, one file `<dataDir>/app.db`. On open: `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`
- `lib/db.js` exports `openDb(file)` (use `":memory:"` in tests), `migrate(db)` and `tx(db, fn)` (= `db.transaction(fn)()`).
- `lib/migrations.js` exports `MIGRATIONS`: an array of `{ id: number, phase: string, sql: string }`, ids 1..n. `migrate` runs those with `id > PRAGMA user_version` inside one transaction each, then sets `user_version`. **Never edit a migration that has shipped; append a new one.**
- JSON columns are TEXT holding `JSON.stringify` output; repositories parse them. Booleans are INTEGER 0/1. Timestamps are INTEGER ms since epoch (`Date.now()`).
- Ids: TEXT from `newId(prefix)` in `lib/ids.js`: `prefix + "_" + Date.now().toString(36) + randomBytes(5).toString("hex")`. Prefixes: `c` course, `n` notebook, `p` page, `d` document, `j` job, `t` task, `x` exercise, `e` exam, `q` question, `a` attempt, `s` explain session, `k` card, `r` review, `u` turn.

### 3.2 Files (blobs)
- Content-addressed: `<dataDir>/files/<sha256hex>.<ext>` where ext ∈ `png jpg webp pdf pptx docx`. Table `blobs(sha, ext, mime, size, created_at)`.
- `lib/blobs.js`: `putBlob(storage, buffer, mime) -> { sha, ext, url }` (writes only if absent), `blobPath(storage, sha) -> path | null`, `blobUrl(sha) -> "/files/<sha>"`.
- `GET /files/:sha` streams the file with its mime and `Cache-Control: public, max-age=31536000, immutable`. 404 if unknown. The sha param must match `/^[a-f0-9]{64}$/`.
- Rendered document page images are blobs too.

### 3.3 Data directory
- `config.dataDir` default `"data"` (relative to the repo root). Created on start (`files/` too). `.gitignore` gets `data/`.
- `lib/storage.js`: `openStorage({ dataDir }) -> { db, dataDir }` (mkdir, open, migrate). `openTestStorage() -> { db, dataDir, cleanup() }` uses `fs.mkdtempSync(os.tmpdir()/tutor-test-)` and an on-disk DB inside it.
- `createApp({ ..., storage })`: if `storage` is omitted, `createApp` calls `openTestStorage()` so existing tests keep working; `main()` always passes `openStorage({ dataDir: config.dataDir })`.

### 3.4 Table ownership (DDL lives in each phase file; this is the map)

| Phase | Tables |
|---|---|
| 1 | `courses`, `notebooks`, `pages`, `blobs` |
| 1B | `llm_cache`, `llm_calls`, `jobs`, `tasks` |
| 2A | `documents`, `doc_pages`, `slide_notes`, `exercises` |
| 2B | `lecture_notes`, `course_maps`, `chunks` (+ columns on `exercises`) |
| 3 | `turns` |
| 4A | `exam_profiles`, `exams`, `exam_questions` |
| 4B | `exam_attempts`, `attempt_answers`, `topic_mastery` |
| 5 | `explain_sessions` |
| 6 | `cards`, `card_reviews` |
| 7 | `reviews` |
| 8 | (column `llm_cache.last_used_at`) |

Migration ids: 1 (P1), 2 (P1B), 3 (P2A), 4 (P2B), 5 (P3), 6 (P4A), 7 (P4B), 8 (P5, also adds `turns.session_id`), 9 (P6), 10 (P7), 11 (P8). Phases always use their planned id. `migrate` sorts by id and tolerates gaps (it sets `user_version` to the highest id applied), so a skipped phase (e.g. P7) leaves a harmless gap.

Job groups (one active job per course and group): `knowledge` (ingest_document, pair_exercises, consolidate_course), `exams` (exam_generate), `grading` (exam_grade), `cards` (cards_generate).

Full Phase-1 DDL (later phases append):
```sql
CREATE TABLE courses (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'auto',  -- 'auto' | 'fr' | 'en'
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE notebooks (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE pages (
  id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'free',          -- 'free' | 'exam' (4B)
  mode TEXT NOT NULL DEFAULT 'ask',           -- 'ask' | 'explain' (3/5)
  doc TEXT NOT NULL DEFAULT '{"v":1,"strokes":[],"images":[],"items":[]}',
  rev INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX pages_notebook ON pages(notebook_id, position);
CREATE INDEX notebooks_course ON notebooks(course_id, position);
CREATE TABLE blobs (sha TEXT PRIMARY KEY, ext TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL);
```
(`kind` and `mode` exist from Phase 1 so later phases need no ALTER on `pages`.)

---

## 4. Page document format (Phase 1, extended later)

Stored in `pages.doc`. Produced by `Board.serialize()`, consumed by `Board.load(doc)`.
```js
{
  v: 1,
  strokes: [ { id, tool: "pen", width, sent: bool,
               points: [ { x, y, p, t } ] } ],          // x,y rounded to 0.1, p to 0.01, t integer ms
  images:  [ { id, blob: "<sha>", x, y, w, h,
               source?: { documentId, page } } ],        // source: inserted from course slides (Phase 3)
  items:   [ { id, kind, x, y, w, h, ops: [...],
               content?: {...} } ]                        // tutor output and user notes
}
```
- `kind` values: `"reply"` (tutor), `"note"` (typed user message), later `"question"` (4B exam question), `"annotation"` (7), `"probe"` is not a kind (Explain replies are `"reply"` with `content.mode = "explain"`).
- `content` for replies: `{ mode: "ask"|"explain", reading, text, diagram, sources?: [...] }` (raw model output after sanitizing) so items can be re-laid-out or reused later. `ops` is the laid-out drawing, so saved replies redraw instantly without a write-on animation.
- Phase 1 also stores `history: [{student, tutor, had_diagram}]` (the conversation sent to the tutor) in the doc. Phase 3 moves history to the `turns` table and stops writing `doc.history` (old values are ignored).
- Lasso (`tool: "select"`) strokes, the selection, the waiting indicator, `write` playback state and the undo stack are **not** saved.
- Max page doc size accepted by the server: 8 MB (`express.json({limit:"20mb"})` stays for the tutor route; the pages route uses its own `express.json({limit:"8mb"})`).
- Concurrency: `PUT /api/pages/:id` body `{ rev, doc, title? }`; succeeds only if `rev` equals the stored rev, then stores `rev+1` and returns `{ rev }`. Otherwise 409 `{ error, rev }`. The client reloads the page on 409 (second tab case).

---

## 5. Models, providers and roles

### 5.1 Config shape (`config.js`, introduced in Phase 1B)
```js
providers: {
  openrouter: { label, endpoint, embeddingsEndpoint: "https://openrouter.ai/api/v1/embeddings",
                model /* default model */, maxImages: 8, defaultRateLimitCooldownSeconds, extraHeaders, extraBody },
  groq:       { label, endpoint, embeddingsEndpoint: null, model, maxImages: 3, ... }
},
// Ordered candidates per role. "model" omitted = the provider's default model.
models: {
  tutor:       [ { provider: "groq" }, { provider: "openrouter" } ],         // Ask/Explain replies, query step
  vision_bulk: [ { provider: "openrouter" }, { provider: "groq" } ],         // per-slide extraction
  reasoning:   [ { provider: "openrouter" }, { provider: "groq" } ],         // consolidation, exam gen, verify, grading, explain analysis
  fast:        [ { provider: "groq" }, { provider: "openrouter" } ],         // classification, judges, leak check, card grading
  embed:       []                                                            // e.g. [{ provider: "openrouter", model: "PUT_EMBEDDING_MODEL" }]
}
```
- A candidate may override `model`, `extraBody` and `maxImages`. A candidate whose model starts with `PUT_` is skipped (not configured).
- Defaults ship working with the current free models (same as today). Switching to paid = setting `model` on candidates. The README gets a short "choosing models" section listing what each role needs (vision for `tutor` and `vision_bulk`; long context for `reasoning`).
- Roles define the provider order. `PROVIDER_ORDER` in `.env` is only used to build default role lists (every role = all providers in that order, default models) when `config.models` is missing or a role is absent (backward compatibility). Within a candidate, keys are tried by key number.

### 5.2 KeyPool changes (Phase 1B)
- `pool.chat(body, { role = "tutor", images = 0 } = {})`: iterate candidates of the role in order; for each candidate, iterate that provider's keys (key number order). Skip a candidate when `images > maxImages`. All existing failover rules apply per attempt.
- Cooldown state moves from per key to per **(key, model)** slot: a 429 on Groq/qwen does not block Groq/llama. `invalid` (401/402/403) stays per key. "Other 4xx" skips the rest of that **candidate** (not the whole provider).
- `meta` gains `role` and the actual `model` used.
- `pool.embed(texts, { role = "embed" })`: POST `{ model, input: texts }` to the candidate provider's `embeddingsEndpoint`; returns `{ vectors: number[][], model: "<provider>/<model>", meta }`. Same failover. Throws `PoolError` code `no_embed_role` when the role is empty or unconfigured.
- `pool.hasRole(role)` true when at least one configured candidate with keys exists.
- `pool.nextAvailableAt(role)` earliest time a slot of the role becomes ready (used by the job runner to sleep).
- `/api/keys/status` keeps its shape and adds `roles: { tutor: ["Groq (qwen/...)", ...], ... }`.

---

## 6. LLM layer (`lib/llm.js`, Phase 1B) and prompts

### 6.1 Prompt modules
`prompts/<id>.js`:
```js
export default {
  id: "slide_extract",            // equals the file name
  version: 1,                     // bump on ANY change to system/user text or validate()
  role: "vision_bulk",            // default role
  feature: "ingest",              // default feature tag for token logging
  temperature: 0.2,
  maxTokens: 4000,
  system: `...`,                  // string, or (input) => string
  user(input) { return [ {type:"text", text}, {type:"image_url", image_url:{url}} ] },  // content parts or a string
  validate(obj, input) { return { ok: true, value } | { ok: false, errors: [..] } }
};
```
- `prompts/README.md`: table `id | version | role | feature | used by`. Updated whenever a prompt is added or bumped.
- The existing tutor system prompt moves to `prompts/tutor.js` in Phase 1B (text unchanged, version 1); `tutor.js` imports it and still exports `SYSTEM_PROMPT` for the tests.

### 6.2 `lib/llm.js` API
```js
createLlm({ pool, storage, logger }) -> llm
llm.callJson(prompt, input, { feature?, role?, temperature?, maxTokens?, cache = true, cacheKeyExtra = "" })
   -> { value, meta: { model, keyLabel, usage, cached, switches } }     // throws LlmError
llm.callText(prompt, input, opts) -> { text, meta }                      // same, no JSON validation
llm.embed(texts, { feature }) -> { vectors, model }                      // batches of 64, logs tokens
```
Algorithm of `callJson`:
1. `messages = [{role:"system", content: system}, {role:"user", content: user(input)}]`; count images in content.
2. Cache key `sha256(prompt.id + "@" + prompt.version + "|" + role + "|" + roleModelsSignature + "|" + temperature + "|" + JSON.stringify(messages) + "|" + cacheKeyExtra)` where `roleModelsSignature` is the list of configured `provider/model` of the role (so changing models invalidates). If `cache` and a row exists: return it with `cached: true` and log a `llm_calls` row with `cached=1` and zero tokens.
3. `pool.chat({messages, temperature, max_tokens}, {role, images})` → `replyText` → `extractJson` → `validate`. If invalid: one retry with the same messages + assistant reply + "That reply could not be used: <errors>. Return only one JSON object in the required format, with no other text." (same as today's tutor retry).
4. On success store in `llm_cache` (only if `cache`), log `llm_calls`. On failure log `ok=0` with the error and throw `LlmError { status, code, meta }` (`code`: `invalid_output` or the PoolError code).
- Caching is off for conversational calls (tutor, explain, grading of a specific attempt is cached because input is fixed — each phase states it).
- Images inside messages are hashed as part of `JSON.stringify(messages)`; data URLs make keys large to compute but that is fine (sha256 of a few MB).

### 6.3 Tables (Phase 1B)
```sql
CREATE TABLE llm_cache (key TEXT PRIMARY KEY, prompt_id TEXT NOT NULL, prompt_version INTEGER NOT NULL,
  value TEXT NOT NULL, model TEXT, created_at INTEGER NOT NULL);
CREATE TABLE llm_calls (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, feature TEXT NOT NULL,
  prompt_id TEXT, prompt_version INTEGER, role TEXT, model TEXT, key_label TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 1,
  error TEXT, course_id TEXT);
CREATE INDEX llm_calls_feature ON llm_calls(feature, at);
```
`callJson`/`callText`/`embed` accept `courseId` in opts and store it in `llm_calls.course_id`.

### 6.4 Features (token log tags)
`tutor`, `query`, `ingest`, `classify`, `pairing`, `consolidate`, `embed`, `exam_profile`, `exam_generate`, `exam_verify`, `exam_grade`, `explain`, `cards`, `train_grade`, `review`.

### 6.5 Shared prompt rules (every prompt includes the relevant lines)
- Language: "Course material may be in French or English, sometimes mixed. Write in the language of the course material unless told otherwise; keep the course's notation, symbols and terminology." Student-facing replies instead use: "Reply in the language the student writes in."
- Output: "Return one JSON object and nothing else."
- Math inside stored knowledge (slide notes, lecture notes, solutions) uses LaTeX between `$...$`/`$$...$$`. Math in text drawn on the page (tutor replies) uses the existing plain-text conventions of the tutor prompt. Any place where stored LaTeX is shown to the student (DOM or canvas) passes through `latexToPlain()` from `public/latex.js` (added in Phase 4A; used by `markdown.js` and, from Phase 4B, by `render.js` for exam questions).

---

## 7. Background jobs (`lib/jobs.js`, Phase 1B)

Tables:
```sql
CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, course_id TEXT, status TEXT NOT NULL,  -- queued|running|done|failed|cancelled
  payload TEXT NOT NULL DEFAULT '{}', result TEXT, error TEXT,
  done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE tasks (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  key TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,  -- pending|running|done|failed
  input TEXT NOT NULL DEFAULT '{}', result TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(job_id, key));
CREATE INDEX tasks_job ON tasks(job_id, status);
```
Runner:
```js
const runner = new JobRunner({ storage, llm, pool, logger, concurrency = config.jobs.concurrency (2), now })
runner.register(kind, handler)       // handler: { stages: ["extract", ...], plan(ctx, stage) -> [{key, input}], run(ctx, task) -> result, finish(ctx) -> result }
runner.enqueue(kind, { courseId, payload }) -> jobId    // returns existing active job if same kind+courseId+payload.dedupeKey is queued/running
runner.start()                        // on boot: running tasks -> pending, running jobs -> queued; then loop
runner.cancel(jobId)
runner.status(jobId) -> { id, kind, status, stage, done, failed, total, error, result }
```
- Stages run in order. For each stage the runner calls `plan` once (idempotent: inserts tasks with `INSERT OR IGNORE` on `(job_id, key)`), then runs pending tasks of that stage with the concurrency limit, then moves to the next stage; after the last stage it calls `finish`. `ctx = { job, storage, llm, pool, logger, setStage(name), progress(), payload }`.
- Task failure: retry up to 3 attempts with backoff 2 s, 10 s. A `PoolError` with code `keys_unavailable` does **not** count as an attempt: the runner pauses the whole job until `pool.nextAvailableAt(role)` (min 30 s, max 15 min) and logs "waiting for rate limit".
- A job is `done` even when some tasks failed (`failed` count shown in UI); it is `failed` only if `plan`/`finish` throw or every task failed.
- Only one job runs per course at a time for `kind`s that write the same tables (ingest/pair/consolidate are serialized per course via a per-course queue); exams and grading may run in parallel with them.
- HTTP: `GET /api/jobs/:id`, `GET /api/courses/:id/jobs?active=1`, `POST /api/jobs/:id/cancel`. Client polls every 2 s while a job is active (`public/api.js` `pollJob(id, onUpdate)`).
- The runner is created in `createApp` and started by `main()` only (tests call `runner.runOnce()` / `runner.drain()` to process synchronously).

---

## 8. API endpoints (complete list, by phase)

All `/api/*` except `GET/POST /api/access` require the access code when `ACCESS_CODE` is set (existing `requireCode`). JSON bodies unless noted. Errors: `{ error: "human message", code? }` with a 4xx/5xx status.

| Phase | Method & path | Purpose |
|---|---|---|
| existing | GET/POST `/api/access`, GET `/api/keys/status`, POST `/api/tutor` | unchanged contracts (tutor body grows in 3) |
| 1 | GET `/api/courses` | list courses with notebook counts |
| 1 | POST `/api/courses` `{title}` | create course (+ one notebook "Notebook 1" with one empty page) |
| 1 | PATCH/DELETE `/api/courses/:id` | rename / delete (cascade; blobs are not deleted) |
| 1 | GET `/api/courses/:id` | course + notebooks (each with pages: id, title, position, kind, updated_at) |
| 1 | POST `/api/courses/:id/notebooks` `{title}` | create notebook with one page |
| 1 | PATCH/DELETE `/api/notebooks/:id` | rename / delete |
| 1 | POST `/api/notebooks/:id/pages` `{after?}` | new page |
| 1 | GET `/api/pages/:id` | `{ page: {id, notebookId, courseId, title, kind, mode, rev, doc}, prevId, nextId }` |
| 1 | PUT `/api/pages/:id` `{rev, doc, title?}` | autosave (409 on stale rev) |
| 1 | PATCH `/api/pages/:id` `{title?, mode?}` | metadata only (mode used from 3) |
| 1 | DELETE `/api/pages/:id` | delete page (a notebook always keeps ≥1 page) |
| 1 | POST `/api/blobs` (raw body, `Content-Type` image/png|jpeg|webp) | upload pasted image → `{sha, url}` |
| 1 | GET `/files/:sha` | blob file |
| 1B | GET `/api/jobs/:id`, POST `/api/jobs/:id/cancel`, GET `/api/courses/:id/jobs` | jobs |
| 2A | POST `/api/courses/:id/documents` (raw body, headers `X-Filename` (URI-encoded), `X-Doc-Type?`) | upload → `{document, jobId}` |
| 2A | GET `/api/courses/:id/documents` | list with status, type, page count, progress |
| 2A | PATCH `/api/documents/:id` `{type?, title?}` | change type (re-runs pairing) |
| 2A | DELETE `/api/documents/:id` | delete document and its knowledge |
| 2A | POST `/api/documents/:id/retry` | re-run a failed ingestion (done tasks skipped) |
| 2A | GET `/api/documents/:id/pages/:n` | `{ imageUrl, notes }` |
| 2A | GET `/api/courses/:id/exercises` | exercises with pairing |
| 2B | POST `/api/courses/:id/consolidate` | start consolidation job |
| 2B | GET `/api/courses/:id/map` | course map |
| 2B | GET `/api/courses/:id/lectures/:docId` | lecture notes markdown |
| 2B | POST `/api/courses/:id/search` `{query, k?, levels?, topicIds?}` | retrieval results |
| 3 | POST `/api/tutor` body `{pageId, text, inkImage, regionImage, regionSources?}` | grounded turn (history from DB) |
| 3 | GET `/api/courses/:id/slides?documentId=` | slide picker listing |
| 4A | GET/POST `/api/courses/:id/exam-profile` | read / (re)build profile (job) |
| 4A | POST `/api/courses/:id/exams` `{preset, topicIds?, difficulty?, minutes?}` | generate (job) |
| 4A | GET `/api/courses/:id/exams`, GET `/api/exams/:id`, DELETE `/api/exams/:id` | exams |
| 4B | POST `/api/exams/:id/attempts` | create attempt + exam page → `{attemptId, pageId}` |
| 4B | POST `/api/attempts/:id/submit` `{answers:[{questionId, inkImages:[dataUrl]}]}` | grading job |
| 4B | POST `/api/attempts/:id/retry` | re-run failed grading |
| 4B | GET `/api/attempts/:id` | results |
| 4B | GET `/api/courses/:id/mastery` | weak topics |
| 5 | POST `/api/explain/sessions` `{pageId, topicId?, topicText}`, GET `/api/explain/sessions?pageId=` | start / get the active explain session |
| 5 | POST `/api/explain` `{pageId, text, inkImage}` | explain turn |
| 5 | POST `/api/explain/:sessionId/finish` | summary |
| 6 | GET `/api/review/summary`, GET `/api/courses/:id/cards/due`, GET `/api/courses/:id/cards`, POST `/api/courses/:id/cards/generate`, PATCH/DELETE `/api/cards/:id`, POST `/api/cards/:id/review` `{rating, mode}` (`?preview=1`), POST `/api/train/grade` | flashcards |
| 7 | POST `/api/review` `{pageId, lines:[{id, box, image}], text?}` | check my work |
| 8 | GET `/api/usage?since=&courseId=`, GET `/api/courses/:id/progress` | token/cost summary; onboarding checklist |

Route files: one router per row group, created by `xxxRouter(deps)` with `deps = { storage, llm, pool, runner, config, logger }`.

---

## 9. Frontend architecture (target)

- Single HTML page. `public/shell.js` is a hash router:
  - `#/` → course list view (DOM)
  - `#/c/<courseId>` → course view: notebooks with their pages; from 2A a "Materials" panel (documents + progress); from 2B "Course map"; from 4A "Exams"; from 6 "Review cards".
  - `#/p/<pageId>` → page view = the existing canvas UI (toolbar, composer) plus a small breadcrumb (course › notebook › page title, prev/next/new page buttons).
- Views other than the page are plain DOM sections in `index.html` (`<section id="view-courses">`, `<section id="view-course">`), shown/hidden by the router. The canvas page stays mounted (hidden) so `Board` is created once; switching pages calls `board.load(doc)`.
- `public/api.js`: `api(path, {method, body, raw, headers})` → parsed JSON or throws `ApiError {status, message, code}`; adds `accessHeaders()`; on 401 `access_code` calls `onAccessDenied()` and retries once.
- `public/strings.js`: `export const S = { appName, modes: { ask: "Ask", explain: "Explain" }, explainTagline: "Explain it to me: teach the AI what you just learned. If you can't explain it, you haven't understood it yet.", ... }`. All new UI text goes here; existing hardcoded strings in `app.js`/`index.html` are moved progressively (Phase 1 moves `app.js` toasts; Phase 8 sweeps the rest).
- Overlays on the page (source chips from 3, exam "Submit"/timer from 4B) are DOM elements inside `#sizer` absolutely positioned in document coordinates (`#overlay` div), so they scroll with the canvas.

---

## 10. Naming conventions

- Files: lowercase camelCase `.js`; tests `test/<module>.test.js`.
- DB: snake_case tables and columns; JSON keys in API responses camelCase (repositories map rows → camelCase objects).
- Prompt ids snake_case = file name. Job kinds snake_case: `ingest_document`, `pair_exercises`, `consolidate_course`, `embed_chunks`, `exam_profile`, `exam_generate`, `exam_grade`, `cards_generate`.
- Errors shown to users are full sentences that say what to do next (existing style).

---

## 11. Testing approach

- `test/helpers.js` (Phase 1): `makeStorage()` (= `openTestStorage`), `mockFetch(handlers)` returning OpenAI-style responses from a queue or a function, `startApp(opts)` → `{ base, app, close }`, `chatResponse(obj)` → `Response` with `choices[0].message.content = JSON.stringify(obj)`.
- Each phase lists its test files; all are added to `package.json` `"test"`.
- PDF fixture: `test/fixtures/two-pages.pdf` (Phase 2A creates it with mupdf in a script `test/fixtures/make-pdf.js`, committed together with the generated file).
- No test touches `data/` or the network.

---

## 12. Cross-phase data contracts (what later phases rely on)

- `pages.doc` format (§4); `items[].content` carries the raw reply.
- `doc_pages`: one row per page of a document with `image_sha`, `text_layer`, `has_images`; `slide_notes` keyed by `(document_id, page)`. Phase 3 source refs are `{documentId, page}`.
- `course_maps.map` JSON (Phase 2B):
  ```js
  { topics: [ { id: "t1", name, summary, docs: [documentId], slideRefs: [{documentId, page}], weight: 0..1, prerequisites: ["t0"] } ],
    glossary: [ { term, definition, topicId } ],
    formulas: [ { name, latex, topicId } ] }
  ```
  Topic ids are stable strings `t1..tn` per map version; `topic_mastery`, `cards`, `exam_questions` store topic ids **and** topic names (names survive a map rebuild; on rebuild topics are matched by normalized name to keep ids).
- `retrieve()` result item: `{ chunkId, level: "slide"|"lecture"|"exercise", text, score, ref: { documentId, page?, exerciseId?, title } }`.
- `topic_mastery(course_id, topic_id, topic_name, score 0..1, evidence INTEGER, updated_at)`: written by 4B (exam grading), 5 (explain summaries), 6 (card reviews); read by 3 (prompt hint), 4A (weak-topic exams), 6 (card priority).
