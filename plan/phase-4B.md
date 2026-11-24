# Phase 4B: Taking a mock exam on a page and grading it

Read with: `plan/architecture.md` (§4 page doc, §6 LLM layer, §7 jobs, §12 contracts). Continues from Phase 4A in the same session.

## Goal
The student takes a generated exam on a canvas page. Each question is printed in a fixed block followed by a handwriting zone, with an optional timer. On submit, each answer is read (the "Read as" mechanism) and graded against the solution and marking scheme with partial credit. Results show per question and per topic, and weak topics are stored in `topic_mastery` (used by the tutor now, and by Phases 5–6 later).

Whole-answer reading only; positioned annotations are Phase 7.

## Prerequisites
Phase 4A (exams, questions, `public/latex.js`), Phase 3 (pages with `kind`, grounding), Phase 1 (`validatePageDoc`).

## Files

### Create
| File | Content |
|---|---|
| `lib/exams/attempts.js` | `createAttempt(deps, examId, { timed })` (creates the attempt + an exam page, below), `getAttempt(db, id)` (with answers), `submitAttempt(deps, attemptId, answers)`, `finishGrading(...)`. |
| `lib/exams/grade.js` | Job handler `exam_grade` (group `"grading"`). |
| `lib/mastery.js` | `updateMastery(db, courseId, topicId, topicName, score, { alpha = 0.3 })`, `listMastery(db, courseId)`, `weakTopics(db, courseId, { limit = 5, minEvidence = 1 })` (score < 0.6 sorted ascending). |
| `prompts/exam_read.js`, `prompts/exam_grade.js` | Prompts below. |
| `public/examPage.js` | Exam page controller: lays out questions on first open, answer zones, "More space" buttons, timer, Submit, results overlay. |
| `public/attempt.js` | Results view `#/a/<attemptId>`. |
| `test/grading.test.js`, `test/mastery.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 7 (phase "4B"): tables below. |
| `lib/courses.js` | `validatePageDoc(doc, { kind })`: for `kind === "exam"` also accept the top-level `exam` object (shape below). `findOrCreateNotebook(db, courseId, title)`. |
| `lib/grounding.js` | Append `"Weak topics of this student (from mock exams): <names>"` to `mapText` when `weakTopics` is non-empty (no prompt text change). |
| `routes/exams.js` | 4B endpoints. `POST /api/attempts/:id/submit` uses `express.json({ limit: "40mb" })`. |
| `server.js` | Register `exam_grade`. |
| `public/render.js` | `layoutQuestion(ctx, { label, points, statementMd, subparts }, width) → { w, h, ops }`: printed (not handwritten) text in `FONTS.ui` at 17 px, `latexToPlain` then `parseMath` for powers/indices, label + "(n pts)" in bold on the first line, subparts each on a new paragraph with their points. A light grey card background op. No write-on timing (ops without `t0`). |
| `public/canvas.js` | `addFixedItem(item)` (pushes a pre-laid item without placement or animation); `shiftBelow(y, dy)` (moves items, images and strokes whose top is ≥ y by dy; one undo entry `{type: "shift"}`); `strokesInBand(y0, y1)` (pen strokes whose vertical center is in the band). Exam items (`kind: "question"`) cannot be erased, moved or cleared ("Clear page" is disabled on exam pages). |
| `public/app.js` / `pageView.js` | When `page.kind === "exam"`: hand control to `examPage`; hide the mode switch; disable the composer while the attempt is `in_progress` (placeholder "The tutor is off during the exam."); re-enable it (Ask mode) once the attempt is graded. |
| `public/exams.js` | Enable "Take this exam" (asks "Timed?" with two buttons) → `POST /api/exams/:id/attempts` → navigate to `#/p/<pageId>`. The exam list shows past attempts with scores. |
| `public/courseMap.js` | Topics show a mastery dot (red < 0.4, orange < 0.7, green) when known; a "Weak topics" list at the top. |
| `public/strings.js`, `index.html`, `styles.css` | Strings, overlay styles, results view. |
| `package.json` | Tests. |

## Schema (migration 7)
```sql
CREATE TABLE exam_attempts (id TEXT PRIMARY KEY, exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  status TEXT NOT NULL,                       -- in_progress | grading | graded | failed
  timed INTEGER NOT NULL DEFAULT 0, minutes INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL, submitted_at INTEGER, graded_at INTEGER,
  score REAL, max_score REAL, job_id TEXT);
CREATE TABLE attempt_answers (id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL, ink_shas TEXT NOT NULL DEFAULT '[]', reading TEXT, awarded REAL, max_points REAL NOT NULL,
  criteria TEXT NOT NULL DEFAULT '[]', feedback TEXT, mistakes TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',     -- pending | graded | blank | failed
  UNIQUE(attempt_id, question_id));
CREATE TABLE topic_mastery (course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, topic_id TEXT NOT NULL,
  topic_name TEXT NOT NULL, score REAL NOT NULL, evidence INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (course_id, topic_id));
```

## Exam page document
`createAttempt` creates a page in the notebook titled "Exams" ("Examens" when the profile language is fr) via `findOrCreateNotebook`, with `kind = 'exam'`, `title = exam title`, and doc:
```js
{ v: 1, strokes: [], images: [], items: [],
  exam: { attemptId, examId, laidOut: false, zones: [] } }   // zones: [{ questionId, y0, y1 }]
```
On first open (`laidOut === false`), `examPage` fetches `GET /api/exams/:id` (no solutions) and lays out top to bottom from y = 90:
- a header item (exam title, instructions, total points, duration);
- for each question: `layoutQuestion` at x = 48 with width `min(docWidth − 96, 900)` → `addFixedItem({ kind: "question", content: { questionId, label, points } })`; then an answer zone below it with height `clamp(question.minutes * 22, 260, 900)` px, drawn as a faint dashed rectangle (a page-level render op of the exam page, not an item); a gap of 40 px.
It then sets `laidOut = true` and saves. Zones are stored in doc coordinates.
- "More space" (DOM overlay button at a zone's bottom right): `shiftBelow(zone.y1, 300)`, `zone.y1 += 300`, later zones shift by 300, save.
- Timer (if timed): overlay at the top right counting down from `attempt.minutes` from `started_at` (server time from the attempt). At 0: banner "Time is up. Submit when you're ready."; writing stays possible (no auto-submit).
- Submit button (overlay, bottom of the last zone and in the breadcrumb): asks for inline confirmation if some zones are empty ("2 questions have no answer. Submit anyway?").

## Submission and grading
Client: for each zone, `strokes = board.strokesInBand(y0, y1)`. Empty → `{ questionId, inkImages: [] }`. Otherwise split the strokes' union bounds into vertical slices of ≤ 1200 doc px (strokes assigned to the slice containing their center) and render each with `renderInkCrop(slice, 1400)`. POST `{ answers: [{ questionId, inkImages }] }`.

Server `submitAttempt`:
- reject if status ≠ `in_progress` (409);
- store each image as a blob (decode the data URL; `putBlob`);
- upsert `attempt_answers` (`status` `blank` when there are no images: awarded 0, feedback "No answer.");
- set status `grading`, `submitted_at`;
- enqueue `exam_grade` (`dedupeKey: attemptId`).

### Job `exam_grade`, group `"grading"`, `stages: ["grade"]`
One task per non-blank answer:
1. **Read**: `llm.callJson(exam_read, { question, images }, { role: "tutor", feature: "exam_grade" })` → `reading`.
2. **Grade**: `llm.callJson(exam_grade, { question (statement, subparts, solution, finalAnswers, markingScheme), reading, language }, { role: "reasoning", temperature: 0, feature: "exam_grade" })`.
3. Clamp each criterion's points to [0, max]; `awarded = Σ`; store.

**finish**:
- `score = Σ awarded`, `max_score = Σ points`, status `graded`;
- for each question with a `topic_id`: `updateMastery(courseId, topicId, topicName, awarded / points)`.

If every task failed → `failed` with "Grading failed. Check the API keys and press Retry." (`POST /api/attempts/:id/retry` re-enqueues).

## Prompts

### `prompts/exam_read.js` (role `tutor`, feature `exam_grade`, temperature 0, maxTokens 2000, cache on)
System:
```
You transcribe a student's handwritten exam answer, dark ink on white, possibly split over several images in reading order. Course material may be in French or English.
Transcribe exactly what is written, line by line, including mistakes and crossed-out parts (mark crossed-out text as ~~text~~). Math as plain text or LaTeX ($...$). Do not solve, correct or complete anything. Write [?] for unreadable parts.
Return one JSON object and nothing else: {"reading": "the transcription, with line breaks"}
```
User: `Question <label>: <statement plain text ≤ 1500 chars>` (context only, to help read notation) + `The answer is in <n> image(s).` + images.

### `prompts/exam_grade.js` (role `reasoning`, feature `exam_grade`, temperature 0, maxTokens 2500, cache on)
System:
```
You grade a student's answer to a university exam question fairly, like an experienced teaching assistant, using the marking scheme. Write feedback in {language}.
Rules:
- Award points criterion by criterion. Give partial credit for correct method with a computational slip, and follow-through credit when a later step correctly uses an earlier wrong result.
- Accept any correct method, not only the model solution's, and equivalent forms of the answer.
- Do not award points for things that are not written. The transcription may contain [?] for unreadable parts: do not penalize what may be a reading problem; mention it instead.
- Feedback: 2 to 4 sentences to the student: what was right, the main mistake, and what to review.
- List the concrete mistakes, each with the topic it reveals a gap in.
Return one JSON object and nothing else:
{"criteria": [{"part": "a)", "criterion": "text from the marking scheme", "max": n, "awarded": n, "comment": "short"}], "feedback": "...", "mistakes": [{"description": "...", "topic": "..."}], "readingIssues": "unclear parts of the transcription, or \"\""}
```
User: question (statement + subparts with points), model solution, final answers, marking scheme, then `Student's answer (transcribed from handwriting):\n<reading>`.
Validate: one entry per marking-scheme criterion (match by part + order); `awarded` numeric within [0, max] (clamped); feedback non-empty.

## Endpoints
- `POST /api/exams/:id/attempts` `{ timed: bool }` → `{ attemptId, pageId }`.
- `POST /api/attempts/:id/submit` `{ answers }` → `{ jobId }`.
- `POST /api/attempts/:id/retry` → `{ jobId }`.
- `GET /api/attempts/:id` → `{ attempt, exam: { title }, answers: [{ questionId, label, topicName, points, awarded, reading, criteria, feedback, mistakes, status }], byTopic: [{ topicId, topicName, awarded, points }] }`.
- `GET /api/courses/:id/mastery` → `{ topics: [{ topicId, topicName, score, evidence }] }`.

## Results UI
- On the exam page after grading: a DOM overlay card under each zone: "7 / 10", feedback, "Read as: …" (collapsed), criteria table (collapsed). A banner at the top: "Score 41 / 60. See results". While grading: "Grading… 3/5".
- `#/a/<attemptId>`: total, per-question list, by-topic bars, weak topics with a "Practice this topic" button (creates a one-topic exam via 4A) and, from Phase 6, "Make flashcards".

## Tests
- `test/mastery.test.js`: first evidence sets the score; EWMA update with alpha 0.3; `weakTopics` ordering and threshold.
- `test/grading.test.js` (temp storage, seeded exam with 2 questions, mocked fetch by prompt id):
  - `createAttempt` creates the "Exams" notebook once and an exam page with `kind = 'exam'` and the `exam` doc key; `validatePageDoc` accepts `exam` only for exam pages.
  - Submit: blank answer → `blank`, 0 points, no model call; non-blank → read + grade calls; awarded clamped to max; total score and status `graded`; mastery updated per topic.
  - Submit twice → 409.
  - All tasks failing → attempt `failed`; retry works.
  - `GET /api/attempts/:id` `byTopic` sums.
- `test/server.test.js` (or grounding test): weak topics appear in the tutor prompt's map text.

## CLAUDE.md updates
- §1: taking and grading exams; weak topics.
- §3: new files.
- §4: "Mock exams" subsection extended (attempts, exam pages, zones, grading two-step read+grade, mastery). Page doc `exam` key in §4.6.
- §6: tests.
- §7: decisions "the tutor is off during an exam attempt"; "grading = transcription (tutor role) then text grading (reasoning role)".

## Done when
- `npm test` passes.
- On the user's course: generate → take (timed) → write answers by hand → submit → see graded results with partial credit and feedback; weak topics appear in the course view; after grading, the tutor can be asked about mistakes on the same page.

## Session policy
**CLEAR** after this phase. Phase 5 is a new tutor mode.

## Deviations
- `validatePageDoc(doc, storage, { kind })` takes the kind as a third argument (the second stays `storage`); the PUT route looks the page's kind up.
- A newly created "Exams" notebook comes with one empty page, which is reused for the first attempt instead of leaving an empty page behind.
- Result cards are placed in the top-right corner of each answer zone (no extra space is opened under the zone).
- `createGradeHandler({ maxAttempts })` receives the retry limit from config because the job context does not expose it; an answer is marked `failed` only after its last attempt.
- A grading job where every answer failed is failed by the job runner without calling `finish`; `getAttempt` notices the failed job and reports the attempt as `failed`.
- The exam page frontend (layout, zones, timer, results cards) is verified only by syntax checks and the server tests; it needs manual testing.
