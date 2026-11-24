# Phase 2B: Consolidation (lecture notes, course map, exercise knowledge) and search

Read with: `plan/architecture.md` (§5 roles incl. embed, §6 LLM layer, §7 jobs, §12 contracts). Continues from Phase 2A in the same session (same tables and job group).

## Goal
From per-page notes, build the higher layers once:
- **Lecture notes** per slides/notes document.
- **Exercise knowledge** per exercise.
- One **course map**: topics with weights, glossary, formula sheet, dependencies.
- **Searchable chunks** with hybrid lexical + vector retrieval.

`retrieve()` is the function every later phase uses to ground model calls.

## Prerequisites
Phase 2A (`documents`, `doc_pages`, `slide_notes`, `exercises`, `pair_exercises`).

## Files

### Create
| File | Content |
|---|---|
| `lib/knowledge/lectures.js` | `buildLectureNotes(ctx, documentId)` (map-reduce, below), `getLectureNotes(db, documentId)`, `lectureMarkdown(notes)` (full markdown: overview, sections with `[p12–14]` refs, key points). |
| `lib/knowledge/exerciseKnowledge.js` | `buildExerciseKnowledge(ctx, exerciseIds)` (batches of 5). |
| `lib/knowledge/courseMap.js` | `buildCourseMap(ctx, courseId)`, `getCourseMap(db, courseId)`, `computeWeights(map, data)`, `matchTopicIds(oldMap, newTopics)`, `compactMap(map, { maxChars = 2500 })` (topic names + 1-line summaries + top formulas; used in prompts from Phase 3). |
| `lib/knowledge/chunks.js` | `rebuildChunks(db, courseId) → { upserted, deleted, needEmbedding }`, `splitText(text, maxChars)`. |
| `lib/knowledge/consolidate.js` | Job handler `consolidate_course` (group `"knowledge"`). |
| `lib/search/text.js` | `normalize(s)`, `tokenize(s)`, `STOPWORDS` (FR + EN), `stem(token)`. |
| `lib/search/bm25.js` | `buildIndex(docs: [{id, text}]) → index`, `query(index, text, k) → [{id, score}]`. |
| `lib/search/vectors.js` | `pack(float[]) → Buffer` (Float32Array), `unpack(Buffer) → Float32Array`, `cosine(a, b)`, `normalizeVec`. |
| `lib/search/retrieve.js` | `retrieve(deps, courseId, { query, k = 8, levels, topicIds, documentIds, excludeExerciseIds })` (algorithm below) + per-course in-memory index cache. |
| `routes/knowledge.js` | 2B rows of A§8. |
| `public/markdown.js` | Tiny safe markdown → HTML (escape first; headings `#..###`, paragraphs, `-`/`*`/`1.` lists, `**bold**`, `*italic*`, inline code, tables `|a|b|`; LaTeX left as text inside `<span class="tex">`). |
| `public/courseMap.js` | Course view panels "Course map" and "Search" (UI below). |
| `prompts/lecture_notes_map.js`, `prompts/lecture_notes_reduce.js`, `prompts/exercise_knowledge.js`, `prompts/course_map.js` | Prompts below. |
| `test/search.test.js`, `test/knowledge.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 4 (phase "2B"): DDL below. |
| `lib/llm.js` | `embed(texts, opts)`: cache each text's vector in `llm_cache` under key `sha256("embed|" + model + "|" + text)` (value = base64 Float32). Only uncached texts go to the pool. |
| `lib/ingest/exercises.js` | `pair_exercises.finish` enqueues `consolidate_course` (`dedupeKey: "consolidate"`). `ingest_document.finish` enqueues it too when the course has no exercise-type docs. |
| `server.js` | Mount `knowledgeRouter`; register `consolidate_course`. |
| `public/shell.js`, `index.html`, `styles.css`, `strings.js` | Course map + Search panels in the course view. |
| `package.json` | New tests. |

## Schema (migration 4)
```sql
CREATE TABLE lecture_notes (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  overview_md TEXT NOT NULL, sections TEXT NOT NULL, key_points TEXT NOT NULL,
  source_hash TEXT NOT NULL, prompt_version TEXT NOT NULL, model TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE course_maps (
  course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  map TEXT NOT NULL, version INTEGER NOT NULL, source_hash TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE chunks (
  id TEXT PRIMARY KEY,                 -- deterministic: "<level>:<refKey>:<n>"
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  level TEXT NOT NULL,                 -- slide | lecture | exercise
  document_id TEXT, page INTEGER, page_to INTEGER, exercise_id TEXT,
  title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, topic_ids TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL, embedding BLOB, embed_model TEXT, updated_at INTEGER NOT NULL);
CREATE INDEX chunks_course ON chunks(course_id, level);
ALTER TABLE exercises ADD COLUMN knowledge TEXT;        -- JSON, see below
ALTER TABLE exercises ADD COLUMN knowledge_hash TEXT;
ALTER TABLE exercises ADD COLUMN topic_id TEXT;
```
`sections` JSON: `[{ title, pageFrom, pageTo, bodyMd }]`. `key_points`: `[string]`. `prompt_version`: `"<map version>.<reduce version>"`.
`exercises.knowledge` JSON: `{ topics: [string], type: "computation"|"proof"|"conceptual"|"multiple_choice"|"application"|"other", difficulty: 1..5, steps: [string], points: number|null, minutes: number, finalAnswer: string|null }`.

## Job `consolidate_course` (`lib/knowledge/consolidate.js`)
`stages: ["lectures", "exercises", "map", "chunks", "embed"]`, group `"knowledge"`. Every stage skips work whose input hash didn't change, so re-running after one new upload is cheap.

**lectures**: one task per `ready` document with type `slides` or `notes`. `source_hash = sha256(concatenated slide_notes text_md + titles + prompt versions)`; skip if `lecture_notes.source_hash` matches.
- Split the document's pages into windows of 40 pages (the last window may be up to 55 to avoid a tiny tail).
- **Map** call per window (`lecture_notes_map`, role `reasoning`): input = window's notes `[{page, title, kind, text_md, figures}]` (skip `kind` "title"/"other" pages' text but keep their titles as section hints). Output `sections`.
- If there is 1 window: a **reduce** call is still made, but only with section titles and the first 300 chars of each body, to produce `overview_md` and `key_points`. Store.

**exercises**: tasks of 5 exercises each (`exercise_knowledge`, role `reasoning`), only exercises whose `knowledge_hash` ≠ `sha256(statement_md + solution_md + prompt version)`.

**map**: one task. `source_hash` = hash of all lecture overviews + section titles + exercise knowledge topics. Skip if unchanged and a map exists. Input to `course_map` (role `reasoning`):
- `lectures: [{ documentId, title, overview, sections: [{ title, pageFrom, pageTo }] }]`
- `exercises: [{ id, sourceType, label, topics, type, difficulty }]` (≤ 400; if more, keep all past_exam ones and sample the rest evenly)
- `notesDocs` (titles of notes docs)
- the course title.
Then in code:
- `matchTopicIds(oldMap, topics)`: same normalized name (normalize + stem) → keep the old id; otherwise assign `t<max+1>`.
- `computeWeights`: for each topic, `examShare` = fraction of past_exam exercises assigned to it, `exerciseShare` = fraction of other exercises, `slideShare` = fraction of slide pages in its `slideRefs` ranges. `weight = 0.6*examShare + 0.3*exerciseShare + 0.1*slideShare`; if there are no past exams, use `0.75*exerciseShare + 0.25*slideShare`; if no exercises either, `slideShare`. Normalize to sum 1.
- Write `exercises.topic_id` from `exerciseTopics`. Store the map (`version` +1).

**chunks**: one task, `rebuildChunks(courseId)`:
- **slide** chunks: per slide note (skip kind `title`): `title`, text = `title + "\n" + text_md + "\nFigures: " + figure descriptions`, split at ≤ 1500 chars on paragraph boundaries; `page`; `topic_ids` = topics whose `slideRefs` cover the page.
- **lecture** chunks: per section, text = `"<lecture title> › <section title>\n" + bodyMd`, split at ≤ 1200 chars; `page`/`page_to` from the section.
- **exercise** chunks: per exercise, text = `"<label> (<doc title>)\n" + statement_md + (solution_md ? "\nSolution:\n" + solution_md : "")`, truncated to 3000 chars; `exercise_id`, `topic_ids = [topic_id]`.
- Deterministic ids; `content_hash = sha256(text)`. Upsert; if the hash changed, set `embedding = NULL`. Delete chunks of the course not produced this time. Returns the ids needing embedding (embedding NULL or `embed_model` ≠ current model).

**embed**: plan = batches of 64 chunk ids needing embedding, only if `pool.hasRole("embed")` (else no tasks). Each task: `llm.embed(texts, { feature: "embed", courseId })` → `pack(normalizeVec(v))`, set `embed_model` = returned model. **finish**: invalidate the in-memory search cache for the course.

## Prompts

### `prompts/lecture_notes_map.js` (role `reasoning`, feature `consolidate`, temperature 0.2, maxTokens 8000, cache on)
System:
```
You write lecture notes from the page-by-page notes of a lecture's slides. Course material may be in French or English; write in the language of the material and keep its notation, symbols and terminology exactly.
Group consecutive pages into sections by subject (usually 3 to 10 pages per section; follow the slides' own structure and titles). For each section write clear, complete notes a student can revise from:
- every definition, theorem, property and formula from the pages, stated precisely (LaTeX: $...$ inline, $$...$$ display);
- the reasoning and intuition the slides give, and what the figures show;
- worked examples, kept with their key steps.
Do not invent content that is not in the pages. Do not drop formulas. Reference pages as [p12] or [p12-14] after the statements that come from them.
Return one JSON object and nothing else: {"sections": [{"title": "...", "pageFrom": n, "pageTo": m, "bodyMd": "markdown"}]} covering all given pages in order without gaps.
```
User: `Lecture: "<doc title>" (file "<filename>"), pages <a>-<b> of <n>.` then each page as `--- Page <p>: <title> [<kind>]\n<text_md>\nFigures: <description — illustrates>`.
Validate: sections non-empty; `pageFrom ≤ pageTo` within the window; sorted; bodies non-empty strings. Gaps are allowed but logged (not an error).

### `prompts/lecture_notes_reduce.js` (role `reasoning`, feature `consolidate`, temperature 0.2, maxTokens 1500, cache on)
System:
```
You write the overview of a lecture from its section titles and openings. Course material may be in French or English; write in its language.
Return one JSON object and nothing else: {"overview_md": "3 to 6 sentences: what this lecture covers and why it matters, in Markdown", "key_points": ["5 to 12 short statements a student must remember, with formulas in LaTeX"]}
```
User: `Lecture: "<title>"` + list of `- <section title> [p<a>-<b>]: <first 300 chars of bodyMd>`.

### `prompts/exercise_knowledge.js` (role `reasoning`, feature `consolidate`, temperature 0.1, maxTokens 3000, cache on)
System:
```
You analyse university exercises (statements and, when given, their solutions). Course material may be in French or English; write topic names and steps in the exercise's language.
For each exercise return:
- "id": the id given,
- "topics": 1 to 3 short topic names,
- "type": "computation", "proof", "conceptual", "multiple_choice", "application" or "other",
- "difficulty": 1 (direct application) to 5 (hard, multi-idea),
- "steps": the main solution steps as 2 to 8 short phrases (from the solution if given, otherwise how one would solve it),
- "points": the points if the statement says so, else null,
- "minutes": realistic time for a prepared student,
- "finalAnswer": the final result in plain text or LaTeX if there is a single one, else null.
Return one JSON object and nothing else: {"exercises": [ ... ]}
```
User: for each exercise `=== id: <id> | <label> | from "<doc title>" (<sourceType>)\nStatement:\n<statement_md ≤ 4000 chars>\nSolution:\n<solution_md ≤ 4000 chars or "(not available)">`.
Validate: one entry per id; enums; difficulty clamped 1–5; minutes 1–240.

### `prompts/course_map.js` (role `reasoning`, feature `consolidate`, temperature 0.2, maxTokens 8000, cache on)
System:
```
You build the map of a university course from its lectures and exercises. Course material may be in French or English; write in the course's language and keep its terminology and notation.
Produce:
- "topics": 8 to 40 topics that together cover the course, at the granularity a student would revise (e.g. "Théorème de Bayes", not "Probabilités" and not "Exemple 3"). For each: "name"; "summary" (1 to 2 sentences); "lectures": [{"documentId", "pageFrom", "pageTo"}] where it is taught; "prerequisites": names of other topics it builds on (only from your list).
- "exerciseTopics": for every exercise id given, the name of its main topic (from your list).
- "glossary": up to 60 key terms with a one-sentence definition and the topic name.
- "formulas": up to 40 key formulas, each with a short name, LaTeX, and the topic name.
Return one JSON object and nothing else:
{"topics": [{"name": "...", "summary": "...", "lectures": [...], "prerequisites": ["..."]}], "exerciseTopics": {"<exercise id>": "<topic name>"}, "glossary": [{"term": "...", "definition": "...", "topic": "..."}], "formulas": [{"name": "...", "latex": "...", "topic": "..."}]}
```
User: course title, then `Lectures:` (per lecture: documentId, title, overview, section list with pages), then `Exercises:` (one line each: `id | sourceType | label | topics | type | difficulty`).
Validate: topic names unique (case-insensitive; merge duplicates); `lectures.documentId` must exist (drop others); prerequisites must name existing topics (drop others; drop self-references and cycles of length 2); `exerciseTopics` values must be topic names (unknown → null). Then code converts to the A§12 shape: `topics[].id` (via `matchTopicIds`), `docs`, `slideRefs` (expanded page ranges as `{documentId, pageFrom, pageTo}`), `prerequisites` as ids, `weight`, and glossary/formulas with `topicId`.

## Search
### `lib/search/text.js`
- `normalize(s)`: NFD, strip combining marks, lowercase, replace `'` and `’` with space (so "l'intégrale" → "l integrale"), keep `[a-z0-9]` and spaces.
- `tokenize(s)`: split on spaces, drop tokens of length 1 (except digits), drop `STOPWORDS`, `stem` each.
- `STOPWORDS`: ~150 common French words (le, la, les, un, une, des, du, de, et, ou, est, sont, que, qui, dans, pour, par, sur, avec, ce, cette, ces, il, elle, on, nous, vous, ils, au, aux, en, ne, pas, plus, se, sa, son, ses, leur, leurs, comme, donc, si, mais, tout, tous, être, avoir, fait, faire, peut, entre, sans, sous, après, avant, aussi, alors, très, ...) and ~150 English (the, a, an, and, or, is, are, of, to, in, for, on, with, by, as, at, be, this, that, these, those, it, we, you, they, from, not, can, will, if, then, which, what, how, ...), stored normalized.
- `stem(t)`: if length > 4, strip one trailing `s` or `x`; if length > 6 strip `ement`, `ation`/`ations` → `at`, `ing`, `ed`, `ly`, `ité`→(normalized `ite`). Keep it light; consistency matters more than linguistics.

### `lib/search/bm25.js`
Standard BM25, `k1 = 1.2`, `b = 0.75`, idf = `ln(1 + (N - df + 0.5)/(df + 0.5))`. Index = `{ docs: Map<id, {len, tf: Map}>, df: Map, avgLen, N }`.

### `lib/search/retrieve.js`
```
retrieve({ storage, llm, pool }, courseId, { query, k = 8, levels, topicIds, documentIds, excludeExerciseIds })
1. load (cached per course; cache key = count(*) + max(updated_at) of the course's chunks) all chunks: id, level, ..., text, topic_ids, embedding (unpacked), embed_model.
2. filter by levels / documentIds / topicIds (chunk.topic_ids ∩ topicIds ≠ ∅) / excludeExerciseIds.
3. lexical = bm25.query(index over the filtered chunks, query, 50).
4. if pool.hasRole("embed") and some filtered chunk has embed_model == current embed model:
     qv = llm.embed([query], {feature:"embed"}) (cached), cosine against those chunks, top 50.
     (an embed failure is logged and ignored: lexical only)
5. fused score = Σ 1/(60 + rank) over the two lists (RRF).
6. dedupe: at most 1 chunk per (document_id, page) for slide level and at most 2 per (document_id, section) for lecture level; keep the best.
7. return top k: [{ chunkId, level, text, score, ref: { documentId, page, pageTo, exerciseId, title, documentTitle } }]
```
"Current embed model" = `"<provider>/<model>"` of the first configured candidate of the `embed` role.

## Endpoints (`routes/knowledge.js`)
- `POST /api/courses/:id/consolidate` → `{ jobId }` (enqueue with dedupe).
- `GET /api/courses/:id/map` → `{ map, version, updatedAt }` or 404 `{ error: "The course map is not built yet." }`.
- `GET /api/courses/:id/lectures/:docId` → `{ title, markdown }`.
- `POST /api/courses/:id/search` `{ query, k?, levels?, topicIds? }` → `{ results }` (400 on empty query).

## UI (`public/courseMap.js`)
- "Course map" panel: status line (job progress while `consolidate_course` runs; "Rebuild" button); topics sorted by weight, each with a weight bar, summary, prerequisite names, and its lectures (click → modal with the lecture notes rendered via `markdown.js`); collapsible glossary and formula list (LaTeX shown as text).
- "Search" panel: input + results list (level badge, title, ref "Lecture 3, p. 12", first 300 chars). This is mainly for checking retrieval quality.

## Tests
- `test/search.test.js`:
  - `normalize("L'intégrale de Riemann")` → `"l integrale de riemann"`; tokenize drops stopwords in both languages.
  - BM25 ranks the document containing the rare query term first; empty query → [].
  - `pack`/`unpack` round trip; cosine of identical normalized vectors = 1.
  - `retrieve` with lexical only (no embed role): FR query finds FR chunk, EN query finds EN chunk; `levels`/`topicIds` filters work; dedupe per page.
  - `retrieve` with a mocked embed role: the vector-only match (no shared words) is returned thanks to fusion; the query embedding is cached (second call → no fetch).
- `test/knowledge.test.js` (temp storage; seed `documents`, `slide_notes`, `exercises` directly; mocked model replies):
  - Lecture map/reduce over a 90-page doc makes 2 map calls (40 + 50) and 1 reduce; re-running with unchanged notes makes no calls.
  - Course map validation: duplicate topic names merged; unknown prerequisites dropped; exercise topic assignment written to `exercises.topic_id`.
  - Weights: with exams, exercises and slides seeded, weights follow the formula and sum to 1; no-exam fallback.
  - `matchTopicIds` keeps ids for renamed-case/accents-only differences and assigns new ids for new topics.
  - `rebuildChunks`: deterministic ids; a changed slide note changes only that chunk's hash and clears its embedding; deleted notes delete chunks.
  - Embed stage skipped when there is no embed role; runs in batches of 64 when there is.

## CLAUDE.md updates
- §3: `lib/knowledge/*`, `lib/search/*`, `routes/knowledge.js`, `public/markdown.js`, `public/courseMap.js`, prompts.
- §4: new subsection "Course knowledge and retrieval" (layers, consolidation job, chunks, hybrid search, weights).
- §6: tests.
- §7: decisions: "Retrieval is hybrid BM25 + optional embeddings; without an embed role the app still works lexically", "topic ids are kept stable across map rebuilds by name".

## Done when
- `npm test` passes.
- On the user's course: consolidation finishes; the course map shows sensible topics with weights; lecture notes read well; sample questions typed in the Search panel (French and English) return relevant chunks with correct slide references.

## Session policy
**CLEAR** after this phase. Phase 3 works mostly on the tutor and the page UI (different files).

## Deviations
- Slide chunks are not created for pages of exercise-type documents (exercises, solutions, exams): their exercise chunks cover them and indexing both would return duplicates.
- `pair_exercises` now takes `{getRunner}` (`createPairHandler({getRunner})`) so its `finish` can enqueue `consolidate_course`; `createConsolidateHandler()` takes no arguments.
- The `map` task is skipped when the course has neither lecture notes nor exercises. Slide share in weights is a topic's covered pages divided by the course's total slide pages.
- `course_map` topics keep `slideRefs` as page ranges `{documentId, pageFrom, pageTo}` as written in this phase's spec (architecture §12 shows single pages).
- Extra helpers: `documents.js` gained `getExercisesByIds`, `setExerciseKnowledge`, `setExerciseTopic`; `chunks.js` exports `chunkIdsNeedingEmbedding`; `retrieve.js` exports `currentEmbedModel` and `invalidateCourse`. A knowledge API test was added to `test/knowledge.test.js`.
