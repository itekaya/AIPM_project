# Phase 8: Polish, evaluation, cost control

Read with: `plan/architecture.md` (§5 roles, §6 LLM layer incl. `llm_calls`, §9 frontend/strings).

## Goal
Make the product coherent for user tests:
- an onboarding flow;
- every UI string in `strings.js`;
- a usage/cost view and per-prompt model routing in config;
- cache housekeeping;
- one evaluation harness for retrieval, exams, Explain mode and review;
- a written user-test protocol comparing the product with the usual "copy-paste into a chatbot" workflow.

## Prerequisites
All earlier phases (Phase 7 may have been skipped; then skip its eval script).

## Files

### Create
| File | Content |
|---|---|
| `public/onboarding.js` | First-run welcome and a course "Getting started" checklist (below). |
| `public/usage.js` | "Usage" tab inside the key panel. |
| `routes/usage.js` | `GET /api/usage?since=<ms>&courseId=` → `{ byFeature: [...], byModel: [...], totals, estimatedCost | null }` from `usageSummary` (Phase 1B). |
| `eval/README.md` | How to run each eval, what the inputs look like, how to read the outputs. |
| `eval/retrieval.js` + `eval/retrieval.example.json` | Retrieval quality (below). |
| `eval/exams.js` | Exam generation quality (below). |
| `eval/explain.js` | Moved from `scripts/eval-explain.js` (keep a one-line stub in scripts that imports it, or update references). |
| `eval/lib.js` | Shared helpers: open a storage (default `config.dataDir`, `--data <dir>` flag), build `deps` like `createApp` does (pool, llm), print tables. |
| `docs/user-test-plan.md` | Protocol (below). |
| `scripts/export-usage.js` | Writes `usage-export-<date>.json` with anonymised counts only: per day and feature, the number of calls and tokens, the number of pages/turns/attempts/reviews. **No content, no titles, no filenames.** |
| `test/usage.test.js`, `test/strings.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `lib/llm.js` | Role resolution: `config.promptRoles[prompt.id] ?? opts.role ?? prompt.role` (the config override wins, so the user can route e.g. `exam_solve` to a cheaper model without code). Cache: update `last_used_at` on hits; `pruneCache(storage, { olderThanDays: 180 })` deletes rows not used in that time (called by `main()` at startup). |
| `lib/migrations.js` | Migration 11 (phase "8"): `ALTER TABLE llm_cache ADD COLUMN last_used_at INTEGER;` then `UPDATE llm_cache SET last_used_at = created_at;`. |
| `config.js` | `promptRoles: {}` (documented with an example in a comment); `pricing: {}` (optional `"<provider>/<model>": { inputPerMillion, outputPerMillion }` in USD; free models can be left out → cost shown as "free/unknown"). |
| `server.js` | Mount `usageRouter`; call `pruneCache` in `main()`. |
| `public/index.html` + all `public/*.js` | Strings sweep: every user-visible text, `aria-label`, `title`/`data-tip` and placeholder comes from `S`. Static HTML uses `data-s="key"` (text) and `data-s-attr="aria-label:key;data-tip:key2"`, applied at startup by `applyStrings(root)` in `strings.js`. |
| `public/keyPanel.js` | Tabs "Keys" / "Usage". |
| `README.md` | Rewrite as a user guide: install, keys, choosing models per role (with a free setup and a cheap paid setup example), first course walkthrough, data folder/backup, evals, troubleshooting (rate limits, LibreOffice, speech support by browser). |
| `package.json` | Scripts `eval:retrieval`, `eval:exams`, `eval:explain`, `eval:review` (if Phase 7 exists); tests. |

## Onboarding (`public/onboarding.js`)
- **No courses yet**: the course list shows a welcome card: app name, one-line pitch ("Your course, your handwriting, a tutor that knows both."), three numbered steps:
  1. Create a course;
  2. Drop in your slides, exercises and past exams;
  3. Ask questions on a page, explain topics, take a mock exam, review cards.
  The card has a "Create my first course" button.
- **Course view**: a dismissible "Getting started" checklist (state in `localStorage` per course) whose items tick automatically from data:
  1. "Upload course material" (≥ 1 document);
  2. "Wait for the course map" (map exists);
  3. "Ask the tutor on a page" (≥ 1 turn);
  4. "Try Explain mode" (≥ 1 explain session);
  5. "Take a quick quiz" (≥ 1 graded attempt);
  6. "Review flashcards" (≥ 1 card review).
  Each item links to the right place. Data comes from a new `GET /api/courses/:id/progress` → `{ documents, hasMap, turns, explainSessions, gradedAttempts, cardReviews }` (add to `routes/courses.js`).

## Usage view
Table by feature for "Today / 7 days / All time": calls, cached calls (% saved), input/output tokens, estimated cost (when `pricing` has the model). A second table by model. Reads `GET /api/usage`.

## Evaluation harness (`eval/`)
All evals use real keys and the user's data; none are part of `npm test`. Each prints a table and writes `eval/results/<name>-<date>.json` (gitignored).
- **`eval/retrieval.js --course <id> --file eval/retrieval.json`**: the file lists `[{ "question": "...", "expected": [{ "documentId" | "filename", "page" }] }]` (the user writes 20–30 per course, FR and EN). It runs `retrieve(k = 8)` and reports hit@1, hit@5, MRR, and the misses with their top 3 results. It also runs once with the embed role disabled (lexical only) to show what embeddings add.
- **`eval/exams.js --course <id> --n 3 --preset full`**: generates n exams through the real job runner (in-process, `drain()`) and reports:
  - the verification pass rate (ok / repaired / dropped), duplicate rejections and calls/tokens per question;
  - the topic distribution vs map weights (total variation distance);
  - total minutes/points vs the profile.
  It then prints the team checklist from Phase 4A to fill in by hand.
- **`eval/explain.js`**: Phase 5 criteria, unchanged.
- **`eval/review.js`**: Phase 7 criteria, unchanged.

## User-test plan (`docs/user-test-plan.md`)
Write the protocol with these decisions:
- **Question**: do students learn more, for the same study time, with Tutor canvas than with their usual workflow (copy-pasting course material into a general chatbot)?
- **Participants**: 8–12 students taking the same course (one of the team's test courses), recruited before an exam period; informed consent; they can stop any time.
- **Design**: within-subject, two comparable topics A and B from the course (similar weight and difficulty, chosen by the team from the course map). Each student studies one topic with Tutor canvas and the other with their chatbot. Topic/tool assignment and order are counterbalanced (4 groups).
- **Session**: 10 min onboarding (course already uploaded by the team), then 2 × 30 min of study (one per condition) with the same instruction ("prepare for an exam question on this topic"), then a 5-question immediate quiz per topic and a SUS questionnaire plus 3 open questions.
- **Delayed quiz**: 3–7 days later, 6 new questions per topic (written by the team from past-exam style, graded blind by two team members with a rubric). This is the primary outcome: delayed quiz score per condition.
- **Secondary outcomes**: immediate quiz score, SUS, perceived learning (1–7), feature usage from `scripts/export-usage.js` (anonymised counts only), observed problems (misreadings shown by "Read as", bad placements, wrong exam questions).
- **Analysis**: paired comparison of the delayed scores (Wilcoxon signed-rank, report effect size and all individual scores, given the small n); qualitative coding of open answers.
- **Data handling**: pages and course data stay on the team laptop; only anonymised exports and quiz scores leave it; delete per-participant data after analysis.
- **Pilot**: 2 students before the real sessions; fix blocking issues.
- Include the templates: consent text, task sheet, quiz rubric, SUS form link, observation sheet.

## Tests
- `test/usage.test.js`: `usageSummary` totals per feature/model and `since` filter; the cost estimate uses `pricing` and is null for unknown models; `GET /api/usage` shape.
- `test/llm.test.js` additions: a `promptRoles` override wins over `opts.role`; a cache hit updates `last_used_at`; `pruneCache` deletes only old unused rows.
- `test/strings.test.js`: every `data-s` / `data-s-attr` key in `index.html` (and `review.html`) exists in `S` (parse the HTML as text with a regex); no `S` value is empty.
- `test/coursesApi` (or existing) addition: `/api/courses/:id/progress` counts.

## CLAUDE.md updates
- §1: current state (all features); remove outdated "prototype" wording if appropriate.
- §3: eval/, docs/, new files.
- §4: usage/cost, prompt routing, cache pruning, onboarding, strings mechanism.
- §5: `promptRoles`, `pricing`.
- §6: tests; evals (manual).
- §8: refresh the ideas list (remove done items, keep open ones).

## Done when
- `npm test` passes.
- A fresh `data/` folder shows the welcome flow and the checklist ticks as the user goes through it.
- The Usage tab shows calls and tokens per feature.
- `npm run eval:retrieval` and `npm run eval:exams` run on the user's course and print their tables.
- `docs/user-test-plan.md` exists with all the sections above.

## Session policy
Last phase (n/a).

## Deviations
- The strings sweep covers all static HTML, the key panel, the access dialog and the composer buttons (`S.ui`, `S.keyPanel`, `S.access`); a few dynamic strings elsewhere in `public/*.js` (e.g. status words such as "ready") remain inline.
- `usageReport` lives in `lib/llm.js` next to `usageSummary` (not in the route), and pricing keys match on the model id because `llm_calls` stores only the model id.
- `scripts/eval-explain.js` is a one-line stub importing `eval/explain.js`.
- `eval/review.js` was already created in Phase 7.
