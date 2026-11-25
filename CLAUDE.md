# CLAUDE.md

> **RULE FOR CLAUDE CODE (and any contributor): whenever you change the codebase, you MUST update this CLAUDE.md in the same change.**
> This includes new/removed/renamed files, changed architecture or data flow, new API endpoints or env vars, new tools or diagram element types, changed prompt behaviour, new tests, and changed product decisions. If nothing in this document is affected, say so explicitly in your summary. An outdated CLAUDE.md is a bug.

This document is also meant to be handed to another LLM for brainstorming about the project. It describes the product, the design decisions, and the code architecture. For setup and usage steps, see `README.md`.

---

## 1. What the project is

**Tutor canvas** (`package.json` name: `tutor-canvas`, repo folder `AIPM_project`) is a web app that works like a **handwriting notebook page with an AI tutor on it**. The student:

- types a message, writes by hand (mouse, finger or iPad Apple Pencil), pastes images, and/or circles ("lasso") a region of the page;
- presses send;
- the tutor answers **on the page itself**, in a handwriting-style font, written letter by letter, sometimes with a **colored diagram drawn stroke by stroke** (like a teacher at a whiteboard), placed near the student's question in free space.

Work is saved locally: **courses -> notebooks -> pages**, autosaved to a SQLite database in `data/` (pasted images are files there). No accounts. The page and its tutor conversation survive refresh and restart; undo history and the lasso do not.

Current state (all roadmap phases built): a local single-user app (runs on the developer's computer; the access code still works when reached over Wi-Fi). The tutor is a general helpful tutor (any subject), with a strong emphasis on math/science explanations with diagrams and function graphs.

### Key product ideas
- Spatial, pen-first interaction instead of a chat transcript: the page *is* the conversation.
- **Explain mode:** the student explains a topic (typed or handwritten) and an AI "classmate" who does not know it asks naive but pointed questions about what was left out or wrong, sometimes drawing its own wrong picture; it never gives the answer. **Finish** writes a teacher-voice summary and updates mastery. Tagline: "Explain it to me: teach the AI what you just learned. If you can't explain it, you haven't understood it yet." The word "classmate" never appears in the UI.
- **Mock exams:** generated from the course knowledge in the style of the course's past exams; every question is solved independently three times and checked, and unverifiable questions are dropped. The student takes an exam on a canvas page (printed questions, handwriting zones, optional timer), the answers are read and graded with partial credit, and per-topic results feed **weak topics** that the tutor and the course map use.
- **Course-grounded Ask mode:** each message retrieves the course's own slides/lecture notes/exercises, the tutor uses the course's notation and cites where things were covered; tappable **source chips** under a reply open the original slide, and slides can be inserted onto the page (circling an inserted slide gives the tutor exact context).
- Multimodal input: typed text + handwriting (sent as an image crop) + circled region (sent as an image crop, including images and strokes under it) + pasted images.
- The tutor "writes" its answer with playback animation and draws diagrams from a small JSON diagram language, so output feels like a human tutor at a whiteboard.
- Transparency about misreading: each reply to handwriting shows a small "Read as ..." line.
- **Flashcards and train mode:** cards are generated per course topic and from the student's mistakes (graded exams, Explain summaries), scheduled with FSRS-5; a phone-friendly review page and an audio train mode (the question is spoken, the answer is spoken and graded by a model) use only browser speech APIs.
- **Check my work:** the student circles (or just writes) a worked solution and presses the check button; the page is annotated in place: a green tick on steps verified numerically, a red underline plus a margin note on a wrong step, an orange question mark where it is unsure. Wrongness is decided by numeric checks in code wherever possible; the model only explains and judges what code cannot check, and never gives the corrected result.
- Free-tier friendly: a **pool of API keys** across providers (OpenRouter, Groq) with automatic failover on rate limits.

---

## 2. Tech stack

- **Backend:** Node.js >= 20, ES modules (`"type": "module"`), Express 4 (the only dependency). No build step.
- **Frontend:** vanilla JavaScript ES modules + HTML5 Canvas 2D, no framework, no bundler. Served statically from `public/`. Fonts (Caveat, Inter) from Google Fonts with local fallback.
- **LLM access:** OpenAI-compatible `chat/completions` HTTP APIs (OpenRouter, Groq), called with `fetch` from the server. Models must accept images. Models/endpoints are set in `config.js`, per **role** (see 4.3).
- **Tests:** Node's built-in test runner (`npm test`), no network or real keys needed.
- **Storage:** `better-sqlite3` (synchronous embedded SQL, prebuilt binaries for Node 20; `node:sqlite` needs Node 22). Uploaded files in `data/files` are content-addressed.
- **PDF reading:** `mupdf` (official MuPDF WASM build): renders PDF/image pages to JPEG and extracts the text layer, image blocks and vector-drawing counts. Pure WASM (no native build). Licence AGPL-3.0: fine for this local, non-distributed app; revisit before any distribution. It runs in a worker thread so it never blocks HTTP.

---

## 3. Repository layout

```
server.js            Express server, .env/env loading, access code, per-IP rate limits, API routes
keyPool.js           Key pool: ordered keys across providers, model roles, failover, per-(key, model) cooldowns, token usage, chat() and embed()
tutor.js             Tutor user message, reply/diagram/sources validation + sanitizing, runTurn(deps, ...) which grounds the turn in the course and stores it (the system prompt text is prompts/tutor.js)
config.js            Providers (endpoint, model, extraBody, maxImages), model roles (`models`), jobs, port/host, rate limits, temperature, maxTokens, timeouts
lib/                 review/ (steps.js, check.js, review.js: Check my work), fsrs.js (FSRS-5 scheduler), cards.js (cards repository, due queue, review, preview), cardsJob.js (job `cards_generate`), explain.js (Explain-mode sessions and turns), turns.js (conversation turns per notebook), grounding.js (buildContext for the tutor), ids.js, db.js (openDb/migrate/tx), migrations.js (append-only), storage.js, blobs.js, courses.js (repository + validatePageDoc),
                     documents.js (documents / doc_pages / slide_notes / exercises repository),
                     mastery.js (topic_mastery: EWMA scores, weak topics),
                     exams/ (attempts.js, grade.js job `exam_grade`, repo.js, profile.js, slots.js, generate.js, verify.js, similarity.js, job.js `exam_generate`),
                     knowledge/ (lectures.js, exerciseKnowledge.js, courseMap.js, chunks.js, consolidate.js job `consolidate_course`), search/ (text.js, bm25.js, vectors.js, retrieve.js),
                     ingest/ (detect.js filename types, labels.js exercise labels, pdf.js + pdfWorker.js mupdf in a worker, convert.js LibreOffice, extract.js job `ingest_document`, exercises.js job `pair_exercises`),
                     debugLog.js (ring buffer of backend log events for the Debug tab), pretty.js (formatted terminal logger + startup banner), json.js (replyText/extractJson), llm.js (callJson/callText/embed, cache, call log, usageSummary), jobs.js (JobRunner)
prompts/             One versioned prompt module per prompt (review_read, review_check, cards_generate, cards_from_mistakes, train_grade, explain_analyze, explain_classmate, explain_leak_check, explain_summary, shared.js = diagram and math rules shared with the tutor, exam_read, exam_grade, exam_profile, exam_generate, exam_solve, exam_judge, exam_repair, tutor, doc_classify, slide_extract, slide_extract_text, doc_pairing, lecture_notes_map, lecture_notes_reduce, exercise_knowledge, course_map; slideExtractShared.js holds the shared slide output spec and validation) + README.md table (id, version, role, feature)
routes/              usage.js (GET /api/usage), debug.js (GET /api/debug, POST /api/debug/clear), problems.js (GET /api/courses/:id/problems), activity.js (GET /api/activity), review.js (POST /api/review), cards.js (review summary, due queue, card CRUD, generate, review, train grade), explain.js (Explain sessions, turns, finish), exams.js (profile, generate, list, preview, delete), slides.js (course documents and page images for the slide picker/viewer), courses.js (courses/notebooks/pages API), blobs.js (POST /api/blobs, public GET /files/:sha), jobs.js (job status/cancel/list), documents.js (course files: upload, list, type, delete, retry, page notes, exercises), knowledge.js (consolidate, course map, lecture notes, search)
scripts/ensure-deps.js   `prestart` hook: runs npm install if node_modules is missing
.env.example         Template for API keys (GROQ_API_KEY_n, OPENROUTER_API_KEY_n, PROVIDER_ORDER, ACCESS_CODE)
public/
  index.html         Page shell: toolbar, canvas, composer (message box), key panel
  app.js             App wiring: toolbar, paste, composer, mode switch, slide picker/viewer/chips, send flow, applying results
  sourceChips.js     Chips under replies that cite course material (DOM in #overlay)
  slideViewer.js     Modal showing one course page (prev/next, Insert on page)
  slidePicker.js     Side panel with page thumbnails of the course documents
  canvas.js          `Board` class: document model, input handling, tools, undo, placement of tutor output
  render.js          All drawing: ink strokes, paper, text/handwriting layout, diagrams, graphs, playback animation, image crops
  mathexpr.js        Safe formula parser/compiler (no eval); `compileFormula` for function graphs, `compileExpression`/`parseRelation` (several variables) for Check my work; shared by browser AND server
  strokeLines.js     segmentLines(): groups pen strokes into lines of writing; pure, shared with server tests and eval
  reviewMode.js      Check my work button flow: segments strokes, calls /api/review, draws the annotations
  materials.js       "Materials" panel of the course view (drop zone, document list with type select and reading progress, polls while jobs run)
  markdown.js        Tiny safe Markdown -> HTML (escapes first; LaTeX goes through latex.js into span.tex)
  latex.js           latexToPlain(): readable plain text from LaTeX (used by markdown.js now, by render.js for exam questions in 4B)
  onboarding.js      Welcome card and the per-course "Set up your course" guide (3 steps: material, course map, whiteboard)
  usage.js           Usage tab of the key panel
  logFormat.js       classify(event): icon, tone, colored segments and block gap of one backend log event; shared by the terminal (lib/pretty.js) and the Debug panel
  activity.js        Global activity tray (bottom left) + live badge on the Debug button: colored cards for every background job
  mindmap.js         Interactive mind map of the course map (SVG: force layout, zoom/pan/drag, click for details)
  errors.js          errorHint()/explainError()/setError(): plain "What to do" text added to error messages, one way to show an error
  problems.js        "Needs attention" banner of the course view (unreadable documents/pages, failed jobs, with retry buttons)
  debugTab.js        "Activity" sub-tab of the Debug panel: running jobs, problems with a plain hint, live backend log with filters
  cardsPanel.js      Course view "Review cards" panel (due counts, links to review.html, generate, card browser/editor)
  review.html + review.js  Standalone phone-first review page: `review.html#c=<courseId>` (cards) and `&mode=train` (spoken quiz)
  explainMode.js     Explain mode UI: topic picker (topics by weakest mastery), Finish button, composer placeholder
  examPage.js        Exam page controller: lays out questions and answer zones, timer, "More space", submit, grading banner and result cards
  attempt.js         Results view #/a/<attemptId> (per question, per topic, weak topics, "Practice this topic")
  exams.js           Course view "Exams" panel and the exam preview view #/e/<id>
  courseMap.js       Course view panels "Course map" (mind map via mindmap.js, lecture notes modal, glossary, formulas) and "Search"
  keyPanel.js        Debug panel shell (button dot, open/close, polls /api/keys/status; sub-tabs API keys and Usage)
  access.js          Access-code prompt and storage (sent as a header)
  api.js             fetch wrapper (access header, ApiError, 401 retry), uploadBlob
  strings.js         UI strings (`S`)
  shell.js           Hash router (#/, #/c/<id>[/<tab>], #/p/<id>), course list and the tabbed course view (Materials | Course map | Notebooks | Practice)
  pageController.js  Page load, autosave, breadcrumb (not named pageView.js: ad blockers block URLs containing "pageview")
  styles.css         All styling
test/                mathexpr, strokeLines, reviewCheck, review, fsrs, cards, keyPool, roles, llm, jobs, tutor, server, access, db, courses, pagesApi, labels, ingest, documentsApi, search, knowledge, grounding, slots, latex, exams, grading, explain tests (node --test); helpers.js (makeStorage, mockFetch, startApp); fixtures/make-pdf.js + two-pages.pdf (2-page PDF made with mupdf)
IMPLEMENTATION_PLAN.md   Roadmap index + progress tracker (which phase is next)
eval/                Manual evaluations (network, not in npm test): lib.js, retrieval.js, exams.js, explain.js, review.js, README.md
docs/user-test-plan.md  Protocol for the user tests
scripts/export-usage.js Anonymised usage counts for user tests
spike/handwriting/   Phase S throwaway spike (not part of the app; scripts, README, FINDINGS.md)
plan/                Decision-complete specs: architecture.md (shared target architecture) + phase-<X>.md per phase
```

**Roadmap:** the project is being evolved into a course-aware study companion in phases. `plan/architecture.md` describes the **target** architecture; this CLAUDE.md describes what **currently exists** in the code. Implementers follow `IMPLEMENTATION_PLAN.md` (read it plus `plan/architecture.md` and only the next phase's file).

---

## 4. Architecture

### 4.1 Request flow (one tutor turn)

1. **Browser (`app.js` `send()`)** collects: typed text, pending (unsent) ink strokes → `board.inkCrop()` PNG data URL, the lasso selection → `board.regionCrop()` data URL, `regionSources` (`board.selectionSources()`: inserted course slides under the lasso) and the current `pageId`. The conversation is not sent: it lives in the `turns` table per notebook.
2. The typed text is shown on the page immediately as a "user note"; the board shows a waiting indicator at the anchor position.
3. `POST /api/tutor` with body `{ pageId, text, inkImage, regionImage, regionSources }` and the access code header (the old body with `history` and no `pageId` still works, ungrounded).
4. **Server (`server.js`)**: `requireCode` → `limitTutor` (per-IP window) → `checkTurnInput` → `runTurn(llm, input, {temperature, maxTokens})` from `tutor.js`.
5. **`tutor.js`** `runTurn(deps, input)`: with a `pageId` it loads the page (404 if unknown), builds course context with `lib/grounding.js` `buildContext` (skipped when the course has no chunks: optional `tutor_query` call on the `fast` role when an image is sent, pinned slides from `regionSources`, `retrieve()`, a short course map; excerpts labelled S1..Sn within `tutor.contextChars`), reads `recentTurns(notebook)`, and calls `llm.callJson(tutorPrompt, ...)` (`cache: false`; prompt v2 asks for `reply.sources` labels; `validateTutorReply` keeps only labels that were offered, unique, max 3, then `sanitizeDiagram`). Labels are mapped to refs `{label, documentId, page, title, documentTitle, level, exerciseId}` and the turn is stored with `addTurn`. Returns `{ result, meta }`.
6. **`keyPool.js`** walks the role's candidates and their keys, calls the provider, classifies failures and fails over (see 4.3), and tracks token usage. `lib/llm.js` also writes one `llm_calls` row per request.
7. Response `{ result: { student_ink_reading, reply: { text, diagram, sources: [ref] } }, meta }` returns to the browser. `applyResult` calls `board.addTutorReply(...)`, which reserves a chip row (`CHIP_ROW` 30 px) under replies with sources, lays out and places the reply and starts the write-on animation; `sourceChips.sync()` (called from `Board.onRender`) shows the chips once writing finishes. The lasso that was sent is dropped (undo restores it).
8. On failure: the typed message is removed from the page and put back in the message box; an error toast explains. The send button doubles as a **stop** button while waiting/writing.

### 4.2 Reply schema and diagram language

The model must return a single JSON object:
```
{ "student_ink_reading": string,
  "reply": { "text": string, "diagram": null | { "width", "height", "elements": [...] }, "sources": ["S2", "S1"] } }   // sources: labels of the course excerpts used (0 to 3); the server turns them into refs
```
Text conventions (defined in `SYSTEM_PROMPT` in `tutor.js`, interpreted in `render.js`): `x^2`, `a_1` render raised/lowered (`parseMath`); a line `[[formula]]` is drawn larger in a frame; a line `[[diagram]]` marks where the diagram is drawn during playback (text before it is written first, the rest after).

Diagram elements (max 90, coordinates in the diagram's own box, y down): `line, arrow, rect, ellipse, dot, curve, polygon (optional fill), fill, angle (arc / right-angle square), label, graph`. Options: `color` (pens: blue, red, green, orange, black; fills add teal, yellow), `dashed`, `thick`, label `size`. The **`graph`** element is a full coordinate system: the model only gives formulas (`fn`), ranges, marked points and shaded areas; the page computes curves/ticks exactly via `mathexpr.js`. Labels are auto-nudged off lines/other labels (`placeLabels`).

**If you add or change an element type, update in sync:** `DIAGRAM_TYPES` + `SYSTEM_PROMPT` + `sanitizeDiagram` (tutor.js), `buildDiagram` and related ops builders (render.js), tests, and this document.

### 4.3 Key pool, roles and failover (`keyPool.js`)

- Keys come from `.env` and/or environment variables (`GROQ_API_KEY_1`, `OPENROUTER_API_KEY_2`, ...); `.env` wins. Values empty or starting with `PUT_` are ignored. Keys are ordered by `PROVIDER_ORDER`, then key number.
- **Roles** (`tutor`, `vision_bulk`, `reasoning`, `fast`, `embed`) map to ordered candidate lists `{provider, model?, extraBody?, maxImages?}` in `config.models`. A missing `config.models` or role defaults to every provider (in `PROVIDER_ORDER`) with its default model; `embed` defaults to none. Candidates with an unknown/unconfigured provider or a `PUT_` model are dropped. `pool.chat(body, {role, images})` tries candidates in order (skipping those whose `maxImages` is too small) and, per candidate, the provider's keys in number order. Each request uses the earliest usable (key, model); no round-robin.
- Cooldown state is per **(key, model) slot**: 429 / quota text (`rateLimitErrorPatterns`) rate-limits only that model on that key and the request moves on at once (cooldown from `Retry-After`, else next UTC midnight for daily limits, else `defaultRateLimitCooldownSeconds`). 401/402/403 → key invalid until restart (all models). 5xx/network → retry once on the same key, then next key (not marked). Other 4xx → the provider rejected the request for that model: skip the rest of that **candidate**, try the next one.
- `pool.embed(texts, {role: "embed"})` posts `{model, input}` to the candidate provider's `embeddingsEndpoint` (same failover), returns `{vectors, model, meta}`; `no_embed_role` (503) when none is configured. `hasRole(role)`, `nextAvailableAt(role)` serve the job runner.
- Per-key token usage (total/in/out/requests) is kept in memory, shown in the UI panel. `/api/keys/status` adds `roles` and per-key `limited` (cooling models). Keys are never logged or sent to the browser; only labels like "Groq key 2".
- Providers whose default model is a `PUT_` placeholder are treated as not configured.

### 4.4 Server access control and limits (`server.js`)

- `GET /api/access` (health check, tells if a code is required), `POST /api/access` (verify code, rate limited), `GET /api/keys/status`, `POST /api/tutor`; everything else is static files from `public/`.
- If `ACCESS_CODE` is set, tutor and key-status routes require it (header from `access.js`); the page prompts once and stores it in the browser. Per-IP limits: `rateLimit.tutorPerWindow` and `accessAttemptsPerWindow` per `windowSeconds`.
- Locally listens on `127.0.0.1`; if `PORT` is set listens on `0.0.0.0` and trusts the real visitor IP. JSON limits are per route: 20 MB for `/api/tutor` (images as data URLs), 8 MB for page saves.
- Storage routes (`/api/courses`, `/api/notebooks`, `/api/pages`, `POST /api/blobs`) require the access code; `GET /files/:sha` is public (images cannot send headers; shas are unguessable).

### 4.5 Frontend architecture

- **`Board` (`canvas.js`)** is the heart of the frontend: owns the document model (`images`, `strokes`, `tutorItems`, `selection`, `undoStack`), a single `<canvas>` inside a scroller whose height grows as content grows, and a `requestAnimationFrame` render loop. Tools: **Pen (P)**, **Move (M)** (drags/resizes images only), **Eraser (E)** (whole-stroke), **Lasso (S)** (a single loop at a time, movable by dragging). Input via Pointer Events with pen pressure; touch is for scrolling with palm rejection (`PALM_MS`, `TOUCH_SLOP`) so Apple Pencil on iPad works. Undo (Ctrl+Z) covers strokes, erases, images, lasso moves, clears.
- **Placement of tutor output (`canvas.js` `bestPlacement`/`occupancy`)**: builds a coarse occupancy grid of the page, asks `render.js` for several layouts of the same reply (narrow/wide, diagram beside/under text), and picks the lowest-cost spot near the anchor (the student's writing, the lasso, or the previous reply), favouring below/beside, gaps next to images, staying in the visible area, and not growing the page.
- **`render.js`** is pure drawing/layout (stateless w.r.t. the board): ink stroke smoothing/pressure outlines, paper and empty hint, text wrapping and math markup, formula frames, `buildDiagram` (hand-wobbled "pen" ops for each element, graphs, angles), `layoutReply` (text + diagram → ops with a schedule), `scheduleWriting` (timing; capped by `WRITE.maxMs`), `drawTutorItem` (progressive playback), and `renderInkCrop` / `renderRegionCrop` (images sent to the model). Tuning constants: `WRITE`, `TEXT`, `DIAGRAM`, `COLORS`, `FONTS`.
- **`app.js`** wires DOM events (toolbar, shortcuts, paste, composer autosize, send/stop), the **Ask | Explain** switch (Explain disabled until Phase 5), the slide picker/viewer and source chips, and bridges `Board` ↔ server. `Board.insertImage` adds a stored slide (same placement/undo as a paste); `Board.selectionSources()` lists inserted slides under the lasso.
- **`mathexpr.js`** is imported by both `tutor.js` (server-side validation) and the browser (graph plotting): a tokenizer + safe evaluator with whitelisted functions (`sin, cos, tan, exp, ln, log, sqrt, abs`) and constants (`pi, e`). No `eval`.
- **`keyPanel.js`** polls key status and shows token usage; **`access.js`** manages the access-code dialog.

---

### 4.6 Persistence
- `lib/storage.js` `openStorage({dataDir})` -> `{db, dataDir}`; `createApp({storage})` (tests omit it and get a temp one). Schema is `lib/migrations.js` (id 1: courses, notebooks, pages, blobs; never edit shipped migrations, append). Ids come from `newId(prefix)`.
- Page doc (`pages.doc`): `{v:1, strokes, images:[{blob sha, source?}], items:[{kind, ops, content}]}` (`content.sources` holds a reply's refs; old docs may still carry an ignored `history`) from `Board.serialize(extra)` / `Board.load(doc)`. `validatePageDoc` limits sizes and requires image blobs to exist. Saved replies redraw instantly (no `write`).
- Autosave in `pageController.js`: debounce 1.5 s, one request at a time, `PUT /api/pages/:id {rev, doc}`; stale rev -> 409 -> page reloads; network error -> retry every 5 s; flush before switching page and (keepalive) when the tab hides. The tutor history is `doc.history`.
- Pasted images upload via `POST /api/blobs` (sha256 file in `data/files`) before being saved with the page.

### 4.7 LLM layer, prompts, cache, token log
- **Every model call goes through `lib/llm.js`** (`createLlm({pool, storage, logger})` → `callJson`, `callText`, `embed`) with a prompt module from `prompts/` and a feature tag. A prompt module is `{id, version, role, feature, temperature, maxTokens, system, user(input), validate(obj, input)}`; `tutor` is the only one so far (its `validate` and `user` are attached in `tutor.js`, which owns the sanitizing code; `prompts/README.md` lists all prompts). **Bump `version` whenever a prompt's text or validation changes.**
- `callJson`: messages → (cache lookup) → `pool.chat` → `extractJson` → `validate`; one retry that quotes the errors; failures throw `LlmError {status, code, meta, errors}` (`code` `invalid_output` or the PoolError code). `cache: false` for conversational prompts (tutor). The cache key includes prompt id+version, role, the role's `provider/model` list, temperature and the full messages, so changing models or prompts invalidates it.
- SQLite tables (migration 2): `llm_cache`, `llm_calls` (one row per `pool.chat` call or cache hit: feature, prompt, role, model, key label, tokens, ms, cached, ok, error, course_id), `jobs`, `tasks`. `usageSummary(storage, {since, courseId})` groups `llm_calls` by feature and model (for a later usage view).

### 4.8 Background jobs (`lib/jobs.js`, `routes/jobs.js`)
- `JobRunner({storage, llm, pool, logger, concurrency, maxAttempts, now})`; `register(kind, handler)` before `start()`; `enqueue(kind, {courseId, payload})` (same `payload.dedupeKey` + kind + course returns the active job); `cancel`, `status`, `listActive(courseId)`, `runOnce()`/`drain()` for tests, `recover()` (running → pending/queued; called by `start()`).
- Handler: `{group?, role?, stages, plan(ctx, stage) → [{key, input}] (sync, idempotent), run(ctx, task) → result, finish(ctx) → result}`; `ctx.addTasks(stage, list)` adds tasks for a later stage. Stages run in order with up to `config.jobs.concurrency` tasks in flight; one job per (course, group) works at a time (group defaults to the kind).
- Failures: a task is retried up to `maxAttempts` (backoff 2 s, 10 s); a `keys_unavailable` error pauses the job (30 s to 15 min, until `pool.nextAvailableAt(role)`) without using an attempt; `no_role`/`no_keys`/`not_configured` fail the job. A job is `done` even if some tasks failed (`failed` count), and `failed` if every task failed or plan/finish throws.
- `GET /api/jobs/:id`, `POST /api/jobs/:id/cancel`, `GET /api/courses/:id/jobs?active=1` (behind the access code). `createApp` creates the runner and returns it; only `main()` starts it. Job kinds registered in `createApp`: `ingest_document`, `pair_exercises`, `consolidate_course` (all group `knowledge`; see 4.9 and 4.10).

### 4.9 Course ingestion (Phase 2A: `lib/ingest/*`, `lib/documents.js`, `routes/documents.js`)
- **Upload:** `POST /api/courses/:id/documents` (raw body, headers `X-Filename` URI-encoded, optional `X-Doc-Type`; limit `ingest.maxUploadMb`). PDF, PNG/JPG, and PPTX/DOCX (PPT/ODP/DOC/ODT too) only when LibreOffice is found (`convert.js`), else 415 with an "export to PDF" message. The file is stored as a blob (dedupe by sha per course: a second upload returns `duplicate: true`), a `documents` row is created with a type from the file name (`detect.js`; `type_source` `filename` when confident, `auto` otherwise, `user` for `X-Doc-Type`/PATCH) and job `ingest_document` is queued.
- **Job `ingest_document`** (stages `prepare`, `render`, `classify`, `extract`; handler `createIngestHandler({config, getRunner, pdf?, convert?})`, deps injectable via `createApp({ingestDeps})` for tests): prepare converts Office files, counts pages (an unreadable file sets the document `failed` at once, no retries); render turns pages into JPEG blobs plus text layer, `has_images`, `path_ops` (`doc_pages`, chunks of `ingest.renderChunk`, skips existing pages); classify asks the `fast` role only while `type_source = 'auto'`; extract sends **vision batches** (role `vision_bulk`, up to min(`batchPages`, the role's `maxImages`) pages with their text layer) or, for pages with a good text layer and no figures (`usesTextPath`), **text batches** of 8 (role `fast`) and stores `slide_notes` (title, kind, `text_md` Markdown+LaTeX, figures, topics, `exercise_parts`). Pages whose note is current for the prompt version are skipped, so restarts, retries and prompt bumps only redo what is missing. `finish` writes `text_layer_fallback` notes for pages the model never delivered, marks the document `ready` (or `failed` if every extract task failed), and queues `pair_exercises` when the course has exercise-type documents.
- **Job `pair_exercises`** (stages `segment`, `pair`): `segment` (no model) groups `exercise_parts` of every ready exercise/solution/exam document by `(role, normalizeLabel(label).key)`, an empty label continuing the previous exercise, and rewrites that document's `exercises` rows (`exercises_with_solutions` pairs itself: `pair_method = 'same_doc'`); `pair` asks `doc_pairing` (role `reasoning`) which solution file belongs to which sheet/exam, then matches exercises to solution groups by label key (`'label'`), or in order when no key matched and counts are equal (`'order'`). It re-runs after any ingestion, type change (PATCH) and delete.
- **PDF rendering** runs in one worker thread (`pdfWorker.js`, created lazily, terminated after 60 s idle): longest side <= 1600 px, JPEG quality 85.
- **Endpoints** (all behind the access code, routed under `/api/courses` and `/api/documents`): list documents (with job progress and `pagesDone`), `PATCH /api/documents/:id` (`type`, `title`), `DELETE`, `POST /:id/retry`, `GET /:id/pages/:n` (image URL + notes), `GET /api/courses/:id/exercises`.
- **UI:** `public/materials.js` shows the drop zone and document list in the course view and polls every 2 s while anything is queued or processing.
- Tables (migration 3): `documents`, `doc_pages`, `slide_notes`, `exercises`. Blobs now also accept `pdf`, `pptx`, `docx`; `POST /api/blobs` still accepts only images.

### 4.10 Course knowledge and retrieval (Phase 2B: `lib/knowledge/*`, `lib/search/*`, `routes/knowledge.js`)
- **Layers:** per-page `slide_notes` (2A) -> `lecture_notes` per slides/notes document (map call per window of 40 pages, a remainder up to 55 stays in one window, then one reduce call for overview + key points) -> `exercises.knowledge` (batches of 5: topics, type, difficulty, steps, minutes) -> one `course_maps` row (topics with stable ids `t1..tn`, weights, glossary, formulas) -> `chunks` (slide, lecture, exercise level) -> optional embeddings.
- **Job `consolidate_course`** (stages `lectures`, `exercises`, `map`, `chunks`, `embed`; group `knowledge`; queued at the end of `pair_exercises`, or of `ingest_document` when the course has no exercise files; `POST /api/courses/:id/consolidate` runs it by hand). Each stage hashes its input and skips unchanged work, so a rerun after one upload is cheap and a rerun with nothing new makes no model call. The embed stage plans no tasks without a configured `embed` role.
- **Topic ids** survive map rebuilds: new topic names are matched to old ones by normalized+stemmed name (`matchTopicIds`). **Weights** (`computeWeights`): 0.6 exam share + 0.3 exercise share + 0.1 slide share (0.75/0.25 without past exams, slide share only without exercises), normalized to sum 1. `compactMap(map)` gives a short text of the map for prompts (used from Phase 3).
- **Chunks** have deterministic ids (`slide:<doc>:<page>:<n>`, `lecture:<doc>:<section>:<n>`, `exercise:<id>:0`) and a content hash; a changed text clears only that chunk's embedding. Pages of exercise-type documents are not indexed as slides (their exercise chunks cover them).
- **`retrieve(deps, courseId, {query, k, levels, topicIds, documentIds, excludeExerciseIds})`** (`lib/search/retrieve.js`): BM25 (accent-folded, FR+EN stopwords, light stemmer) over the filtered chunks, plus cosine over embeddings when the `embed` role is configured and chunks carry the current embed model; fused with reciprocal-rank fusion; at most 1 slide chunk per page and 2 lecture chunks per section. An embedding failure falls back to lexical. Chunks are cached per course in memory (invalidated by a count/max-updated_at stamp and at the end of consolidation). `llm.embed` caches each text's vector in `llm_cache`.
- **Endpoints:** `POST /api/courses/:id/consolidate`, `GET /api/courses/:id/map`, `GET /api/courses/:id/lectures/:docId` (Markdown), `POST /api/courses/:id/search`. Tables (migration 4): `lecture_notes`, `course_maps`, `chunks`, plus `exercises.knowledge/knowledge_hash/topic_id`.

### 4.11 Mock exams (Phase 4A: `lib/exams/*`, `routes/exams.js`)
- **Profile** (`exam_profiles`): what the course's exams look like (duration, points, structure, type mix, tone, formatting). Without past exams and with fewer than 5 exercises it is a default profile and no model call is made; otherwise `exam_profile` (role `reasoning`) reads up to 3 past exams plus statistics and the result is validated/clamped. It is rebuilt only when the past exams or the map version change (`profileSourceHash`).
- **Slots** (`slots.js`, pure, seeded by the exam id): preset `full` (profile question count/duration/points), `topic` (3 questions of one topic, 45 min, 30 pts) or `quiz` (4 questions, 15 min, 20 pts, one sub-question each); topics sampled by map weight without replacement, prerequisites first; type from the structure or the type mix; difficulty shifted for easier/harder; points and minutes distributed to the budget.
- **Production** (`generate.js`): per slot, retrieve course material (+ 2 example exercises, existing exercises to avoid) -> `exam_generate` (temperature 0.8) -> point normalisation -> near-duplicate check (`similarity.js`: Jaccard on tokens against exercise chunks, plus cosine when embeddings exist) -> `verifyQuestion` -> on "repair" one `exam_repair` + re-verify, otherwise regenerate (up to `exams.maxRegenerations`) with the rejected statements listed; else the question is dropped.
- **Verification** (`verify.js`): `exam_solve` three times (the solvers never see the reference solution), then one `exam_judge` (role `fast`); `decide()` turns the judge's per-part output into ok / repair / reject in code (proofs and explanations count as ok unless two solvers flag them ill-posed). A question costs roughly 5 to 12 model calls.
- **Job `exam_generate`** (group `exams`; stages `profile`, `questions` (task per slot), `assemble`): finish renumbers kept questions, sums points/minutes, writes the title and notes about dropped questions; status `failed` if nothing survived. `POST /api/courses/:id/exam-profile` runs only the profile stage (`payload.profileOnly`).
- **Endpoints:** `GET/POST /api/courses/:id/exam-profile`, `POST/GET /api/courses/:id/exams` (400 without a course map), `GET /api/exams/:id[?solutions=1]` (solutions, marking scheme and verification only with `solutions=1`), `DELETE /api/exams/:id`. Tables (migration 6): `exam_profiles`, `exams`, `exam_questions`.
- **UI:** `public/exams.js` (panel with generator form, list with the last score, preview view with a "Show solutions" toggle and "Take this exam").
- **Taking an exam (4B):** `createAttempt` makes a page of kind `exam` in the course's "Exams"/"Examens" notebook; its doc carries `exam: {attemptId, examId, laidOut, zones}` (only accepted by `validatePageDoc` on exam pages). `examPage.js` lays the questions out top to bottom (`render.js` `layoutQuestion`, printed text, added with `Board.addFixedItem`), draws a dashed answer zone below each (`board.zones`), offers "More space" (`Board.shiftBelow`, one undo step), a timer banner (no auto-submit) and Submit. The tutor composer is off while the attempt is `in_progress`; "Clear page" is hidden on exam pages (`board.locked`).
- **Grading (4B):** `POST /api/attempts/:id/submit` stores each zone's handwriting images (`Board.strokesInBand`, slices of at most 1200 px) and queues `exam_grade` (group `grading`): per non-blank answer, `exam_read` transcribes (role `tutor`, vision) and `exam_grade` grades the transcription against the marking scheme (role `reasoning`, partial and follow-through credit, awarded clamped per criterion). `finish` totals the attempt and calls `updateMastery` per topic. If every answer fails the attempt is `failed` and `POST /api/attempts/:id/retry` grades again. `GET /api/attempts/:id` returns answers with labels and `byTopic`; `GET /api/courses/:id/mastery` lists topic scores. Tables (migration 7): `exam_attempts`, `attempt_answers`, `topic_mastery`. `grounding.js` appends "Weak topics of this student (from mock exams): ..." to the map text.

### 4.12 Explain mode (Phase 5: `lib/explain.js`, `routes/explain.js`, `public/explainMode.js`)
- **Sessions** (`explain_sessions`, migration 8; `turns.session_id`): one active session per page (starting a new one finishes the previous without a summary). `state` JSON keeps the retrieved material chunk ids, covered concepts, gaps and errors (stable ids `g<n>`/`e<n>`, the corrections are hidden), the classmate's beliefs and the last probe; `mergeState` preserves ids, continues numbering and resolves a belief when its target is addressed.
- **One turn = separate calls with separated knowledge:** (1) handwriting is read with `tutor_query` (role `fast`); (2) `explain_analyze` (role `reasoning`) sees the true course material (`retrieve()`, up to 10 chunks / 9000 chars) and the whole explanation, updates the state and picks the next probe (strategy `question`, `wrong_drawing`, `ask_example` or `wrap_up`); (3) `explain_classmate` (role `tutor`) sees only the topic, the conversation, the probe plan and its own beliefs, **never the material or the corrections**; (4) `explain_leak_check` (role `fast`) compares the reply (and diagram labels) with the hidden facts; on a leak the classmate answers once more with "Do NOT say or hint at", and a second leak falls back to `templateQuestion` (French or English).
- **Finish:** `explain_summary` writes the teacher-voice feedback (reply drawn with the normal tutor ink), `updateMastery` is called when the session has a `topic_id`, the session closes and the picker shows again. Explain replies are drawn in `COLORS.classmate` and saved with `content.mode = "explain"`.
- **Endpoints:** `POST/GET /api/explain/sessions`, `POST /api/explain`, `POST /api/explain/:sessionId/finish`. A turn without an active session is a 400 ("Pick a topic to explain first."); a lasso is ignored in Explain mode. The Ask | Explain switch saves `pages.mode` (PATCH `/api/pages/:id`).
- **Evaluation:** `node eval/explain.js` (real network, not part of `npm test`) runs the 10 samples of `test/fixtures/explain/samples.json`: (a) first probe targets a flaw >= 6/7, (b) no leaks 10/10, (c) no false errors on correct samples >= 2/3.

### 4.13 Flashcards and train mode (Phase 6: `lib/fsrs.js`, `lib/cards.js`, `lib/cardsJob.js`, `routes/cards.js`, `public/review.*`)
- **Scheduler:** `lib/fsrs.js` is FSRS-5 with the default weights, pure functions (`initCard`, `schedule(card, rating, now, {retention, maxIntervalDays})`, `retrievability`). A new card rated Again is `learning` and due in 10 min; same-day reviews use the short-term stability formula. Tables (migration 9): `cards`, `card_reviews`.
- **Queue** (`dueQueue`): due cards by due time, then new cards up to `cards.newPerDay` minus the cards first reviewed since local midnight (origin `mistake` first, then weakest topic mastery, then topic weight), one new card interleaved after every 4 due. `reviewCard` writes `card_reviews`, reschedules and calls `updateMastery(..., {alpha: 0.1})` (1 for Good/Easy, 0.6 Hard, 0 Again). `previewCard` returns the 4 possible due dates without saving (`POST /api/cards/:id/review?preview=1`).
- **Generation:** job `cards_generate` (group `cards`, stages `topics`, `mistakes`). Topic cards come from `retrieve()` lecture chunks plus the topic's glossary/formulas (prompt `cards_generate`); mistake cards come from graded `attempt_answers.mistakes` of the last 60 days and the "what was missing or wrong" part of finished Explain summaries (prompt `cards_from_mistakes`, topics matched by normalized name). `createCards` drops fronts with Jaccard >= 0.7 against existing ones. `source.spoken` holds the text-to-speech version of the front.
- **Train mode** (`public/review.js`): speaks the question (`speechSynthesis`), listens with `SpeechRecognition`/`webkitSpeechRecognition` (typing fallback), `POST /api/train/grade` (prompt `train_grade`, role `fast`; an empty answer is rated Again without a model call), speaks the feedback and applies the rating after 3 s unless the student overrides it. All speech is browser-side; no audio reaches the server.
- **Endpoints** (behind the access code): `GET /api/review/summary`, `GET /api/courses/:id/cards/due`, `GET /api/courses/:id/cards[?topicId]`, `POST /api/courses/:id/cards/generate {topicIds?, fromMistakes?}`, `PATCH/DELETE /api/cards/:id`, `POST /api/cards/:id/review {rating, mode, answer?}`, `POST /api/train/grade`.

### 4.14 Check my work (Phase 7: `lib/review/*`, `routes/review.js`, `public/reviewMode.js`, `public/strokeLines.js`)
- **Pipeline** (`reviewWork`, `POST /api/review {pageId, lines:[{id, box, image}], text?}`, at most 40 lines): the browser segments the circled (or pending) strokes with `segmentLines` (geometric lines, Phase S approach C) and renders one crop per line. The server (1) transcribes the lines in batches of the tutor role's `maxImages` (`review_read`: text, calculator-syntax formula, relation `identity|equation|none`, confidence; formulas the app cannot compile are dropped), (2) `buildSteps` makes steps (a line starting with `=` continues the previous right-hand side; `f(x) = ...` defines a function; `f'(x) = ...` is a derivative claim), (3) `runChecks` verifies numerically, (4) `review_check` (role `reasoning`, temperature 0) explains flagged steps and judges the unchecked ones, with optional course context from `buildContext`, (5) the result `{reviewId, steps:[{lineIds, box, text, status, method, explanation}], comment}` is stored in `reviews` (migration 10, no images).
- **Numeric checks** (`lib/review/check.js`): `checkIdentity` (16 seeded random samples in [-3, 3], tolerance 1e-6 relative; more than 2 violations = error, none = ok, else unsure; fewer than 6 valid samples = unchecked), `checkEquationStep` (root sets on [-10, 10]: a lost root is an error, an added root is unsure), `checkDerivative` (central difference), and a line read with confidence < 0.6 downgrades an error to unsure. The model can never turn a code `error` into `ok` (enforced in `review_check` validation).
- **Annotations:** `render.js` `buildAnnotation` (`tick`, `underline`, `circle`, `margin_note`) is generated by code from the statuses, not by the model (so the diagram language is unchanged). `Board.addAnnotations` adds them as page items of kind `annotation` (written on one after another, saved with the page, one undo step for the whole review); margin notes go right of the solution (`bestPlacement` with `minX`), or below it when there is no room. A model-judged `ok` draws nothing (a false tick is worse than none). The overall comment is a normal reply item with `content.mode = "review"`.
- **Evaluation:** `node eval/review.js` (needs the Phase S samples with `errorSteps` in their truth files): recall >= 0.7, false-alarm rate <= 0.1, location accuracy >= 0.8.

### 4.15 Polish, usage and evaluation (Phase 8)
- **Strings:** all UI text lives in `public/strings.js`. Static HTML is bound with `data-s="key"` (text) and `data-s-attr="aria-label:key;data-tip:key2"` (attributes), keys like `ui.pen`; `applyStrings()` runs first in `app.js`. `test/strings.test.js` checks that every bound key exists and that no string is empty.
- **Usage view:** `GET /api/usage?since=<ms>&courseId=` returns `usageReport` (by feature, by model, totals, cached share, estimated cost from `config.pricing`, null when no used model has a price). The key panel has Keys and Usage tabs (`public/usage.js`).
- **Prompt routing:** `config.promptRoles[promptId]` overrides the role of a prompt (it wins over the role a caller asks for); `createLlm` takes `config`.
- **Cache housekeeping:** migration 11 adds `llm_cache.last_used_at` (touched on every hit); `pruneCache` (180 days) runs in `main()` at startup.
- **Onboarding:** `public/onboarding.js` shows a welcome card when there are no courses and a dismissible "Set up your course" guide just below the tab bar of each course view (ticks from `GET /api/courses/:id/progress`, disappears after the first tutor turn).
- **Course view (tabs):** creating a course opens `#/c/<id>/materials`, not the whiteboard. Tabs in workflow order: **Materials** (upload), **Course map** (search + map), **Notebooks** (notebooks/pages, the whiteboards), **Practice** (flashcards panel + exams panel; gated on the course map; the generators "Create cards…" and "New mock exam…" are hidden until pressed). The tab is in the URL (`#/c/<id>/<tab>`); with no tab the course opens on Notebooks if it has a map or has been used, else on Materials. Back links from pages, exams, results and review go to the Notebooks/Practice tab.
- **Debug button and panel:** a small "Debug" button (fixed, top right, with a dot showing API key health) is on every screen (`#keys-toggle` and `#key-panel` are top-level in `index.html`, outside `#view-page`; `review.html` does not have it). It opens a drawer (about 640 px wide, max 78% of the height), not the full screen; it stays open until the button or Escape. Sub-tabs: **Activity** (`public/debugTab.js`), **API keys** (per-key state, model, tokens in/out/total since server start, rate-limited models with time left, from `GET /api/keys/status`; `keyPanel.js`) and **Usage** (saved token/cost report by feature and model, `usage.js`).
- **Activity data:** `createApp` wraps its logger with `lib/debugLog.js` (still prints to the console, also keeps the last 2000 events as `{id, at, level, scope, text}`; the scope is the leading `[scope]` of the message). Logged: every API request (`[http] METHOD path -> status (ms)`, not `/api/debug`), every model call (`[llm]`, from `lib/llm.js` `logCall`), job queue/start/stage/task start/done/error/finish (`[jobs]`), plus the existing `[tutor]` etc. `GET /api/debug?courseId=&after=<eventId>` returns new events, the last 12 jobs (with task errors and pause time; all courses when no courseId), failed model calls of this server run grouped by error (dropped once the same feature+role has worked since); each job carries `stale` (before this server run, or a later job of the same kind succeeded) and stale ones are not shown as problems, and tasks in flight. The Activity view polls every 1.5 s only while the panel is open and shows "Right now", "Problems" (with a plain "What to do" hint for 404/413/429/401/400 errors) and a live log (filters: Requests off by default, Model calls, Background jobs, Everything else; Pause, Clear, Copy log). Add new `logger.log("[scope] ...")` lines in server code and they appear there.
- **Activity tray (what is running, where):** `GET /api/activity` (`routes/activity.js`, no model call, not written to the debug log) returns every queued/running job plus jobs finished in the last 5 minutes, across courses: friendly title (e.g. "Reading a document" + the file name), course title, stage label with "Step n of m", done/failed/total steps, what is being processed now (e.g. "Looking at pages 5-8"), pause time when waiting for a rate limit, error text. `public/activity.js` polls it every 2 s on every screen and shows one card per job at the bottom left: grey waiting, blue spinner + progress bar running (marked "Just started" for 6 s when a new job appears), amber paused/finished with failed steps, green finished ("Finished in 2 min 10 s", stays 12 s), red failed (stays until dismissed, "See details" opens Debug > Activity), grey "Stopped" if cancelled. The Debug button shows a count badge, pulses while something runs and flashes green/red when something finishes/fails. On page load only jobs finished within 15 s are announced.
- **Course map = mind map:** `public/mindmap.js` draws the course in the middle, one bubble per topic (size = weight, color = mastery: green >= 0.7, yellow >= 0.4, red below, grey = none), dashed lines from the course to topics with no prerequisite, arrows prerequisite -> topic. Layout is a deterministic ring-by-depth start + force relaxation; mouse wheel / buttons zoom, drag the background to pan, drag a bubble to move it, click selects (neighbors stay, others dim). The side panel explains the legend and, for a topic: mastery, how the weight is made up (`GET /api/courses/:id/map` now also returns `stats`: per topic past-exam questions, other exercises and slide pages, with totals and the basis `past_exams|exercises|slides`, matching the 0.6/0.3/0.1 and 0.75/0.25 weights in 4.10), learn-first / leads-to chips, where it is taught (page viewer modal, lecture notes), formulas and key terms of the topic, and on-demand "Make flashcards" / "Quick quiz" buttons. The course view is 1180 px wide; other tabs stay 760 px.
- **Terminal and log formatting:** all backend output goes through the logger (`logger.log("[scope] text")`). `createApp` uses `lib/pretty.js` `createTerminalLogger()` when no logger is passed (tests pass their own, so they stay quiet): one aligned line per event (`12:03:41  JOBS     ▶ STARTED ...`, scope badge, icon, colors via ANSI only on a real TTY and never with NO_COLOR), a blank line before each new job, successful polling GETs hidden in the terminal (still visible in the Debug panel), error stack lines dimmed under the message. `main()` prints a startup banner (`bannerLines`: URL, data folder, access mode, API keys grouped by provider with their model, models by role, notes) and uses `notice()` for one-off messages instead of bare `console.log`. `public/logFormat.js` `classify()` decides the icon/tone/segments per scope (`http`, `llm`, `jobs`, `keys`, `tutor`, default), so the Debug panel's log looks the same as the terminal. When adding a new log message, keep the `[scope] text` form and add a case in `classify` if it needs special formatting.
- **Clear errors (everywhere):** errors are never swallowed silently in user-facing flows. `public/errors.js` maps known failures (server unreachable, 404 model gone, 413 too large, 429 rate limit, 401/403 key refused, no keys, 400, 5xx/timeout, invalid AI output) to a "What to do" line; `setError(el, e)` is used by the course list/course/materials/map/search/exams/cards/results views and `explainError` by the whiteboard toasts (errors stay 14 s). `GET /api/courses/:id/problems` (`routes/problems.js`, no model call) lists documents that failed, documents whose pages the model never read (`slide_notes.source = 'text_layer_fallback'`, count `unreadPages` + the first task error `readError` on each document in the documents list) and the latest job of each non-ingest kind that failed or lost tasks; `public/problems.js` shows them as a "Needs attention" banner under the course tabs (polls 4 s) with "Try reading again" (`POST /api/documents/:id/retry`, which also redoes fallback pages) or "Rebuild the course map" (`POST /api/courses/:id/consolidate`). Materials rows show a warning line for unread pages and a hint for failed documents. New failure paths should surface through one of these.
- **UI builder rule:** the small `h()` element builder (copied in several `public/*.js`) skips `null`/`undefined`/`false` children; it used to print "null" for `cond ? el : null`.
- **Evaluation:** `eval/` (`retrieval.js`, `exams.js`, `explain.js`, `review.js`, shared `lib.js`; `npm run eval:*`), see `eval/README.md`; `docs/user-test-plan.md` is the user-test protocol; `scripts/export-usage.js` exports anonymised counts only.

## 5. Configuration summary

- `config.js`: `dataDir` ("data"), providers (`openrouter`: free image-capable model, `maxImages` 8, `embeddingsEndpoint`; `groq`: `qwen/qwen3.8-27b` with `reasoning_effort: "none"`, `maxImages` 3, no embeddings), `models` (roles `tutor`, `vision_bulk`, `reasoning`, `fast`, `embed`: ordered `{provider, model?, extraBody?, maxImages?}` candidates; defaults use each provider's default model; `embed: []`), `promptRoles` (prompt id -> role override, default none), `pricing` (optional USD per million tokens, for the Usage view), `cards` (`newPerDay` 20, `retention` 0.9, `maxIntervalDays` 365, `perTopic` 8), `exams` (`solves` 3, `maxRegenerations` 2, `duplicateJaccard` 0.6, `duplicateCosine` 0.92), `tutor` (`contextChars` 9000, `maxSources` 8), `jobs` (`concurrency` 2, `maxAttempts` 3), `ingest` (`batchPages` 4, `textOnlyFastPath` true, `textOnlyMinChars` 200, `figurePathOps` 40, `renderChunk` 20, `maxUploadMb` 300, `libreOfficePath` ""), `port` 3000, `host` 127.0.0.1, `openBrowserOnStart`, `rateLimit` (600 s window, 60 tutor msgs, 10 access attempts), `temperature` 0.4, `maxTokens` 3000, `requestTimeoutSeconds` 90, `rateLimitErrorPatterns`.
- Env/`.env`: `<PROVIDER>_API_KEY_<n>`, `PROVIDER_ORDER`, `ACCESS_CODE`, `PORT`.

---

## 6. Testing

`npm test` runs `test/keyPool.test.js`, `test/tutor.test.js`, `test/server.test.js`, `test/access.test.js`, `test/db.test.js`, `test/courses.test.js`, `test/pagesApi.test.js`, `test/roles.test.js`, `test/llm.test.js`, `test/jobs.test.js`, `test/labels.test.js`, `test/ingest.test.js`, `test/documentsApi.test.js`, `test/search.test.js`, `test/knowledge.test.js`, `test/grounding.test.js`, `test/slots.test.js`, `test/latex.test.js`, `test/exams.test.js`, `test/grading.test.js`, `test/explain.test.js`, `test/fsrs.test.js`, `test/cards.test.js`, `test/mathexpr.test.js`, `test/strokeLines.test.js`, `test/reviewCheck.test.js`, `test/review.test.js`, `test/usage.test.js`, `test/strings.test.js`, `test/debug.test.js` with the Node test runner (the scripts in `eval/` are manual evaluations) (mocked providers, no network). Frontend code (`public/*`) has no automated tests besides `mathexpr` being exercised through `tutor.test.js`. Add or update tests when changing server logic, validation, or the diagram schema, and register new test files in the `npm test` script in `package.json`.

---

## 7. Design decisions worth knowing

- Tutor is a generic helpful assistant for now (no pedagogy-specific persona such as Socratic hinting). Replies are warm and concise.
- Whole response arrives first, then is "played back" as handwriting (no streaming).
- Handwriting is sent as an image (not stroke data); the model's reading is echoed back to the user.
- The conversation history is stored per notebook in the `turns` table (migration 5) and read by the server (max 30 turns, text only, shared by the pages of a notebook); "Clear page" no longer resets it. The circled region image is sent each message while a lasso exists.
- Local persistence in `data/` (SQLite + content-addressed files); undo history and lasso are not saved. No accounts, no analytics. Token counts are in-memory and reset on restart.
- Images move only with the Move tool so writing/circling over an image never drags it.
- Course knowledge is extracted **once at upload time**; per-page notes (`slide_notes`) are the base layer that later phases (lecture notes, course map, search, exams) build on. Pages with a good text layer and no figures skip the vision model to save free-tier quota.
- In Explain mode the persona model never sees the true material (a separate hidden analysis call does), and its replies use a different ink color than the tutor.
- The tutor is off during an exam attempt; grading is a transcription (tutor role, vision) followed by text grading (reasoning role), so a misread is visible in the "Read as" text.
- Every generated exam question is verified by independent solves; unverifiable questions are dropped, not shown.
- Retrieval is hybrid BM25 + optional embeddings; without an embed role the app still works lexically. Topic ids are kept stable across map rebuilds by name.
- FSRS-5 with default weights is implemented in-house (no dependency). Speech is browser-only (Web Speech API, no server audio) with a typing fallback.
- Check my work verifies numerically first; the LLM explains and judges only what code cannot check, and never gives the corrected result. Phase 7 was built assuming a Phase S GO (approach C); the real-sample evaluation has not been run.
- Original files, converted PDFs and rendered page images are kept as content-addressed blobs; deleting a document removes its rows but not its files.

---

## 8. Ideas / open questions for brainstorming

Several of these are now planned in `plan/` (persistence, pedagogical "Explain" mode, course grounding, mock exams, flashcards, in-place annotation of the student's work, evaluation). The rest remain open starting points:
- Export of pages to PDF/image.
- Streaming the answer and writing as it arrives; reducing latency on free models.
- Real-user validation: the protocol is in `docs/user-test-plan.md`; Phase S and the Phase 7 evaluation on real handwriting samples have not been run.
- Better handwriting recognition (send stroke data or higher-res crops, or a dedicated OCR/math-OCR step).
- Student-facing controls: reply length, language, "show me a hint only", voice input/output.
- Richer diagram language (3D, circuits, chemistry structures, tables) or letting the tutor write LaTeX-quality math.
- Evaluation: logging anonymised sessions for user tests, measuring misreads, diagram quality and placement quality.

---

## 9. Working agreements for Claude Code

- **Always update this CLAUDE.md when changing the codebase** (see the rule at the top). Keep sections 3 (layout), 4 (architecture), 5 (config), 6 (tests) and 7 (decisions) accurate; also keep `README.md` consistent for user-facing changes.
- Run `npm test` after changes to server-side code.
- Never commit `.env`, API keys or `data/`.
- **No browser automation (Claude in Chrome etc.):** the user tests the UI by hand. Verify with `npm test` and `node --check`, then say what the user should try manually. Never log or send keys to the browser.
- **Every model call goes through `lib/llm.js` with a prompt module in `prompts/`; bump the prompt's `version` (and its row in `prompts/README.md`) on any change.**
- Keep the app dependency-light (Express only) and build-step free unless there is a strong reason.
- Prefer small, focused changes that follow the existing style: ES modules, short comments explaining intent, no frameworks.
- When implementing a roadmap phase, follow its spec in `plan/` exactly; record any deviation in that phase file's "Deviations" section and tick the tracker in `IMPLEMENTATION_PLAN.md`.
