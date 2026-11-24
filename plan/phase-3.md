# Phase 3: Course-grounded tutor ("Ask" mode) with slide references

Read with: `plan/architecture.md` (§4 page doc, §6 LLM layer/prompts, §8 endpoints, §9 frontend, §12 contracts).

## Goal
The existing tutor becomes course-aware. For each message:
- it retrieves relevant course material (from the text, the handwriting and the circled region);
- it answers in the course's notation and says where things were covered;
- the page shows tappable **source chips** under the reply, which open the original slide.

Slides can be browsed and inserted onto the page; circling an inserted slide gives exact context. Conversation history moves to the database (per notebook). The **Ask / Explain** switch appears (Explain is disabled until Phase 5).

## Prerequisites
Phases 1, 1B, 2A, 2B (`retrieve()`, `compactMap()`, `doc_pages`, `slide_notes`).

## Files

### Create
| File | Content |
|---|---|
| `lib/turns.js` | `addTurn(db, {notebookId, pageId, mode, student, tutor, hadDiagram, sources})`, `recentTurns(db, notebookId, {mode = "ask", limit = 30}) → [{student, tutor, had_diagram}]` (oldest first). |
| `lib/grounding.js` | `buildContext(deps, { courseId, text, inkImage, regionImage, regionSources }) → { sources: [{label, text, ref}], mapText, queryMeta }` (algorithm below). Reused by Phase 5. |
| `prompts/tutor_query.js` | Query-extraction prompt (below). |
| `routes/slides.js` | `GET /api/courses/:id/slides?documentId=` → documents (type slides/notes/exercises/...) with `[{ page, imageUrl, title }]`. |
| `public/sourceChips.js` | `createSourceChips({ board, overlayEl, onOpen })` → `sync()`: for every tutor item whose `content.sources` is non-empty and which is not being written, show a row of chips (DOM `<button>`s) absolutely positioned at `(item.x, item.y + item.h - CHIP_ROW + 4)` in `#overlay`. Chip text: `"<documentTitle short> · p. <page>"` or `"<exercise label>"`. Remove chips of items that no longer exist. Called on every board render request (cheap diff by item id). |
| `public/slideViewer.js` | Modal: shows `/files/<image_sha>` of a document page with its title, prev/next page buttons, "Insert on page" button, and close (Esc). `open({documentId, page})`. |
| `public/slidePicker.js` | Side panel opened from a new toolbar button "Slides": select a document (dropdown), grid of page thumbnails (lazy `<img loading="lazy">`), click → `slideViewer.open`. |
| `test/grounding.test.js`, `test/turns.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 5 (phase "3"): `turns` table (below). |
| `prompts/tutor.js` | `version: 2`: system prompt + "Course context" section; output gains `sources`; `user(input)` adds course material and map (below). `validate(obj, input)` additionally sanitizes `sources`. |
| `tutor.js` | `checkTurnInput` accepts `pageId` (string) and `regionSources` (array ≤ 6 of `{documentId: string, page: int}`); `history` from the body is used only when `pageId` is absent (backward compatible with old tests). `runTurn(deps, input)`: if `pageId`: load page → notebook/course; `history = recentTurns(notebookId)`; `ctx = buildContext(...)` (skip entirely when the course has no chunks); call `llm.callJson(tutorPrompt, { ...input, history, context: ctx }, { cache: false, feature: "tutor", courseId })`; map `sources` labels → refs; `addTurn(...)`. Return `{ result: { student_ink_reading, reply: { text, diagram, sources: [ref] } }, meta }`. |
| `server.js` | Mount `slidesRouter`; `/api/tutor` passes deps. |
| `config.js` | `tutor: { contextChars: 9000, maxSources: 8 }`. |
| `public/app.js` | Send `{ pageId, text, inkImage, regionImage, regionSources }` (no history); stop writing `doc.history` and `state.history` (delete them). `applyResult` passes `reply.sources` to `board.addTutorReply`. Wire `sourceChips`, `slidePicker`, `slideViewer`, mode switch. |
| `public/canvas.js` | `addTutorReply(reply, reading, anchor)`: `content.sources = reply.sources ?? []`; when there are sources, every candidate layout gets `h += CHIP_ROW` (30) before placement, so chips have reserved space. New `insertImage({ sha, url, naturalW, naturalH, source })`: same placement/undo as `pasteImage` (no upload, `blob` already known). New `selectionSources()` → unique `{documentId, page}` of images with `source` whose rect overlaps the selection's bounds and that have at least one polygon vertex or the image center inside the polygon. Call an `onRender` hook (new constructor option) at the end of `render()` for `sourceChips.sync`. |
| `public/index.html`, `styles.css` | Toolbar "Slides" button; `#overlay` chip styles; modal and picker styles; mode switch (segmented control "Ask | Explain") at the left of the composer row. |
| `public/strings.js` | Mode names (A§9), `explainComingSoon: "Explain mode is coming soon."`, slide picker/viewer strings, chip tooltip "Open the slide". |
| `CLAUDE.md`, `README.md` | Below. |

## Schema (migration 5)
```sql
CREATE TABLE turns (
  id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON DELETE SET NULL, mode TEXT NOT NULL DEFAULT 'ask',
  student TEXT NOT NULL, tutor TEXT NOT NULL, had_diagram INTEGER NOT NULL DEFAULT 0,
  sources TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE INDEX turns_notebook ON turns(notebook_id, mode, created_at);
```
The `student` text is built on the server as today's client did: `[typed] (handwritten) <reading>` + `[circled a region of the page]` (+ ` [circled: <documentTitle> p.<page>]` for region sources). "Clear page" no longer resets history (history is per notebook); the clear toast text changes to "Page cleared. Undo restores it."

## Grounding (`lib/grounding.js`)
```
buildContext(deps, { courseId, text, inkImage, regionImage, regionSources })
0. if the course has no chunks → return { sources: [], mapText: "" }.
1. query parts = [typed text].
   if inkImage or regionImage:
     q = llm.callJson(tutor_query, { text, inkImage, regionImage }, { role: "fast", feature: "query", courseId, cache: true })
     query parts += [q.search_query, q.ink_reading, q.region_text (first 300 chars)]
     (a failure of this call is logged and ignored)
2. pinned = for each regionSource (max 2): its slide_notes → { text: title + text_md (≤1500 chars), ref: {documentId, page, title, documentTitle, level: "slide"} }
3. results = retrieve(deps, courseId, { query: join(parts), k: 8 }) minus chunks with the same (documentId, page) as a pinned source
4. sources = pinned + results, cut to 8 items and to config.tutor.contextChars (default 9000) total chars (truncate each text to ≤1500 first); label them S1..Sn in order.
5. mapText = compactMap(map, { maxChars: 2000 }) or "" if no map.
```

## Prompts

### `prompts/tutor_query.js` (role `fast`, feature `query`, temperature 0, maxTokens 400, cache on)
System:
```
You prepare a search in a student's course material. You get what the student sent: maybe typed text, an image of their new handwriting, and an image of a region of their page they circled (it may show a slide, an exercise, a formula, or their own writing). Course material may be in French or English.
Return one JSON object and nothing else:
{"ink_reading": what the handwriting says, or "",
 "region_text": the main text and formulas visible in the circled region (plain text, at most 300 characters), or "",
 "search_query": 5 to 15 keywords that would find the relevant course pages: the concepts, theorem names, and notation involved, in the language of the material}
```
User: `Typed: "<text or none>"`, `Image 1 is the circled region.` / `Image n is the new handwriting.` + images (same order as the tutor prompt).
Validate: three strings (missing → "").

### `prompts/tutor.js` version 2
Keep the whole version-1 system text and change/add:
1. In "How to help", add after the first bullet:
```
- You tutor the student in one specific course. Course material may be in French or English. Reply in the language the student writes in; if they only circled something, reply in the language of what they circled.
```
2. New section before "Style":
```
Course context
- Excerpts of the student's course material may be given, labelled [S1], [S2], and so on, plus a short map of the course topics. Base your answer on them when they are relevant: use the course's notation, symbols, names and conventions, even when you know other ones, and follow the method the course teaches.
- When it helps the student find it again, say where something was covered, in words ("this is the theorem from the lecture on Bayes", "like in exercise 3 of série 2").
- If the material does not cover the question, answer from general knowledge and mention briefly that this goes beyond what the course material shows.
- In "sources", list the labels of the excerpts you actually used, most important first, at most 3. Never write the labels themselves in your text: the page shows them as links under your answer.
```
3. Output section:
```
{
  "student_ink_reading": string, what you read in the student's new handwriting, or "",
  "reply": {"text": string, your message to the student, "diagram": null or {...}, "sources": list of labels such as ["S2", "S1"], or []}
}
```
User content (`user(input)`), in this order:
```
Course: "<course title>"
Course map (topics):
<mapText>                       (omitted when empty)

Course material:
[S1] <documentTitle>, page <p> (<level>): <title>
<text>
[S2] ...
                                (omitted when there are no sources)
Conversation so far: ... (as today, from history)

New message from the student:
Typed: "<text>"
Image 1 is the region of the page the student circled.   (if region)
The circled region shows these course pages: <documentTitle> p.<page>, ...   (if regionSources)
Image n is the student's new handwriting.               (if ink)
...
Return only the JSON object.
```
`validate(obj, input)`: as v1, plus `reply.sources`: keep strings matching `/^S\d+$/` that exist in `input.context.sources`, unique, max 3; missing → `[]`.

## Endpoint changes
- `POST /api/tutor` body `{ pageId, text, inkImage, regionImage, regionSources }` → `{ result: { student_ink_reading, reply: { text, diagram, sources: [{ label, documentId, page, title, documentTitle, level, exerciseId }] } }, meta }`. 404 if `pageId` is unknown.
- `GET /api/courses/:id/slides?documentId=` → without `documentId`: `{ documents: [{ id, title, filename, type, pageCount }] }` (ready only); with it: `{ pages: [{ page, imageUrl, title }] }`.

## UI behaviour
- Source chips appear under a reply when its writing finishes (and immediately for loaded replies). Click → `slideViewer.open(ref)` (for exercise refs: the exercise's first page).
- Slide viewer "Insert on page" → `board.insertImage({ sha, url, naturalW: width, naturalH: height, source: {documentId, page} })`, closes the viewer; toast "Slide added. Circle part of it and ask."
- On send, `regionSources = board.selection ? board.selectionSources() : []`.
- Mode switch: two-segment control; "Ask" active; "Explain" visible but disabled with a tooltip (`S.explainComingSoon`). On page load the control reflects `page.mode` (always "ask" for now). The tagline `S.explainTagline` is not shown yet.

## Tests
- `test/turns.test.js`: add/recent order and limit; mode filtering; turns survive page deletion (`page_id` NULL).
- `test/grounding.test.js` (temp storage, seeded chunks/notes/map, mocked fetch):
  - Course without chunks → no query call, no sources.
  - Typed text only → no query call; sources from lexical retrieval labelled S1..; char budget respected.
  - With an ink image → one `tutor_query` call (role fast) and its `search_query` is used (assert by a chunk that only matches those keywords).
  - `regionSources` pinned first and deduped against retrieval results.
- `test/tutor.test.js` additions: v2 validation keeps only known labels, max 3, unique; `buildMessages`/`user()` includes `[S1]` blocks and the map only when present.
- `test/server.test.js` additions: `POST /api/tutor` with `pageId` → sources mapped to refs; the provider request body contains "Course material:"; a `turns` row is written and the next request's prompt contains it in "Conversation so far"; unknown `pageId` → 404; the old body without `pageId` still works.

## CLAUDE.md updates
- §1: Ask mode is grounded in the course; slides can be inserted; chips.
- §3: new files.
- §4.1: rewrite the request flow (pageId, query step, retrieval, sources, turns).
- §4.2: reply schema gains `sources`.
- §4.5: overlay chips, slide picker/viewer, mode switch.
- §5: `tutor.contextChars`.
- §6, §7: history is per notebook in the DB (replaces "history lives only in the browser").

## Done when
- `npm test` passes.
- On the user's course: insert a slide, circle a formula on it, ask "pourquoi ?" → the answer uses the slide's notation, cites it, and a chip opens that slide. A typed question about a lecture topic gets chips pointing to relevant pages. Refresh → chips are still there. A page in a course without uploaded material still gets normal tutor answers.

## Session policy
**CLEAR** after this phase. Phase 4A is a new server subsystem (exams).

## Deviations
- `runTurn(deps, input, opts)` keeps accepting a bare llm as first argument so older tests and callers work; grounding only happens when `deps.storage` and `input.pageId` are present.
- `buildContext` also returns `regionPages` (for the prompt line about the circled slides) and `queryMeta`.
- The region-sources line in the student turn is `[circled: <documentTitle> p.<page>]` as specified; pinned dedupe compares a retrieved chunk's page range with the pinned page.
- `pageController.onPageLoaded(doc, page)` now also receives the page object (for `page.mode`); it exposes `getCourseId()` and `getPageId()`.
