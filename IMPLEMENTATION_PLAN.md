# IMPLEMENTATION_PLAN.md

Roadmap for evolving Tutor canvas from a one-shot handwriting chat into a **course-aware study companion**. Runs **locally on the developer's computer** (no hosting concerns).

Read `CLAUDE.md` first. It is the shared memory between sessions. This file is the **index and progress tracker**. The detailed, decision-complete specs live in `plan/`:

- `plan/architecture.md`: everything shared (storage, schema ownership, module layout, model roles, LLM layer, prompts, jobs, endpoints, conventions, user answers).
- `plan/phase-<X>.md`: one self-contained spec per phase.

## How this project is executed

**A. Architect session (Opus, plan mode): done.** It produced `plan/`. It doesn't need to run again. If the plan needs a real redesign later, run a new architect session that edits `plan/` and records why in the affected phase files.

**B. Implementation sessions (Sonnet): one per phase, or two phases when the policy says CONTINUE.**
The user's prompt is always: *"Read CLAUDE.md and IMPLEMENTATION_PLAN.md. Implement the next phase."*

The implementer then:
1. Reads `CLAUDE.md` and this file and finds the first unticked phase in the tracker (section 4). It reads **only** `plan/architecture.md` and that phase's file (`plan/phase-<X>.md`). It does not read other phase files (saves tokens).
2. Implements the phase exactly as specified. It does not redesign. If the spec is wrong, ambiguous, or blocked, it stops and tells the user what's wrong instead of improvising a different architecture. Small deviations are allowed but must be written in the phase file under "Deviations".
3. Runs `npm test` and fixes failures.
4. Updates `CLAUDE.md` (hard rule in that file), ticks the phase in the tracker, and writes 2–4 lines of handoff notes there (what exists now, what the next phase can rely on).
5. Commits.
6. Ends with the **completion report** below.

### Completion report (the last message of every implementation session)
```
PHASE <X> DONE.
Done: <3-6 bullets: what was built>
Tests: <passing / what was added>
Deviations from the plan: <none / list>
Next phase: <name>
CLEAR: <YES or NO, one-line reason>
Next prompt: "Read CLAUDE.md and IMPLEMENTATION_PLAN.md. Implement the next phase."
```
If CLEAR is NO, the next phase reuses the code the session already loaded, and clearing would waste tokens re-reading it. The user sends the same prompt in the same session. If it is YES, the user runs `/clear` first. Either way the prompt is the same, because the tracker says which phase is next.

### Clear policy
Clear **between** phases unless the next phase works on the same files or data model. Within this plan that means: continue 2A→2B and 4A→4B, clear everywhere else. An implementer should also say "CLEAR: YES" when its context has become heavy (long debugging, big file dumps), even if the plan said continue.

Model guidance: Sonnet is fine for every phase. Phases marked **(hard)** have extra-detailed specs (full prompts, algorithms).

---

## 1. Product decisions already made (do not re-debate)

- **Zero friction.** No "mark confidence", no "add missing sources" prompts, no provenance tags. The student uploads everything they have (slides, exercise sheets, solutions, past exams, notes) and the system makes the best of it.
- **Single local user.** No accounts, no login, no hosting. Data lives on local disk (`data/`). The existing access code stays (useful when reaching the laptop over Wi-Fi).
- **Two modes**, named in the interface **Ask** (grounded tutor) and **Explain** (the student teaches; the AI acts like a curious classmate internally). Tagline: *"Explain it to me: teach the AI what you just learned. If you can't explain it, you haven't understood it yet."* All UI strings live in `public/strings.js`.
- **Course knowledge is synthesized once at upload time**: page notes → lecture notes → course map, in SQLite.
- **Mock exam generation is the flagship feature.** Exercises, solutions and past exams are the signal for exam style; slides are the signal for content. Every generated question is verified by independent solves.
- **In-place review** of the student's reasoning comes late, gated by a spike (Phase S).
- **Flashcards / train mode** (FSRS, browser audio), tailored to the course.

### Answers from the architect session (details in `plan/architecture.md` §0)
- **Models:** provider-agnostic **roles** (`tutor`, `vision_bulk`, `reasoning`, `fast`, `embed`) configured in `config.js`; free tiers or cheap paid models without code changes. Embeddings are optional (lexical search works without them).
- **Languages:** French + English (also mixed).
- **Phone/LAN:** out of scope; current behaviour unchanged.
- **Test course:** the user tests with their own courses; automated tests use small synthetic fixtures.

---

## 2. Phases

| Phase | Spec | Goal | Difficulty | After |
|---|---|---|---|---|
| 1 | `plan/phase-1.md` | Local persistence: courses → notebooks → pages, autosave, pasted images as files (SQLite via better-sqlite3) | Medium | CLEAR |
| 1B | `plan/phase-1B.md` | LLM & jobs foundation: model roles, prompt registry, LLM cache, token log, background job runner | Medium | CLEAR |
| S | `plan/phase-S.md` | Spike: handwriting → steps with positions, 3 approaches, go/no-go (throwaway scripts) | Medium | CLEAR |
| 2A | `plan/phase-2A.md` | Upload + per-page extraction (mupdf, vision batches), exercise/solution pairing | **Hard** | CONTINUE |
| 2B | `plan/phase-2B.md` | Lecture notes, course map with topic weights, exercise knowledge, hybrid search (`retrieve`) | Medium | CLEAR |
| 3 | `plan/phase-3.md` | Grounded "Ask" tutor, source chips, slide picker/viewer, history per notebook, mode switch | Medium | CLEAR |
| 4A | `plan/phase-4A.md` | Exam profile, slot planning, generation + verification + repair, assembly | **Hard** | CONTINUE |
| 4B | `plan/phase-4B.md` | Taking an exam on a page (zones, timer), read + grade, mastery / weak topics | Medium | CLEAR |
| 5 | `plan/phase-5.md` | "Explain" mode: hidden analysis + classmate persona that never sees the material, leak check, summary | Medium | CLEAR |
| 6 | `plan/phase-6.md` | Flashcards (FSRS-5), review page, train mode with speech | Medium | CLEAR |
| 7 | `plan/phase-7.md` | Check my work: steps with positions, numeric checks, annotations (only if Phase S says go) | Very hard | CLEAR |
| 8 | `plan/phase-8.md` | Onboarding, strings sweep, usage/cost view, prompt routing, eval harness, user-test plan | Medium | n/a |

Order rationale: foundation first (1, 1B), then course knowledge (2A, 2B), then the robust text-based features (3, 4A, 4B, 5, 6). The handwriting-dependent feature goes last, after the spike. Phase S can run any time after 1B; it is placed early so its answer is known well before Phase 7.

---

## 3. Cross-cutting rules for every phase

- **No browser automation.** Do not use Claude in Chrome or any browser tool. The user tests the UI manually. Verify with `npm test` and `node --check`, and end with a short list of things for the user to try.

- Update `CLAUDE.md` in the same change. Keep `README.md` consistent for user-facing changes.
- Never commit `.env`, API keys, `data/` or user uploads. Never send keys to the browser.
- Long jobs (ingestion, consolidation, exam generation, grading) run in the job runner: resumable, with progress; no request waits minutes.
- Every model call goes through `lib/llm.js` with a versioned prompt module in `prompts/` and a feature tag (token log). Reusable calls are cached.
- UI strings live in `public/strings.js`.
- New server logic gets tests with mocked providers (no network). New test files go into the `npm test` script.
- Dependencies: only `express`, `better-sqlite3` (Phase 1) and `mupdf` (Phase 2A). Anything else needs a justification in CLAUDE.md.

---

## 4. Progress tracker (implementers: tick and add handoff notes after each phase)

- [x] Architect session: `plan/architecture.md` and all `plan/phase-*.md` written. *Notes:* Phase 1B inserted (LLM/jobs foundation split out of 2A). Key choices: better-sqlite3, content-addressed files in `data/files`, model roles in `config.js`, in-process job runner, mupdf for PDFs, hybrid BM25 + optional embeddings, Explain mode with separated-knowledge calls, FSRS-5 in-house, `render.yaml` removed in Phase 1.
- [x] Phase 1: Local persistence. *Handoff notes:* `lib/` (db, migrations, storage, blobs, courses), `routes/courses.js` + `routes/blobs.js`, `test/helpers.js` (`makeStorage`, `mockFetch`, `chatResponse`, `startApp`). Next migration id is 2. `createApp` takes `storage`; routers are `xxxRouter(deps)` mounted in `server.js` (storage routes behind `requireCode`, `/files` public). Frontend: `shell.js` (router and list views), `pageController.js` (autosave; renamed from pageView.js), `strings.js`, `api.js`. `Board.serialize/load` exist and reply items carry `content`.
- [x] Phase 1B: LLM and jobs foundation. *Handoff notes:* Migration 2 exists (next id is 3). `lib/llm.js` (`createLlm` -> `callJson/callText/embed`, `usageSummary`), `lib/json.js`, `lib/jobs.js` (`JobRunner`, `createApp` returns `{app, pool, llm, runner, storage}`, `main()` starts it, no job kinds registered yet), `prompts/` (only `tutor`; add a row to `prompts/README.md` per new prompt). `pool.chat(body, {role, images})` and `pool.embed`; roles in `config.models`. In tests build an llm with `createLlm({pool, storage})` and drive jobs with `runner.drain()`; for a prompt whose validate lives in another module, attach it like `tutor.js` does (`tutorPrompt`).
- [x] Phase S: Handwriting spike (scripts built and verified with synthetic strokes and a mocked model; **real run on the user's ~20 samples still pending, so the go/no-go is not decided yet**). *Findings / go-no-go:* pending; see `spike/handwriting/README.md` for the steps and `FINDINGS.md` to fill in. Phase 7 stays blocked on that decision. Nothing else depends on it, so Phase 2A can start now.
- [x] Phase 2A: Ingestion and slide extraction. *Handoff notes:* Migration 3 exists (next id is 4). `lib/documents.js` is the repository (`getSlideNotes`, `listExercises`, `listDocPages`, ...); per-page notes live in `slide_notes` (`text_md` Markdown+LaTeX, `figures`, `topics`, `exercise_parts`, `source` vision/text/text_layer_fallback), exercises in `exercises` (with `solution_md`, `pair_method`). Job handlers are factories registered in `createApp` (`createIngestHandler`, `createPairHandler`); tests inject fake PDF/convert modules through `createApp({ingestDeps})`. Both jobs use group `knowledge`; add `consolidate_course` to the same group. `ingest_document`'s `finish` already enqueues `pair_exercises`; Phase 2B should also enqueue consolidation from there (or from the route). `public/materials.js` is the Materials panel in the course view. Prompt versions: `isCurrent()` in `lib/ingest/extract.js` skips pages whose note matches the current prompt version, so bumping a slide prompt re-reads pages on retry.
- [x] Phase 2B: Consolidation and search. *Handoff notes:* Migration 4 exists (next id is 5). Call `retrieve({storage, llm, pool, logger}, courseId, {query, k, levels, topicIds, documentIds, excludeExerciseIds})` from `lib/search/retrieve.js` for grounding (result items `{chunkId, level, text, score, ref:{documentId,page,pageTo,exerciseId,title,documentTitle}}`). `getCourseMap(db, courseId)` -> `{map, version}` and `compactMap(map)` (lib/knowledge/courseMap.js) give the topic list for prompts; map topics have `slideRefs: [{documentId,pageFrom,pageTo}]` (ranges, not single pages). `getLectureNotes`, `lectureMarkdown` in lib/knowledge/lectures.js; exercises carry `knowledge`, `topicId`. `public/markdown.js` `renderMarkdown` is reusable. `consolidate_course` is queued automatically after ingestion/pairing. Without an `embed` role search is lexical only; to enable vectors set `config.models.embed` (e.g. `[{provider:"openrouter", model:"..."}]`).
- [x] Phase 3: Grounded tutor ("Ask" mode). *Handoff notes:* Migration 5 exists (next id is 6). `buildContext(deps, {courseId, text, inkImage, regionImage, regionSources})` in `lib/grounding.js` returns `{sources:[{label,text,ref}], mapText, regionPages, queryMeta}` and is the function Phase 5 reuses. `runTurn(deps, input)` takes `{llm, storage, pool, logger, config}` (a bare llm still works for old tests). `turns` rows have a `mode` (use `"explain"` in Phase 5) via `addTurn`/`recentTurns` in `lib/turns.js`. The Ask|Explain switch exists in the composer (`#mode-explain` currently only shows a toast). `Board.insertImage`, `Board.selectionSources`, `onRender` hook, `public/sourceChips.js`, `slideViewer.js`, `slidePicker.js` exist; `pageView.getCourseId()/getPageId()` are available.
- [x] Phase 4A: Exam generator. *Handoff notes:* Migration 6 exists (next id is 7). `lib/exams/repo.js` has `getExam(db, id, {withSolutions})`, `listQuestions`, `saveQuestion`, `updateExam`; questions are stored with `slot` JSON (label, topic, type), `subparts [{label, statementMd, points}]`, `finalAnswers`, `markingScheme [{part, criterion, points}]`, `verification`. `public/latex.js` `latexToPlain` is ready for `render.js`. `routes/exams.js` serves previews; the exam view `#/e/<id>` has no "Take this exam" button yet. Exam question text is Markdown with LaTeX.
- [x] Phase 4B: Taking and grading exams. *Handoff notes:* Migration 7 exists (next id is 8). `lib/mastery.js` (`updateMastery`, `listMastery`, `weakTopics`) is the shared mastery store: Phases 5 and 6 should call `updateMastery(db, courseId, topicId, topicName, score)` (score 0..1). Exam pages have `pages.kind = 'exam'` and an `exam` key in the doc; `validatePageDoc(doc, storage, {kind})`. `findOrCreateNotebook(db, courseId, title)` exists in lib/courses.js. `render.js` has `layoutPrinted` and `layoutQuestion`; `Board` has `addFixedItem`, `shiftBelow`, `strokesInBand`, `zones`, `locked`. The results view is `#/a/<attemptId>` (public/attempt.js).
- [x] Phase 5: "Explain" mode. *Handoff notes:* Migration 8 exists (next id is 9). `lib/explain.js` (`startSession`, `getActiveSession`, `explainTurn`, `finishSession`, `mergeState`), `turns.session_id`; Explain finishing calls `updateMastery` (Phase 6 can read `listMastery`). `prompts/shared.js` holds `DIAGRAM_SPEC` and `MATH_STYLE`; the tutor system prompt hash is pinned in `test/explain.test.js` (change it deliberately with the prompt version). `Board.addTutorReply(reply, reading, anchor, {mode})`. The real-model evaluation (`node scripts/eval-explain.js`) has not been run yet.
- [x] Phase 6: Flashcards and train mode. *Handoff notes:* Migration 9 exists (next id is 10). `lib/cards.js` (`createCards`, `dueQueue`, `reviewCard`, `previewCard`, `dueSummary`, `detectLanguage`), `lib/fsrs.js`, job `cards_generate` (group `cards`), `routes/cards.js`, `public/review.html`/`review.js` (standalone page, uses `api.js`/`access.js`), `public/cardsPanel.js` in the course view. Card reviews feed `topic_mastery` with alpha 0.1. Real-browser speech has not been tested by the assistant.
- [x] Phase 7: In-place review. *Handoff notes:* Built on the user's instruction to assume a Phase S GO with approach C (FINDINGS.md was never filled in; thresholds are the spike defaults, `segmentLines` opts). Migration 10 exists (next id is 11). `public/strokeLines.js`, `lib/review/{steps,check,review}.js`, `routes/review.js`, `public/reviewMode.js`, `render.buildAnnotation`, `Board.addAnnotations/strokesInSelection`. `mathexpr.js` now has `compileExpression`/`parseRelation` (closures take a scope). `node eval/review.js` is the manual accuracy check (needs `errorSteps` in the spike truth files).
- [x] Phase 8: Polish and evaluation. *Handoff notes:* Migration 11 exists (next id is 12). Strings: `data-s`/`data-s-attr` + `applyStrings` + `S.ui`; `usageReport`, `config.promptRoles`, `config.pricing`, `pruneCache` in `lib/llm.js`; `routes/usage.js`; `public/onboarding.js`, `public/usage.js`; `eval/*` (explain moved from `scripts/`), `docs/user-test-plan.md`, `scripts/export-usage.js`; README rewritten as a user guide. Nothing in the roadmap remains; what is left is running the manual evals and user tests on real data.
