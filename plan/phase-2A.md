# Phase 2A: Course ingestion and slide-level extraction (hard)

Read with: `plan/architecture.md` (§3 storage, §5 roles, §6 LLM layer, §7 jobs, §8 endpoints, §12 contracts).

## Goal
The student drops course files into a course (slides, exercise sheets, solutions, past exams, notes: PDF, PNG/JPG; PPTX/DOCX when LibreOffice is installed). Each file gets a type, and every page is:
1. rendered to an image,
2. read with its text layer,
3. turned into structured notes by a vision model (text as markdown with LaTeX, figure descriptions, topics, exercise parts).

Exercises are segmented and paired with their solutions. Everything runs as resumable background jobs with progress in the UI. A 1000-page course must complete and survive a server restart.

## Prerequisites
Phases 1 and 1B (storage, blobs, `lib/llm.js`, roles, `JobRunner`).

## New dependency
`mupdf` (official MuPDF WASM build, npm package `mupdf`). Justification for CLAUDE.md §2: renders PDF pages to images and extracts the text layer, with image and vector-drawing detection. Pure WASM (no native build, works on Windows). Licence AGPL-3.0 (fine for this local, non-distributed app; revisit before any distribution). **Before coding, read the package's TypeScript definitions (`node_modules/mupdf/dist/mupdf.d.ts`) to confirm the method names used below; if a name differs, use the real one and note it under Deviations.**

## Files

### Create
| File | Content |
|---|---|
| `lib/documents.js` | Repository: `createDocument`, `getDocument`, `listDocuments(db, courseId)` (with page count, status, progress from the active job), `updateDocument`, `deleteDocument` (cascade rows; blobs stay), `findByBlob(db, courseId, sha)`, `upsertDocPage`, `getDocPage`, `listDocPages`, `upsertSlideNote`, `getSlideNotes(db, documentId)`, `listExercises(db, courseId)`, `replaceExercises(db, documentId, rows)`, `setExercisePairing(...)`. |
| `lib/ingest/pdf.js` | Main-thread API: `inspectPdf(buffer) → { pageCount }`, `renderRange(buffer, from, to, opts) → Promise<[{ page, jpeg: Buffer, width, height, text, hasImages, pathOps }]>`. Runs in a **worker thread** (`lib/ingest/pdfWorker.js`), one shared worker, created lazily and terminated after 60 s idle, so WASM rendering never blocks HTTP requests. |
| `lib/ingest/pdfWorker.js` | `worker_threads` worker: receives `{ id, buffer, from, to, maxSide: 1600, dpi: 150, jpegQuality: 85 }`. For each page: `page = doc.loadPage(i)`; `scale = min(dpi/72, maxSide / max(pageW, pageH))`; `pixmap = page.toPixmap(Matrix.scale(scale, scale), ColorSpace.DeviceRGB, false, true)`; `jpeg = pixmap.asJPEG(jpegQuality)`; `st = page.toStructuredText("preserve-images")`; `text = st.asText()`; `hasImages = st JSON blocks contain type "image" with area ≥ 2 % of the page`; `pathOps` = number of fillPath/strokePath calls counted by running the page through a custom `mupdf.Device` (TikZ/vector figures). Posts results back. Images (PNG/JPG) are opened with `Document.openDocument(buffer, mime)` the same way (1 page). |
| `lib/ingest/convert.js` | `findSoffice(config) → path | null` (config `ingest.libreOfficePath`, else `soffice` on PATH, else `C:\Program Files\LibreOffice\program\soffice.exe` / `/Applications/LibreOffice.app/Contents/MacOS/soffice`); `officeToPdf(buffer, ext) → Buffer` (temp dir, `soffice --headless --convert-to pdf --outdir <tmp> <file>`, 120 s timeout). |
| `lib/ingest/detect.js` | `detectFromFilename(name) → { type, confident }` and `DOC_TYPES`. Rules below. |
| `lib/ingest/labels.js` | `normalizeLabel(label) → { key, main, sub }` (rules below). |
| `lib/ingest/extract.js` | Job handler `ingest_document` (group `"knowledge"`). |
| `lib/ingest/exercises.js` | Job handler `pair_exercises` (group `"knowledge"`). |
| `prompts/doc_classify.js`, `prompts/slide_extract.js`, `prompts/slide_extract_text.js`, `prompts/doc_pairing.js` | Prompts below. |
| `routes/documents.js` | Phase-2A rows of A§8. |
| `public/materials.js` | Course view "Materials" panel (UI below). |
| `test/fixtures/make-pdf.js` + `test/fixtures/two-pages.pdf` | Script that writes a 2-page PDF with mupdf (page 1: title "Série 1" + text "Exercice 1: Calculer la dérivée de x^2"; page 2: "Exercice 2: ..." ) so tests don't need external files. Commit both. |
| `test/ingest.test.js`, `test/labels.test.js`, `test/documentsApi.test.js` | See Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 3 (phase "2A"): DDL below. |
| `lib/blobs.js` | Allow `application/pdf → pdf`, pptx/docx mimes → `pptx`/`docx`. `putBlob` writes from a Buffer; add `putBlobStream` only if needed for >100 MB (not required). |
| `config.js` | `ingest: { batchPages: 4, textOnlyFastPath: true, textOnlyMinChars: 200, figurePathOps: 40, renderChunk: 20, maxUploadMb: 300, libreOfficePath: "" }`. |
| `server.js` | Mount `documentsRouter`; register handlers `ingest_document`, `pair_exercises` on the runner. |
| `public/shell.js` / `index.html` / `styles.css` | Course view gets the Materials panel above the notebooks. |
| `public/strings.js` | Doc type names (FR-neutral English UI): Slides, Exercises, Solutions, Exercises + solutions, Past exam, Past exam solutions, Notes, Other; statuses; drop-zone text. |
| `package.json` | `mupdf`; new tests. |

## Schema (migration 3)
```sql
CREATE TABLE documents (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  filename TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  blob_sha TEXT NOT NULL,            -- original upload
  pdf_sha TEXT,                      -- converted PDF for office files; = blob_sha for PDFs; NULL for images
  mime TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other', type_source TEXT NOT NULL DEFAULT 'auto',   -- 'auto' | 'filename' | 'model' | 'user'
  status TEXT NOT NULL DEFAULT 'queued',   -- queued | processing | ready | failed
  page_count INTEGER NOT NULL DEFAULT 0, error TEXT, job_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX documents_course ON documents(course_id);
CREATE UNIQUE INDEX documents_course_blob ON documents(course_id, blob_sha);
CREATE TABLE doc_pages (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, page INTEGER NOT NULL,   -- 1-based
  image_sha TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  text_layer TEXT NOT NULL DEFAULT '', has_images INTEGER NOT NULL DEFAULT 0, path_ops INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (document_id, page));
CREATE TABLE slide_notes (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, page INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'content',
  text_md TEXT NOT NULL DEFAULT '', figures TEXT NOT NULL DEFAULT '[]', topics TEXT NOT NULL DEFAULT '[]',
  exercise_parts TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,             -- 'vision' | 'text' | 'text_layer_fallback'
  model TEXT, prompt_version INTEGER, created_at INTEGER NOT NULL,
  PRIMARY KEY (document_id, page));
CREATE TABLE exercises (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,        -- 'exercises' | 'past_exam' | 'exercises_with_solutions'
  label TEXT NOT NULL, label_key TEXT NOT NULL, position INTEGER NOT NULL,
  statement_md TEXT NOT NULL, pages TEXT NOT NULL DEFAULT '[]',
  solution_md TEXT, solution_document_id TEXT, solution_pages TEXT NOT NULL DEFAULT '[]',
  pair_method TEXT,                 -- 'same_doc' | 'label' | 'order' | NULL
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX exercises_course ON exercises(course_id);
```

## Document types and detection (`lib/ingest/detect.js`)
`DOC_TYPES = ["slides","exercises","solutions","exercises_with_solutions","past_exam","past_exam_solutions","notes","other"]`.

Filename rules, applied in this order to `normalize(filename)` (lowercase, accents removed, `_-.` → space):
1. `(exam|examen|midterm|final|partiel|test|quiz)` and `(solution|corrige|correction|sol|answers|loesung)` → `past_exam_solutions` (confident).
2. `(exam|examen|midterm|final|partiel)` → `past_exam` (confident).
3. `(solution|solutions|corrige|correction|sol\b|answers)` → `solutions` (confident).
4. `(serie|series|exercise|exercises|exercice|exercices|ex\d|exo|td|tp|problem set|pset|homework|hw\d|sheet|feuille)` → `exercises` (confident).
5. `(slides?|lecture|lec\d|cours|chapitre|chapter|chap|week|semaine|transparents)` → `slides` (confident).
6. `(notes|summary|resume|cheat|formulaire|formula)` → `notes` (not confident).
7. otherwise → `other` (not confident).

If not confident and the user didn't set `X-Doc-Type`, the `classify` stage asks the model (below). A user-set type (`type_source = 'user'`) is never overwritten.

## Upload flow (`routes/documents.js`)
`POST /api/courses/:id/documents`, `express.raw({ type: () => true, limit: config.ingest.maxUploadMb + "mb" })`, headers `X-Filename` (encodeURIComponent'd) and optional `X-Doc-Type`.
1. Determine kind from the extension: `.pdf`, `.png/.jpg/.jpeg`, `.pptx/.docx/.ppt/.doc/.odp/.odt`. Else 415 "This file type is not supported. Upload PDF, PNG, JPG, PPTX or DOCX."
2. Office file: if `findSoffice()` is null → 415 "To use PowerPoint or Word files, export them to PDF first (or install LibreOffice)." (checked before storing).
3. `putBlob` (dedupe). If `findByBlob(courseId, sha)` exists → 200 `{ document, jobId: null, duplicate: true }`.
4. Create the `documents` row (`type` from `X-Doc-Type` (user) or filename detection), `runner.enqueue("ingest_document", { courseId, payload: { documentId, dedupeKey: documentId } })`, store `job_id`, return 201 `{ document, jobId }`.

## Job `ingest_document` (`lib/ingest/extract.js`)
`stages: ["prepare", "render", "classify", "extract"]`, group `"knowledge"`.

**prepare** (1 task, key `prepare`): set status `processing`. Office → `officeToPdf` → `putBlob` → `pdf_sha`. PDF → `pdf_sha = blob_sha`. Image → `pdf_sha = null`. `page_count` from `inspectPdf` (images: 1). Fail → document `failed` with a readable error ("This PDF could not be opened. It may be encrypted or damaged.").

**render** (tasks `render:<from>-<to>`, chunks of `ingest.renderChunk` pages; skip pages that already have a `doc_pages` row, which makes it resumable): `renderRange` → for each page `putBlob(jpeg, "image/jpeg")` and `upsertDocPage`.

**classify** (1 task, only if `type_source` is `auto` or filename detection was not confident): `llm.callJson(doc_classify, { filename, pages: first 2 pages' text_layer (≤1500 chars each), pageCount })`, role `fast`. If the text layer is empty (scanned), send page 1's image instead (prompt supports both). Sets `type`, `type_source = 'model'`, and `title` if given.

**extract** (tasks per batch; plan below):
- Pages are split in order into **vision batches** and **text batches**. A page goes to the text path if `config.ingest.textOnlyFastPath` and `!has_images` and `path_ops < ingest.figurePathOps` and `text_layer.trim().length ≥ ingest.textOnlyMinChars`; otherwise vision.
- Consecutive vision pages are batched by `n = min(ingest.batchPages, maxImages of the vision_bulk role's first candidate)`; text pages in batches of 8. Task key: `extract:v:<from>-<to>` or `extract:t:<from>-<to>`.
- Skip pages that already have `slide_notes` with the current prompt version (resumable; re-ingest after a prompt bump only redoes missing/outdated pages).
- Vision task: `llm.callJson(slide_extract, input, { role: "vision_bulk", courseId })` with
  `input = { docType, filename, courseTitle, pages: [{ page, imageUrl: data URL of the jpeg, textLayer: ≤2500 chars }], before: { page, textLayer ≤600 } | null, after: { page, textLayer ≤600 } | null }`.
- Text task: same input without images, prompt `slide_extract_text`, role `fast`.
- Each returned page → `upsertSlideNote` with `source`, `model` (from meta), `prompt_version`.

**finish**: pages still without notes get a fallback row `{ source: "text_layer_fallback", title: first line of the text layer, text_md: text layer, kind: "content" }`. Document `status = ready` (or `failed` if every extract task failed: "The model could not read this document. Check the API keys and retry."). Then, if the course has any document of type exercises/solutions/exercises_with_solutions/past_exam/past_exam_solutions: `runner.enqueue("pair_exercises", { courseId, payload: { dedupeKey: "pair" } })`. Result `{ pages, visionPages, textPages, fallbackPages }`.

`POST /api/documents/:id/retry` (add to the router): re-enqueue `ingest_document` for a failed/partially failed document (tasks already done are skipped).

## Prompts

### `prompts/doc_classify.js` (role `fast`, feature `classify`, temperature 0, maxTokens 300, cache on)
System:
```
You classify university course files. Course material may be in French or English.
Types:
- "slides": lecture slides or a lecture handout
- "exercises": an exercise sheet / problem set without solutions
- "solutions": solutions to an exercise sheet
- "exercises_with_solutions": exercises and their solutions in the same file
- "past_exam": an exam paper without solutions
- "past_exam_solutions": an exam with its solutions or a marking scheme
- "notes": lecture notes, a summary, or a formula sheet written as prose
- "other": anything else
Return one JSON object and nothing else: {"type": one of the types above, "title": a short title for the file, in its language, at most 60 characters}
```
User: `File name: "<filename>". Pages: <pageCount>.\nText of the first pages:\n<page 1 text>\n---\n<page 2 text>` (or, if no text: `The first page is attached as an image.` + image).
Validate: `type ∈ DOC_TYPES`; title string ≤ 60 (truncate).

### `prompts/slide_extract.js` (role `vision_bulk`, feature `ingest`, temperature 0.1, maxTokens 6000, cache on)
System:
```
You turn pages of university course material into faithful, structured study notes. Each page is attached as an image, together with the text layer extracted from the PDF (it may be missing, incomplete or garbled for formulas; the image is the truth).
Course material may be in French or English, sometimes mixed. Write in the language of the page. Keep the course's notation, symbols and terminology exactly.

For every page, produce:
- "page": the page number given to you.
- "title": the page or slide title, or a short title you infer (at most 80 characters).
- "kind": one of "title" (cover or section divider with almost no content), "content" (explanations, definitions, theorems, examples), "exercise" (exercise statements), "solution" (worked solutions), "mixed" (exercise and solution together), "other" (outline, references, administrative).
- "text_md": everything the page teaches, as Markdown. Transcribe all text faithfully; do not summarize away content. Formulas in LaTeX: inline $...$, display $$...$$. Tables as Markdown tables. Keep bullet structure. Mark definitions with "**Definition.**", theorems with "**Theorem.**" (or the page's own words, e.g. "**Théorème.**").
- "figures": for each figure, plot, diagram or picture: {"description": what is drawn (axes, labels, shapes, values), "illustrates": the idea it shows}. Empty list if none. Describe figures so a student who cannot see them understands them.
- "topics": 1 to 4 short topic names this page is about (in the page's language, e.g. "dérivée en chaîne", "Bayes' theorem").
- "exercise_parts": only when the page contains exercise statements or solutions, else []. For each exercise or solution that appears on this page, in page order: {"label": the exercise label as written (e.g. "Exercice 3", "Problem 2", "Q4"), or "" if the page continues the exercise from the previous page without repeating its label, "role": "statement" or "solution", "text_md": the part of this page that belongs to it, in Markdown with LaTeX}. Sub-questions (a), b), (i)) stay inside their exercise's text.

Use the neighbouring pages' text only as context to resolve references; describe only the attached pages.
If a page is unreadable, still return it with "kind": "other" and a short note in "text_md".
Return one JSON object and nothing else: {"pages": [ ...one object per attached page, in order... ]}
```
User content: a text part
```
File: "<filename>" (type: <docType>) from the course "<courseTitle>".
Previous page (<n>) text layer, for context only: <text or "(none)">
Next page (<m>) text layer, for context only: <text or "(none)">
Attached pages: <p1>, <p2>, ...
Page <p1> text layer: <text or "(empty)">
...
```
followed by the images in page order.
Validate: `pages` is an array with exactly the requested page numbers (any order, sort it); each `title` string, `kind` in the enum (else "content"), `text_md` string (may be empty only if kind ∈ title/other), `figures` array of `{description, illustrates}` strings (drop invalid), `topics` array of ≤4 strings ≤60 chars, `exercise_parts` array of `{label: string, role ∈ statement|solution, text_md: string}` (drop invalid). Missing page → error "page N missing".

### `prompts/slide_extract_text.js` (role `fast`, feature `ingest`, temperature 0.1, maxTokens 6000, cache on)
Same system text as `slide_extract` with the first paragraph replaced by:
```
You turn pages of university course material into faithful, structured study notes. You get the text layer extracted from each PDF page (no image). Formulas in the text layer are often garbled (missing symbols, broken fractions, Unicode math): reconstruct them into correct LaTeX from context. These pages have no figures, so "figures" is always [].
```
User content: same text part, no images. Same validation.

### `prompts/doc_pairing.js` (role `reasoning`, feature `pairing`, temperature 0, maxTokens 1500, cache on)
System:
```
You match exercise files with the files that contain their solutions, inside one university course. Course material may be in French or English.
You get a list of files with their type, file name, title, and the exercise labels found in them.
Match each file of type "exercises" with at most one file of type "solutions", and each "past_exam" with at most one "past_exam_solutions". Use numbers in names (Série 3 ↔ Corrigé 3, Week 5 ↔ Solutions week 5, Exam 2022 ↔ Exam 2022 solutions), titles and matching exercise labels. Only match when you are fairly sure.
Return one JSON object and nothing else: {"pairs": [{"statementDocId": "...", "solutionDocId": "...", "confidence": 0.0 to 1.0}]}
```
User: JSON list `[{ id, type, filename, title, labels: ["Exercice 1", ...] }]` (labels ≤ 30 per file).
Validate: ids exist with compatible types; each doc used at most once (keep the highest confidence); drop confidence < 0.5.

## Labels (`lib/ingest/labels.js`)
`normalizeLabel(label)`: lowercase; remove accents; trim punctuation; replace leading words `exercice|exercise|exercises|ex|exo|probleme|problem|prob|question|q|aufgabe|task|partie|part` → `ex`; extract the first integer as `main` and a following letter or roman numeral / `(a)` / `a)` as `sub`; `key = main ? "ex " + main : "ex ?" + slug`. Examples: "Exercice 3 b)" → `{key:"ex 3", main:3, sub:"b"}`; "Problem 12" → "ex 12"; "Q4" → "ex 4"; "Bonus" → "ex ?bonus".

## Job `pair_exercises` (`lib/ingest/exercises.js`)
`stages: ["segment", "pair"]`, group `"knowledge"`.

**segment** (one task per ready document whose type is exercises, solutions, exercises_with_solutions, past_exam or past_exam_solutions): walk `slide_notes` in page order and collect `exercise_parts`. An empty label continues the previous exercise of the same role. Group by `(role, normalizeLabel(label).key)` in first-seen order; concatenate `text_md` with "\n\n"; record pages. Then:
- statement docs (exercises, past_exam): one `exercises` row per statement group (`source_type` = doc type, `position` = order).
- exercises_with_solutions: one row per statement group; the solution group with the same key fills `solution_md`/`solution_pages`, `pair_method = 'same_doc'`, `solution_document_id` = same doc.
- solution docs: stored in the task result only (`{ docId, groups: [{key, label, text_md, pages}] }`), not as rows.
`replaceExercises(documentId, rows)` replaces previous rows of that document.

**pair** (one task): call `doc_pairing` with all statement and solution docs. For each pair: match the statement doc's exercises to the solution groups by `key` (`pair_method = 'label'`). If no key matched at all and both sides have the same number of groups, match in order (`'order'`). Unmatched exercises keep `solution_md = NULL`. If there are no solution docs, skip the model call.

Re-run triggers: after any `ingest_document` finishes (dedupe), after a type change via PATCH (re-enqueue `ingest_document`'s classify+extract is **not** needed; only enqueue `pair_exercises`), after a document delete.

## Endpoints (routes/documents.js)
- `POST /api/courses/:id/documents` (above).
- `GET /api/courses/:id/documents` → `{ documents: [{ id, filename, title, type, typeSource, status, pageCount, error, job: { status, stage, done, failed, total } | null }] }`.
- `PATCH /api/documents/:id` `{ type?, title? }` (type sets `type_source = 'user'`; enqueues `pair_exercises`).
- `DELETE /api/documents/:id` (enqueue `pair_exercises`).
- `POST /api/documents/:id/retry`.
- `GET /api/documents/:id/pages/:n` → `{ page, imageUrl: "/files/<sha>", width, height, notes: { title, kind, textMd, figures, topics } | null }`.
- `GET /api/courses/:id/exercises` → `{ exercises: [{ id, documentId, label, sourceType, hasSolution, pages }] }`.

## UI (`public/materials.js`, in the course view)
- A drop zone ("Drop slides, exercise sheets, solutions, past exams or notes here", plus a "Choose files" button with `multiple`). Files upload one after another with `fetch(…, { body: file, headers: { "X-Filename": encodeURIComponent(file.name) } })`.
- A list of documents: filename, a type `<select>` (PATCH on change), a status line ("Reading pages 120/480", "Ready, 480 pages", "Failed: …" + Retry button), and a delete button (inline confirm).
- While any job is active: poll `GET /api/courses/:id/documents` every 2 s; stop when nothing is queued or processing.
- Progress text per stage: prepare "Preparing…", render "Rendering pages d/t", classify "Detecting type…", extract "Reading pages d/t".

## Tests
- `test/labels.test.js`: `normalizeLabel` examples above plus "Exercise 3(a)", "EXERCICE 10", "Q 4.2" (→ main 4, sub "2"); `detectFromFilename` for ~12 FR/EN names covering every rule (e.g. "Serie_03_corrige.pdf" → solutions, "Examen final 2022.pdf" → past_exam, "Exam_2022_solutions.pdf" → past_exam_solutions, "Lecture05_Bayes.pdf" → slides, "cheatsheet.pdf" → notes, not confident).
- `test/ingest.test.js` (temp storage, mocked fetch, real mupdf on `two-pages.pdf`):
  - `inspectPdf` → 2 pages; `renderRange` returns 2 JPEGs with width ≤ 1600 and text containing "Exercice 1".
  - Full `ingest_document` job with mocked model replies (`slide_extract_text` or `slide_extract` depending on the fast path; assert the routing with a page fixture forced to `has_images`): `doc_pages` has 2 rows, `slide_notes` 2 rows, document `ready`.
  - Resumability: run prepare+render, recreate the runner, drain: no duplicate pages, render not re-called (count worker calls).
  - Validation: model omits page 2 → retry → still missing → task retried by the runner → after 3 failures page 2 gets a `text_layer_fallback` note.
  - Classification: filename "scan.pdf" + mocked classify reply `{type:"exercises"}` sets type and `type_source = 'model'`; `X-Doc-Type` user type is kept.
  - `pair_exercises`: an exercises doc with parts "Exercice 1", "" (continuation), "Exercice 2" and a solutions doc with "Exercice 1", "Exercice 2" + mocked pairing → 2 exercises with solutions, `pair_method = 'label'`; the order fallback case; the same-doc case.
- `test/documentsApi.test.js`: upload PDF → 201 with jobId; same file again → `duplicate: true`; unsupported extension → 415; office file without soffice (inject `findSoffice` returning null via deps) → 415 with the export message; PATCH type → `typeSource: "user"`; GET page returns an image URL that serves `image/jpeg`.

## CLAUDE.md updates
- §2: mupdf + licence note.
- §3: `lib/documents.js`, `lib/ingest/*`, `routes/documents.js`, `public/materials.js`, new prompts, fixtures.
- §4: new subsection "Course ingestion" (upload, job stages, fast path, pairing, data tables).
- §5: `ingest` config.
- §6: new tests and the fixture script.
- §7: decision "knowledge is extracted once at upload time; per-page notes are the base layer".

## Done when
- `npm test` passes.
- The user uploads a real course (several PDFs including slides, an exercise sheet + its solutions, a past exam): types are detected sensibly; progress is visible; every page has notes; exercises are paired. Stopping the server mid-ingestion and restarting resumes without redoing finished pages. A 1000-page course completes (time depends on the model's rate limits; the job waits instead of failing when keys are rate-limited).

## Session policy
**CONTINUE** into Phase 2B. It reads the same tables (`slide_notes`, `exercises`, `documents`) and extends the same job group and UI panel; clearing would force re-reading this code.

## Deviations
- mupdf API names matched the spec (`Document.openDocument`, `page.getBounds`, `toPixmap`, `asJPEG`, `toStructuredText("preserve-images")`, `asText`, `asJSON`, `new Device({fillPath, strokePath})` + `page.runPageContents`). Worker messages use `op: "inspect" | "render"`.
- `inspectPdf(buffer, mime)` and `renderRange(buffer, from, to, opts, mime)` take a mime so PNG/JPG uploads open as one-page documents.
- The handlers are factories (`createIngestHandler({config, getRunner, pdf, convert})`, `createPairHandler()`) so tests can inject a counting/forged PDF module; `createApp` accepts `ingestDeps` (`{pdf, convert}`) for that. The documents router takes an injectable `findSoffice`.
- `.ppt/.odp` are stored with the pptx mime and `.doc/.odt` with the docx mime (the blob table has no other office types); LibreOffice detects the format from content.
- `POST /api/blobs` keeps accepting images only (new `IMAGE_MIMES` export in `lib/blobs.js`); documents go through their own route. Added `readBlob` to `lib/blobs.js`.
- `GET /api/courses/:id/documents` also returns `pagesDone` (pages rendered or read so far) so the UI can show "Reading pages d/t"; task counts are batches, not pages.
- `prepare` catches unreadable-file errors itself (document `failed` with the readable message, no retries) and the later stages then plan nothing.
- Resumed extraction batches are rebuilt from the pages that still lack a current note, so batch boundaries can differ from the first run.
- Extra file `prompts/slideExtractShared.js` (spec text, user text and validation shared by both slide prompts; bump both prompt versions when it changes). `doc_pairing`, `doc_classify` and the slide prompts keep their `validate` in their own module (no code-heavy sanitizer needed).
