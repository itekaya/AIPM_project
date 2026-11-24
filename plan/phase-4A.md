# Phase 4A: Mock exam generator with verification (hard)

Read with: `plan/architecture.md` (§5 roles, §6 LLM layer, §7 jobs, §12 contracts).

## Goal
Generate mock exams that feel like the course's real exams:
- **Content** comes from the course knowledge.
- **Style** comes from past exams, exercises and solutions.
- **Profile**: the exam's style is inferred once.
- **Generation**: each question is generated from retrieved content with real exercises as exemplars.
- **Verification**: each question is solved independently 3 times; it is repaired, regenerated or dropped when the answers disagree.
- **Duplicate check**: near-duplicates of existing exercises are rejected.
- **Assembly**: questions are assembled to a time and points budget.

Exams are stored so they can be previewed and (Phase 4B) taken.

## Prerequisites
Phases 1–2B (exercises with knowledge and topics, course map with weights, `retrieve`, chunks). Phase 3 is not required by this phase's code.

## Files

### Create
| File | Content |
|---|---|
| `lib/exams/repo.js` | `getProfile`, `saveProfile`, `createExam`, `getExam(db, id, { withSolutions })`, `listExams(db, courseId)`, `deleteExam`, `saveQuestion`, `setExamStatus`. |
| `lib/exams/profile.js` | `buildProfile(ctx, courseId)`, `profileSourceHash(db, courseId)`, `defaultProfile(language)`. |
| `lib/exams/slots.js` | `planSlots({ profile, map, preset, topicId, difficulty, minutes, seed }) → [slot]` (pure; algorithm below). |
| `lib/exams/generate.js` | `produceQuestion(ctx, { exam, slot, profile, courseId }) → question | { dropped, reason }` (generate → duplicate check → verify → repair loop). |
| `lib/exams/verify.js` | `verifyQuestion(ctx, question, context) → { status: "ok"|"repair"|"reject", reason, solves, judge }`. |
| `lib/exams/similarity.js` | `jaccard(tokensA, tokensB)`, `findNearDuplicate(deps, courseId, text) → { exerciseId, label, score } | null`. |
| `lib/exams/job.js` | Job handlers `exam_generate` (group `"exams"`). |
| `routes/exams.js` | 4A rows of A§8. |
| `public/latex.js` | `latexToPlain(s)`: readable plain text from LaTeX, used by `markdown.js` (DOM) now and by `render.js` (canvas) in 4B. Rules below. |
| `public/exams.js` | Course view "Exams" panel + exam preview view `#/e/<examId>`. |
| `prompts/exam_profile.js`, `prompts/exam_generate.js`, `prompts/exam_solve.js`, `prompts/exam_judge.js`, `prompts/exam_repair.js` | Prompts below. |
| `test/exams.test.js`, `test/slots.test.js`, `test/latex.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 6 (phase "4A"): tables below. |
| `public/markdown.js` | Apply `latexToPlain` inside `$...$` / `$$...$$` (display math on its own centered line). |
| `server.js` | Mount `examsRouter`; register `exam_generate`. |
| `public/shell.js`, `index.html`, `styles.css`, `strings.js` | Exams panel, `#/e/<id>` route, strings. |
| `config.js` | `exams: { solves: 3, maxRegenerations: 2, duplicateJaccard: 0.6, duplicateCosine: 0.92 }`. |
| `package.json` | Tests. |

## Schema (migration 6)
```sql
CREATE TABLE exam_profiles (course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  profile TEXT NOT NULL, source_hash TEXT NOT NULL, prompt_version INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE exams (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL, preset TEXT NOT NULL, options TEXT NOT NULL, slots TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,                -- generating | ready | failed
  job_id TEXT, total_points REAL NOT NULL DEFAULT 0, minutes INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE exam_questions (id TEXT PRIMARY KEY, exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, slot TEXT NOT NULL, topic_id TEXT, topic_name TEXT NOT NULL DEFAULT '',
  points REAL NOT NULL, minutes INTEGER NOT NULL, type TEXT NOT NULL, difficulty INTEGER NOT NULL,
  statement_md TEXT NOT NULL, subparts TEXT NOT NULL DEFAULT '[]', solution_md TEXT NOT NULL,
  final_answers TEXT NOT NULL DEFAULT '[]', marking_scheme TEXT NOT NULL DEFAULT '[]',
  verification TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL);
CREATE INDEX exam_questions_exam ON exam_questions(exam_id, position);
```

## Data shapes
**Profile**
```js
{ basis: "past_exams" | "exercises" | "default", language: "fr" | "en",
  durationMinutes: 180, totalPoints: 60, questionCount: { min: 4, max: 6 },
  structure: [ { label: "Exercice 1", topicHint: "...", type: "computation", points: 12, subparts: 3, difficulty: 3, minutes: 35 } ],
  typeMix: { computation: 0.6, proof: 0.2, conceptual: 0.1, multiple_choice: 0, application: 0.1, other: 0 },   // sums to 1
  difficultyMean: 3.2, subpartsTypical: 3,
  pointScheme: "points per sub-question shown in brackets, e.g. (4 pts)",
  tone: "formal French, imperative ('Calculer', 'Montrer que'), short context sentences",
  formatting: "numbered exercises, lettered sub-questions a), b), given data listed first",
  instructions: "Durée 3h. Documents non autorisés. Justifiez vos réponses.",
  allowedMaterial: "one handwritten A4 sheet" | null }
```
`defaultProfile(language)`: basis "default", 120 min, 40 points, 4–5 questions, typeMix computation 0.6 / conceptual 0.2 / proof 0.2, difficulty 3, subparts 2, neutral tone and formatting in that language.

**Slot**
`{ index, label, topicId, topicName, type, difficulty, points, minutes, subparts }`

**Question (stored)**
```js
{ statementMd, subparts: [{ label: "a)", statementMd, points }],
  solutionMd, finalAnswers: [{ part: "a)", answer: "..." }],
  markingScheme: [{ part: "a)", criterion: "correct derivative", points: 2 }],
  verification: { status, solves: [...], judge: {...}, repaired: bool, duplicateOf: null | { exerciseId, score } } }
```

## Profile (`lib/exams/profile.js`)
- `profileSourceHash` = sha256 of the ids and `updated_at` of past_exam exercises + the course map version.
- `buildProfile`:
  - If there are no past_exam exercises and fewer than 5 exercises → `defaultProfile(course language or detected from notes)`, no model call.
  - Otherwise call `exam_profile` (role `reasoning`) with:
    - up to 3 past exams (per exam document: exercises in order with statement ≤ 2500 chars, solution ≤ 1500 chars, knowledge points/minutes),
    - computed stats (type mix and mean difficulty from `exercises.knowledge`, per source type),
    - topic list with weights.
  - Validate: numbers clamped (duration 10–300, points 5–200, questionCount 1–12, min ≤ max), typeMix renormalized to 1, structure ≤ 12 entries.
  - `basis` = "past_exams" if any, else "exercises".

### `prompts/exam_profile.js` (role `reasoning`, feature `exam_profile`, temperature 0.1, maxTokens 3000, cache on)
System:
```
You analyse a university course's past exams and exercises to describe what its exams look like, so that realistic mock exams can be written. Course material may be in French or English.
Describe the typical exam precisely:
- durationMinutes and totalPoints (from the papers if stated; otherwise estimate),
- questionCount: the usual minimum and maximum number of top-level questions/exercises,
- structure: a typical exam as an ordered list of top-level questions with: label as written (e.g. "Exercice 1"), topicHint (what it is usually about), type (computation, proof, conceptual, multiple_choice, application, other), points, subparts (number of sub-questions), difficulty (1-5), minutes,
- typeMix: the share of each type (numbers that sum to 1),
- difficultyMean (1-5) and subpartsTypical,
- pointScheme: how points are shown and split,
- tone: how statements are worded (language, register, typical verbs),
- formatting: how statements are laid out (numbering, data given first, figures, "justify your answers"),
- instructions: the usual instructions on the cover, in the exam's language,
- allowedMaterial: what is allowed, or null if unknown,
- language: "fr" or "en", the exam language.
If there are no past exams, infer from the exercises and say so implicitly by giving typical university values.
Return one JSON object and nothing else with exactly these keys: durationMinutes, totalPoints, questionCount {min, max}, structure, typeMix, difficultyMean, subpartsTypical, pointScheme, tone, formatting, instructions, allowedMaterial, language.
```
User: `Course: "<title>"`, `Topics (weight): ...`, `Exercise statistics: ...`, then each past exam: `=== Past exam: "<doc title>"` + its exercises.

## Slot planning (`lib/exams/slots.js`, pure, seeded RNG = `rng(seed)` mulberry32 from the exam id hash)
Inputs: `preset ∈ "full" | "topic" | "quiz"`, `topicId` (for "topic"), `difficulty ∈ "easier" | "exam" | "harder"`, `minutes` (optional override).
1. Question count and budget:
   - full: `count = round((min+max)/2)`, `budgetMin = minutes ?? durationMinutes`, `budgetPts = totalPoints`; if `minutes` is given, `count = clamp(round(count * minutes / durationMinutes), 1, 12)`.
   - topic: `count = 3`, `budgetMin = minutes ?? 45`, `budgetPts = 30`.
   - quiz: `count = 4`, `budgetMin = minutes ?? 15`, `budgetPts = 20`, all `subparts = 1`, types restricted to conceptual/computation/multiple_choice (renormalized).
2. Topics: full → weighted sampling **without replacement** by topic weight (if count > topics, allow repeats after all are used); topic → that topic for every slot; quiz → weighted sampling. Then order slots so prerequisites come before dependents when both are present, otherwise by the profile's structure order of topicHints (best effort: keep sampled order).
3. Type per slot: weighted sample from `typeMix` (for full exams, if `structure` has ≥ count entries, use `structure[i].type` instead).
4. Difficulty: base `round(difficultyMean)` (or `structure[i].difficulty`), shifted −1 for easier, +1 for harder, clamped 1–5; quizzes −1.
5. Points: proportional to `structure[i].points` when available, else equal; scaled to `budgetPts`, rounded to 0.5, with the remainder added to the last slot. Minutes: same with `budgetMin`, rounded to whole minutes.
6. Subparts: `structure[i].subparts ?? subpartsTypical`, clamped 1–5 (quiz: 1).
7. Label: `structure[i].label`-style numbering in the exam language ("Exercice <n>" / "Question <n>"; quiz "Q<n>").

## Question production (`lib/exams/generate.js`)
```
produceQuestion(ctx, { exam, slot, profile, courseId }):
  material = retrieve(deps, courseId, { query: slot.topicName + " " + topicSummary, k: 6, levels: ["lecture","slide"], topicIds: [slot.topicId] })
             (if < 3 results, retry without topicIds)
  exemplars = pick 2 exercises: same topic_id, prefer source_type past_exam, prefer the same knowledge.type, with solution; else any 2 past_exam/exercises with solutions (random by seed)
  avoid = up to 8 existing exercises of the topic: label + first 200 chars of statement
  differFrom = []
  for attempt in 1..(1 + config.exams.maxRegenerations):
     q = llm.callJson(exam_generate, { profile, slot, material, exemplars, avoid, differFrom },
                      { role: "reasoning", temperature: 0.8, cacheKeyExtra: exam.id + ":" + slot.index + ":" + attempt })
     normalize points: scale subparts' points and marking scheme points to slot.points (round 0.5)
     dup = findNearDuplicate(deps, courseId, q.statementMd + subparts text)
     if dup: differFrom.push(statement of dup exercise); record; continue
     v = verifyQuestion(ctx, q, material)
     if v.status == "ok": return { ...q, verification: v }
     if v.status == "repair":
        r = llm.callJson(exam_repair, { question: q, verification: v, material, profile }, { role: "reasoning", temperature: 0.2, cacheKeyExtra: ... })
        v2 = verifyQuestion(ctx, r, material)
        if v2.status == "ok": return { ...r, verification: { ...v2, repaired: true } }
     differFrom.push(q.statementMd)   // regenerate something different
  return { dropped: true, reason: last verification reason or "duplicate" }
```

### `findNearDuplicate`
Candidates: `retrieve(..., { query: text, k: 5, levels: ["exercise"] })`. For each: `jaccard(tokenize(text), tokenize(chunk.text))`. Duplicate if `jaccard ≥ config.exams.duplicateJaccard`, or (when both have embeddings available) `cosine ≥ config.exams.duplicateCosine` (embed the generated text with `llm.embed`).

### `verifyQuestion`
1. `n = config.exams.solves` (3) independent calls to `exam_solve` (role `reasoning`, temperature 0.7, `cacheKeyExtra: "solve:" + i + ":" + sha(statement)`), each sees the statement + subparts + material, **never** the reference solution.
2. One `exam_judge` call (role `fast`, temperature 0) with the reference `finalAnswers` and the solvers' answers.
3. Decision (in code, from the judge's per-part output):
   - **ok**: for every part, `agreeWithReference ≥ 2` and fewer than 2 solvers flagged `illPosed`.
   - **repair**: some part has a majority (≥ 2) of solvers agreeing with **each other** but not with the reference, **or** exactly one solver flagged illPosed with a concrete reason, **or** the judge says the reference is wrong.
   - **reject**: otherwise (no majority, or ≥ 2 illPosed).
   - Parts without a single final answer (proofs, explanations): the judge marks them `"checkable": false`. They count as ok unless ≥ 2 solvers flag the part illPosed.

### `prompts/exam_generate.js` (role `reasoning`, feature `exam_generate`, temperature 0.8, maxTokens 4000, cache on with cacheKeyExtra)
System:
```
You write exam questions for a university course, in the style of the course's real exams. Write in {language: French/English} and use exactly the course's notation, terminology and conventions from the material given.
Requirements:
- The question tests the given topic at the given difficulty (1 = direct application, 5 = hard multi-step problem) and type, and is solvable in the given time by a well-prepared student with only what the course teaches.
- Match the exam style: tone "{tone}", formatting "{formatting}", point scheme "{pointScheme}".
- It must be well-posed: all data given, a unique answer where an answer is expected, realistic numbers that give clean results when the course's exams do.
- It must be new: do not copy or lightly reword the example exercises or the listed existing exercises; change the setting, the numbers and what is asked.
- Write a complete model solution with all steps a grader expects, the final answers per sub-question, and a marking scheme that splits the points into concrete criteria.
- Math in LaTeX: $...$ inline, $$...$$ display.
Return one JSON object and nothing else:
{"statementMd": "context and common data of the question", "subparts": [{"label": "a)", "statementMd": "...", "points": n}], "solutionMd": "full worked solution", "finalAnswers": [{"part": "a)", "answer": "short final answer, or \"(proof)\" / \"(explanation)\" when there is none"}], "markingScheme": [{"part": "a)", "criterion": "...", "points": n}], "estimatedMinutes": n}
```
User:
```
Topic: <topicName> — <topic summary>
Type: <type>. Difficulty: <d>/5. Points: <points> split over <subparts> sub-questions. Time: about <minutes> minutes.
Course material on this topic:
<material: "[n] <title>\n<text>" each, ≤ 6000 chars total>
Example exercises from this course (style reference, do not copy):
=== <label> (<source>)
Statement: ...
Solution: ...
Existing exercises on this topic (do not reuse):
- <label>: <first 200 chars>
(if differFrom) Your previous attempts were rejected as too similar or flawed; write something clearly different from:
- <first 300 chars each>
```
Validate: statementMd non-empty; 1–6 subparts with labels and points > 0; solutionMd non-empty; finalAnswers cover every subpart label (missing → error); markingScheme points per part sum ≈ the part's points (±0.5, otherwise rescaled in code, not an error).

### `prompts/exam_solve.js` (role `reasoning`, feature `exam_verify`, temperature 0.7, maxTokens 3000)
System:
```
You are a strong student solving an exam question from a university course, using the course's notation. Work carefully, step by step, then give the final answer of each sub-question.
If the question is ill-posed (missing data, contradictory, ambiguous, no solution, or more than one reasonable reading), say so for that sub-question and explain briefly.
Return one JSON object and nothing else:
{"work": "your reasoning, concise", "answers": [{"part": "a)", "answer": "final answer, or \"(proof)\" / \"(explanation)\"", "illPosed": false, "issue": ""}]}
```
User: the statement, subparts (labels + text + points) and the same material (≤ 4000 chars).
Validate: one answer per subpart label.

### `prompts/exam_judge.js` (role `fast`, feature `exam_verify`, temperature 0, maxTokens 1500)
System:
```
You compare final answers to an exam question. Answers are equivalent when they are mathematically or factually the same, even if written differently (simplified or not, different but equivalent form, rounding within 1%, same meaning in other words, French or English).
For each sub-question: decide whether it has a checkable final answer (false for proofs and open explanations), how many solvers agree with the reference answer, whether the solvers that disagree with the reference agree with each other, and list concrete issues the solvers raised.
Return one JSON object and nothing else:
{"parts": [{"part": "a)", "checkable": true, "agreeWithReference": 0-3, "majorityAlternative": "the answer most disagreeing solvers share, or null", "majorityAlternativeCount": 0-3, "illPosedCount": 0-3, "issues": ["..."]}], "referenceWrong": false, "summary": "one sentence"}
```
User: `Reference answers:` per part; `Solver 1 answers:` ... ; `Issues raised:` ...

### `prompts/exam_repair.js` (role `reasoning`, feature `exam_generate`, temperature 0.2, maxTokens 4000)
System:
```
You fix a flawed exam question for a university course. Independent solvers disagreed with the reference solution or found the question ill-posed. Decide what is wrong (the statement, the reference solution, or both) and return a corrected, well-posed version that keeps the same topic, type, difficulty, points and style. Keep the course's notation. Math in LaTeX.
Return one JSON object and nothing else, in the same format as the original: {"statementMd", "subparts", "solutionMd", "finalAnswers", "markingScheme", "estimatedMinutes"}
```
User: the original question JSON, the judge output, each solver's answers and issues, and the material.

## Job `exam_generate` (`lib/exams/job.js`), group `"exams"`
`stages: ["profile", "questions", "assemble"]`
- **profile**: one task; if `getProfile` is missing or its `source_hash` ≠ current → `buildProfile`. Then `planSlots` (seed = exam id) → store `exams.slots`.
- **questions**: one task per slot (key `q:<index>`): `produceQuestion` → `saveQuestion` with `status` `ok`, or record `{ index, reason }` in `exams.notes` (`dropped`). (Each task makes ~5–12 model calls; that's expected.)
- **assemble**: positions in slot order (renumber labels after drops); `total_points` and `minutes` = sums of kept questions; title = `"<Mock exam | Examen blanc> <n> — <preset/topic>"` in the profile language (n = count of exams in the course); `status = ready` (or `failed` if no question survived: "No question could be verified. Try again or choose another topic.").

## Endpoints (`routes/exams.js`)
- `GET /api/courses/:id/exam-profile` → `{ profile, basis, updatedAt } | 404`.
- `POST /api/courses/:id/exam-profile` → enqueue a job that only runs the profile stage (`exam_generate` with payload `{ profileOnly: true }`; stages after profile plan no tasks).
- `POST /api/courses/:id/exams` `{ preset, topicId?, difficulty?, minutes? }` → 400 when the course has no course map ("Build the course knowledge first: upload material and wait for the course map."), else creates the exam (`status generating`), enqueues, returns `{ exam, jobId }`.
- `GET /api/courses/:id/exams` → list `{ id, title, preset, status, totalPoints, minutes, questionCount, createdAt, job }`.
- `GET /api/exams/:id?solutions=1` → exam + questions (solutions, final answers, marking scheme and verification only with `solutions=1`).
- `DELETE /api/exams/:id`.

## `public/latex.js` rules
Process in this order on the content between `$` delimiters (and on bare LaTeX commands in plain strings):
- `\frac{a}{b}` → `(a)/(b)` (drop the parentheses when a/b are single tokens);
- `\sqrt{x}` → `√(x)`;
- `^{...}` and `_{...}` → `^(...)`/`_(...)` when long; single characters kept as `^2`. (Canvas `parseMath` already renders `^`/`_`.)
- Greek `\alpha..\omega`, `\Gamma..\Omega` → Unicode;
- `\cdot`→`·`, `\times`→`×`, `\leq`/`\le`→`≤`, `\geq`/`\ge`→`≥`, `\neq`→`≠`, `\approx`→`≈`, `\infty`→`∞`, `\to`/`\rightarrow`→`→`, `\Rightarrow`→`⇒`, `\iff`→`⇔`, `\in`→`∈`, `\subset`→`⊂`, `\cup`→`∪`, `\cap`→`∩`, `\forall`→`∀`, `\exists`→`∃`, `\partial`→`∂`, `\nabla`→`∇`, `\int`→`∫`, `\sum`→`Σ`, `\prod`→`Π`, `\lim`→`lim`, `\log`/`\ln`/`\sin`/... → name;
- `\left`, `\right`, `\,`, `\;`, `\!`, `\quad` removed or a space; `\mathbb{R}` → `ℝ` (N, Z, Q, R, C); `\text{..}`, `\mathrm{..}`, `\mathbf{..}` → content;
- unknown `\cmd` → `cmd`; remove leftover braces.

## UI (`public/exams.js`)
- Course view "Exams" panel:
  - profile summary line ("Based on 3 past exams: 180 min, 60 points, 5 exercises" or "No past exams found: using a typical exam format"), with a "Refresh profile" button;
  - form: preset radio (Full mock exam / One topic + topic select / Quick quiz), difficulty (Easier / Like the exam / Harder), optional minutes, "Generate";
  - exam list with status/progress ("Writing and checking question 3/5"), Delete.
- `#/e/<id>`: title, instructions, questions with points (markdown rendered), "Show solutions" toggle (fetches `?solutions=1`: solution, marking scheme, a small "verified ✓ / repaired" badge), notes about dropped questions, and a "Take this exam" button that is hidden until Phase 4B.

## Tests
- `test/slots.test.js`: deterministic for a seed; counts/points/minutes sum to the budgets; topic preset uses one topic; quiz restrictions; weighted sampling favours heavy topics over many seeds; difficulty shift and clamping; prerequisite ordering.
- `test/latex.test.js`: ~15 conversions incl. nested `\frac{\sqrt{x}}{2}`, Greek, `\mathbb{R}`, unknown commands.
- `test/exams.test.js` (temp storage, seeded course map/exercises/chunks, mocked fetch routed by prompt id found in the system message):
  - Profile: default profile without exams (no model call); with exams → validated and clamped values; cache by source hash (second build → no call).
  - Verification decisions: 3/3 agree → ok; 2 solvers agree on an alternative → repair; split answers → reject; non-checkable proof part ok unless 2 illPosed.
  - `produceQuestion`: ok path (calls: 1 generate, 3 solve, 1 judge); repair path succeeds; duplicate → regenerate with `differFrom` containing the duplicate; exhausting regenerations → dropped.
  - Full job: an exam with 3 slots, one dropped → status ready, 2 questions renumbered, totals = sum of kept questions, `notes` mentions the drop.
  - API: POST without a course map → 400; GET without `solutions` hides solutions.

## CLAUDE.md updates
- §1: mock exams.
- §3: `lib/exams/*`, `routes/exams.js`, `public/latex.js`, `public/exams.js`, prompts.
- §4: new subsection "Mock exams" (profile, slots, generate/verify/repair, duplicates, assembly, cost note: ~5–12 calls per question).
- §5: `exams` config.
- §6: tests.
- §7: decision "every generated question is verified by independent solves; unverifiable questions are dropped, not shown".

## Done when
- `npm test` passes.
- On the user's course: a full mock exam generates with progress; questions are on-topic, in the course's language and notation, close in style to the uploaded exams; solutions are correct. The team checks one exam against this checklist:
  1. Every question is solvable with course content only.
  2. Final answers in the solutions are correct (spot-check by hand).
  3. Topics roughly follow the course map weights.
  4. Format, tone and points resemble the real exams.
  5. No question is a copy of an uploaded exercise.
  6. Total time and points match the profile.

## Session policy
**CONTINUE** into Phase 4B: it reuses the exam tables, repo and UI loaded here.

## Deviations
- `createExamHandler({ config })` takes the config (the job context has none); the task result for a dropped question is `{dropped, index, reason}` and `exams.notes` stores `{index, reason}` entries.
- The exam `exam_generate` prompt's `system` is a function of the input (language, tone, formatting, point scheme are interpolated).
- Profile language fallback: `courses.language` when set, else a small FR/EN stopword vote over the first exercises or slide notes.
- The duplicate cosine check loads the chunk embeddings by id from the DB (`retrieve()` does not return vectors).
- `exam_generate` validation does not check the number of sub-questions against the slot, only that each sub-question has a label, text, positive points and a final answer.
