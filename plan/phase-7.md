# Phase 7: In-place review of the student's reasoning (very hard)

Read with: `plan/architecture.md` (§4 page doc, §6 LLM layer, §12 contracts) **and** `spike/handwriting/FINDINGS.md` (Phase S result).

## Gate (check first)
Open `spike/handwriting/FINDINGS.md`:
- **NO-GO** → do not implement this phase. Tick it in the tracker as "skipped (Phase S no-go)" and end the session.
- **GO, approach C** (geometric lines): implement as written.
- **GO, approach A or B**: replace step 1 below ("line segmentation + per-line reading") with that approach's prompt from `spike/handwriting/prompts.js` (boxes come from the model). Everything else stays.
- **GO (margin mode)**: implement as written, but every annotation is placed in the right margin at the step's y (no underline or tick on the line itself).
Also apply the "Notes for Phase 7" in FINDINGS (thresholds, batch sizes).

## Goal
A **"Check my work"** button. The student circles (or just writes) a worked solution. The app:
1. splits the solution into steps with positions;
2. transcribes them;
3. checks each step with **numeric computation in code** wherever possible (not LLM judgment);
4. asks the LLM only to explain *why* a flagged step is wrong, and to judge the steps code can't check;
5. draws annotations on the page: a ✓ next to verified steps, a red underline plus a short margin note at a wrong step, an orange "?" where it's unsure.

The tutor **never solves the exercise** here. It points at the error and the reason, not the corrected result.

## Prerequisites
Phase S (GO), Phase 1 (strokes with ids in the page doc), Phase 1B (LLM layer), Phase 3 (grounding: optional course context).

## Files

### Create
| File | Content |
|---|---|
| `public/strokeLines.js` | `segmentLines(strokes, opts)` promoted from `spike/handwriting/segment.js` with the FINDINGS thresholds; pure (no DOM); imported by the browser and by server tests. |
| `lib/review/steps.js` | `buildSteps(lines) → steps`: continuation handling (a line whose formula starts with `=` continues the previous line's chain), definitions (`f(x) = ...` registers a function for derivative checks). |
| `lib/review/check.js` | Numeric checks (below): `checkIdentity`, `checkChain`, `checkEquationStep`, `checkDerivative`, `runChecks(steps) → [{ status, method, detail }]`. |
| `lib/review/review.js` | `reviewWork(deps, { pageId, lines })`: transcription → steps → checks → LLM explanation/judgment → result; stores a `reviews` row. |
| `prompts/review_read.js`, `prompts/review_check.js` | Prompts below. |
| `routes/review.js` | `POST /api/review`. |
| `public/reviewMode.js` | "Check my work" button flow and annotation placement. |
| `eval/review.js` | Accuracy evaluation on the Phase S samples (manual, network). |
| `test/mathexpr.test.js`, `test/reviewCheck.test.js`, `test/strokeLines.test.js`, `test/review.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `public/mathexpr.js` | Multi-variable support (below); `compileFormula` keeps its exact behaviour (graph tests must pass unchanged). |
| `lib/migrations.js` | Migration 10 (phase "7"): `reviews`. |
| `public/render.js` | `buildAnnotation(ctx, { type, box, text, color, seed }) → { x, y, w, h, ops }` for `tick | underline | circle | margin_note` (hand-wobbled pen ops like diagrams; `margin_note` = handwriting text in `COLORS.red`/`orange`, wrap width 220, with a small arrow toward the step). Ops get write-on timing via the existing `scheduleWriting`. |
| `public/canvas.js` | `addAnnotation(annotation)` → tutor item `{ kind: "annotation", content: { reviewId, stepIndex, type, status } }` placed at the given page coordinates. For margin notes, run `bestPlacement` restricted to candidates whose x ≥ the solution's right edge + 16, with the step as the anchor; if none fits, place below the solution. `strokesInSelection(selection)` → pen strokes with ≥ 60 % of their points inside the lasso polygon. |
| `public/app.js`, `index.html`, `styles.css`, `strings.js` | A "Check my work" button (checkmark icon) in the composer row, enabled when a lasso or pending ink exists. Strings: `checkWork: "Check my work"`, `checkWorkHint: "Circle your solution, then press Check my work."`, `checkWorkDone: "{n} steps checked: {e} to look at again."`, `checkWorkAllGood: "Every step I could check looks right."`. |
| `server.js` | Mount `reviewRouter`. |
| `package.json` | Tests. |

## `public/mathexpr.js` extension
- Refactor internally so every closure takes a **scope** object: `f(s)`. Variables are read from `s`.
- `compileFormula(text)` (unchanged API): compiles in single-variable mode (only `x`) and returns `(x) => g({ x })`.
- New `compileExpression(text, { maxLength = 300 }) → { fn: (scope) => number, vars: string[] } | null`: variables are any single letter except `e` (a constant), and letter + digits or letter + `_` + digits (`x1`, `x_1`). Unknown multi-letter identifiers are split greedily into known names and single-letter variables (`ab` → `a*b`, `xsin` → `x*sin`). Greek words (`alpha`, `theta`, `lambda`, `mu`, `sigma`, `omega`, `phi`) are variables too. Accepts `·×−π√` as today. Also accepts `²`, `³` → `^2`, `^3`.
- New `parseRelation(text) → { kind: "identity"|"equation"|"expr", lhs, rhs } | null`: splits on a single top-level `=` (also `≡`). The kind is decided by the caller (from the transcription's `relation`); the parse returns both sides compiled with `compileExpression`.

## Pipeline (`reviewWork`)
Client input: `{ pageId, lines: [{ id, box: {x,y,w,h}, image }] }`. The client segments the selected strokes (or pending ink) with `segmentLines` and renders each line with `renderInkCrop(lineStrokes, 900)`. At most 40 lines.

1. **Transcribe** in batches of `maxImages` of the `tutor` role (`review_read`). Per line: `{ text, formula, relation, confidence }`.
2. **Steps** (`buildSteps`):
   - each line is a step;
   - a line whose formula starts with `=` gets `lhs` = the previous step's `rhs` (chain) and `relation = identity`;
   - text-only lines are steps with `formula = null`;
   - a line `f(x) = <expr>` (any single letter + `(x)`) defines `f`.
3. **Numeric checks** (`lib/review/check.js`). Sampling: 16 random points per variable set, each variable uniform in [−3, 3] (seeded RNG); skip non-finite samples; need ≥ 6 valid samples, otherwise `unchecked`. Tolerance: `|a − b| ≤ 1e-6 · (1 + |a| + |b|)`.
   - `checkIdentity(lhs, rhs)`: the step claims lhs = rhs for all values (simplifications, expansions, chain steps). `error` if more than 2 valid samples violate the tolerance; `ok` if none do; otherwise `unsure` (`detail`: a sample where they differ, e.g. "at x = 1.2: 3.1 vs 2.9").
   - `checkEquationStep(prev, cur)`: both relation `equation` with the same single variable. Root sets of `lhs − rhs` on [−10, 10] (2000 samples, sign changes + bisection to 1e-9, plus near-zero minima `|f| < 1e-9`), deduped at 1e-6. Equal sets → `ok`. `cur` loses a root → `error` ("a solution was lost"). `cur` gains a root → `unsure` ("a solution may have been added, e.g. by squaring"). Multi-variable → `unchecked`.
   - `checkDerivative`: a step whose lhs is `f'(x)` (or `d/dx f`, `(f)'`) with `f` defined earlier: compare its rhs with the central difference `(f(x+h) − f(x−h)) / 2h`, h = 1e-5, tolerance 1e-4 relative. `ok`/`error`.
   - Steps with `confidence < 0.6` that would be `error` become `unsure` (likely misread).
   - Everything else is `unchecked`.
4. **LLM explanation and judgment** (`review_check`, role `reasoning`, temperature 0, one call): all steps (text, formula, relation, check status and detail), optional course context (`buildContext` with the joined step texts as query, k = 4), and the student's typed text if any. It returns, per step: for code-flagged steps, a short explanation of *why* (it may say "possible misreading" → `unsure`, but it cannot turn a code `error` into `ok`); for `unchecked` steps, a judgment `ok | error | unsure | skip` with an explanation for error/unsure. Plus a one-sentence overall comment.
5. **Result**: `{ reviewId, steps: [{ lineIds, box, text, status: "ok"|"error"|"unsure"|"skip", method: "numeric"|"model", explanation }], comment }`. Store `reviews` (input lines without images, result).

## Prompts

### `prompts/review_read.js` (role `tutor`, feature `review`, temperature 0, maxTokens 2500, cache on)
System:
```
Each image is one line of a student's handwritten math or science work, dark ink on white, in reading order. Course material may be in French or English.
For each line return:
- "text": exactly what is written, as plain math text; words in their original language. Do not correct anything.
- "formula": the math of the line in this calculator syntax, or null if the line has no formula: + - * / ^ ( ), sqrt(), sin, cos, tan, exp, ln, log, abs, pi, e; letters for variables; write products explicitly with *; write f'(x) for derivatives; keep one "=" if the line has one; a line that starts with "=" continues the previous line, so keep the leading "=". Do not fix mistakes: write what the student wrote.
- "relation": "identity" if the line claims two expressions are equal for all values (simplifying, expanding, computing a derivative), "equation" if it is a condition to solve for an unknown, "none" otherwise.
- "confidence": 0 to 1, how sure you are of the reading.
Return one JSON object and nothing else: {"lines": [{"text", "formula", "relation", "confidence"}]} with exactly {n} entries in image order.
```
Validate: exactly n entries; `formula` must compile with `parseRelation`/`compileExpression`, otherwise set to null (not an error); relation enum; confidence clamped.

### `prompts/review_check.js` (role `reasoning`, feature `review`, temperature 0, maxTokens 2500, cache on)
System:
```
You check a student's worked solution step by step, like a careful teaching assistant. Some steps were already checked numerically by the app; those verdicts are reliable unless the transcription of that line is likely wrong.
For each step:
- If the app marked it "error": explain in one or two short sentences what is wrong in that step and why (for example "the chain rule is missing the inner derivative"). If the transcription is probably wrong instead, say "unsure" and why.
- If the app marked it "unchecked": judge it yourself: "ok", "error", "unsure" (cannot tell), or "skip" (not a reasoning step, e.g. a title). Explain errors and unsure cases briefly.
- If the app marked it "ok": answer "ok" with no explanation.
Never give the corrected result or solve the exercise: point to the mistake and the reason only, so the student can fix it. Reply in the language the student writes in. Write math as plain text (x^2, sqrt(x)).
Return one JSON object and nothing else: {"steps": [{"index": n, "status": "ok"|"error"|"unsure"|"skip", "explanation": "..."}], "comment": "one encouraging sentence about the overall work"}
```
User: `Course context:` (optional excerpts), `Steps:` lines `index | text | formula | relation | app verdict | detail`, and `Student's message: <typed or "">`.
Validate: one entry per index; code `error` cannot become `ok` (forced to stay `error`); an explanation of ≤ 200 chars is required for error/unsure (otherwise a generic "Check this step again.").

## Annotations (client, `public/reviewMode.js`)
For each step in order (drawn with write-on animation, one after another):
- `ok` **and** `method === "numeric"` → `tick` (green, 14 px) right of the line box. `ok` from the model → no mark (avoid visual noise; a false ✓ is worse than none).
- `error` → `underline` (red, wobbly, under the box) + `margin_note` (red text = explanation, anchored at the box's right).
- `unsure` → `circle` (orange "?" in a small circle right of the box) + `margin_note` (orange) when there is an explanation.
- `skip` → nothing.
Then a toast with `checkWorkDone`/`checkWorkAllGood`, and the overall comment as a short tutor note below the solution (normal reply item with `content.mode = "review"`).
Annotations are page items (saved with the page, erasable through undo as a group: one undo entry removes the whole review's annotations).
Margin-mode variant (FINDINGS): every mark is placed at `x = solution right edge + 16`, `y = box.y`.

## Schema (migration 10)
```sql
CREATE TABLE reviews (id TEXT PRIMARY KEY, page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  course_id TEXT, input TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL);
```

## Endpoint
`POST /api/review` `{ pageId, lines, text? }` (≤ 40 lines, each image a data URL; JSON limit 20 MB) → result above. 400 when `lines` is empty ("Write or circle your solution first.").

## Evaluation (`eval/review.js`, manual)
Uses the Phase S samples. The user adds `errorSteps: [indices]` (0-based truth step indices that contain a mistake) to each `spike/handwriting/truth/*.json`. For each sample, run the full pipeline on the page's strokes (server-side, reusing `strokeLines.js` and the spike rasterizer for crops), match predicted steps to truth steps by IoU, and report:
- **recall**: flagged (error or unsure) truth error steps / truth error steps;
- **false-alarm rate**: correct truth steps marked error / correct truth steps;
- **location accuracy**: flagged errors whose box IoU with the truth step is ≥ 0.5.

## Tests
- `test/mathexpr.test.js`: `compileFormula` unchanged on the existing graph formulas; `compileExpression` variables (`2ab + c`, `x_1 + x2`, `theta^2`), `e` stays a constant, `²` support, `parseRelation` splits correctly and rejects two `=`.
- `test/strokeLines.test.js`: synthetic strokes (3 lines, an exponent written high, a fraction bar, two columns) → expected grouping.
- `test/reviewCheck.test.js`:
  - identity ok (`(x+1)^2 = x^2 + 2x + 1`) and error (`(x+1)^2 = x^2 + 1`);
  - a chain with `=` continuation;
  - equation step ok (`2x + 4 = 0` → `x = -2`), lost root (`x^2 = 4` → `x = 2`) → error, added root → unsure;
  - derivative check ok/error (`f(x) = sin(x^2)`, `f'(x) = 2x*cos(x^2)` ok vs `cos(x^2)` error);
  - too few valid samples (`sqrt(-x^2-1)`) → unchecked;
  - low confidence downgrades error → unsure.
- `test/review.test.js` (mocked fetch): the pipeline calls read then check; code `error` stays `error` even if the model says ok; result stored; empty lines → 400.

## CLAUDE.md updates
- §1: Check my work.
- §3: new files.
- §4: new subsection "In-place review" (pipeline, numeric checks, annotation items); §4.2 note: annotations are generated by code from statuses, not by the model (so `DIAGRAM_TYPES` does not change); `mathexpr` multi-variable API.
- §6: tests and eval.
- §7: decision "numeric verification first; the LLM explains and judges only what code cannot check; it never gives the corrected result".
- §8: remove "Tutor annotating the student's own work" (done).

## Done when
- `npm test` passes.
- `node eval/review.js` on the Phase S samples: recall ≥ 0.7, false-alarm rate ≤ 0.1, location accuracy ≥ 0.8 (margin mode: location by y only).
- Manually: write a derivative with a missing chain-rule factor, circle it, press Check my work → the wrong line is underlined with a short explanation in the margin, and the correct lines get ✓.

## Session policy
**CLEAR** after this phase. Phase 8 is a broad polish pass.

## Deviations
- The gate was bypassed on the user's instruction: Phase S was never run on real samples, so GO with approach C was assumed. Thresholds are the spike defaults (`segmentLines` options). Margin-mode was not built.
- `buildSteps` returns `{ steps, defs }` (the function definitions are needed by the derivative check), and `runChecks` takes that object.
- `parseRelation` returns `{ lhsText, rhsText, lhs, rhs }` (no `kind`; the caller decides from the transcription's relation). A side that does not compile is `null`.
- `Board.addAnnotations(list)` replaces the planned `addAnnotation(annotation)`: it adds a whole review's marks as one undo step with sequential write-on timing.
- The Check my work button is enabled when the lasso contains pen strokes or there is pending ink, and hidden in Explain mode.
