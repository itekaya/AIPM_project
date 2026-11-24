# Phase 6: Flashcards, spaced repetition and train (audio) mode

Read with: `plan/architecture.md` (§6 LLM layer, §7 jobs, §9 frontend/strings, §12 contracts incl. `topic_mastery`).

## Goal
Course-tailored flashcards:
- **Generation**: cards come from the course knowledge and from the student's own mistakes (exam grading, Explain summaries).
- **Scheduling**: the standard FSRS scheduler.
- **Review screen**: mobile-friendly.
- **Train mode**: the question is spoken (text-to-speech), the student answers aloud (speech-to-text) and a quick model grade decides the rating.
- **"What to review today"** view.

No new dependencies: FSRS is implemented in ~120 lines, and speech uses the browser's Web Speech API.

## Prerequisites
Phase 2B (course map, lecture notes, glossary, formulas), Phase 4B (`attempt_answers.mistakes`, `topic_mastery`), Phase 5 (explain summaries in `explain_sessions.summary`).

## Files

### Create
| File | Content |
|---|---|
| `lib/fsrs.js` | Pure scheduler (exact formulas below): `initCard()`, `schedule(card, rating, now, { retention = 0.9, maxIntervalDays = 365 }) → { card, log }`, `retrievability(card, now)`. |
| `lib/cards.js` | Repository and queue: `createCards(db, rows)` (dedupe), `listCards`, `updateCard`, `deleteCard`, `dueQueue(db, courseId, now, { newPerDay })`, `reviewCard(db, cardId, rating, { mode, answer, now })` (FSRS + `card_reviews` + mastery), `dueSummary(db, now)` (per course: due, new available). |
| `lib/cardsJob.js` | Job handler `cards_generate` (group `"cards"`). |
| `prompts/cards_generate.js`, `prompts/cards_from_mistakes.js`, `prompts/train_grade.js` | Prompts below. |
| `routes/cards.js` | Endpoints below. |
| `public/review.html`, `public/review.js` | Standalone review page (DOM, phone-first): `review.html#c=<courseId>` (deck) and `review.html#c=<courseId>&mode=train`. Uses `api.js`, `access.js`, `strings.js`, `markdown.js`, `latex.js`. |
| `test/fsrs.test.js`, `test/cards.test.js` | Tests. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 9 (phase "6"): tables below. |
| `config.js` | `cards: { newPerDay: 20, retention: 0.9, maxIntervalDays: 365, perTopic: 8 }`. |
| `server.js` | Mount `cardsRouter`; register `cards_generate`. |
| `public/shell.js` | Course list shows "N to review today" per course (from `GET /api/review/summary`). Course view gets a "Review" panel: due count, new count, buttons "Review cards" / "Train (audio)" (links to `review.html`), "Make cards" (all topics, or selected topics), "Cards from my mistakes", a card browser (list by topic; edit/suspend/delete inline). |
| `public/attempt.js` | "Make flashcards from my mistakes" button → `POST .../cards/generate { fromMistakes: true }`. |
| `public/strings.js`, `styles.css` | Strings and review styles (large tap targets, works at 360 px width). |
| `package.json` | Tests. |

## Schema (migration 9)
```sql
CREATE TABLE cards (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id TEXT, topic_name TEXT NOT NULL DEFAULT '', front TEXT NOT NULL, back TEXT NOT NULL,
  kind TEXT NOT NULL,                       -- definition | formula | concept | procedure | mistake
  language TEXT NOT NULL DEFAULT 'en', origin TEXT NOT NULL,   -- course | mistake
  source TEXT NOT NULL DEFAULT '{}',        -- { documentId, page } | { attemptId, questionId } | { sessionId }
  suspended INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',        -- new | learning | review
  stability REAL, difficulty REAL, due_at INTEGER, last_review_at INTEGER,
  reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX cards_due ON cards(course_id, suspended, due_at);
CREATE TABLE card_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, rating INTEGER NOT NULL, elapsed_days REAL NOT NULL, stability REAL NOT NULL, difficulty REAL NOT NULL,
  mode TEXT NOT NULL, answer TEXT);
```

## FSRS (`lib/fsrs.js`): FSRS-5, implement exactly
Ratings: 1 Again, 2 Hard, 3 Good, 4 Easy.
```
w = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
     1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621]
DECAY = -0.5; FACTOR = 19/81
R(t, S)        = (1 + FACTOR * t / S) ^ DECAY                    // t = elapsed days
interval(S, r) = S / FACTOR * (r ^ (1/DECAY) - 1)                // = S when r = 0.9
S0(G)          = w[G-1]
D0(G)          = clamp(w[4] - exp(w[5] * (G - 1)) + 1, 1, 10)
nextD(D, G)    = clamp(w[7] * D0(4) + (1 - w[7]) * (D + (-w[6] * (G - 3)) * (10 - D) / 9), 1, 10)
recallS(D,S,R,G) = S * (exp(w[8]) * (11 - D) * S^(-w[9]) * (exp(w[10] * (1 - R)) - 1)
                        * (G == 2 ? w[15] : 1) * (G == 4 ? w[16] : 1) + 1)
forgetS(D,S,R)   = min(S, w[11] * D^(-w[12]) * ((S + 1)^w[13] - 1) * exp(w[14] * (1 - R)))
shortTermS(S,G)  = S * exp(w[17] * (G - 3 + w[18]))
```
`schedule(card, G, now)`:
- **New card**: `S = S0(G)`, `D = D0(G)`. If G == 1: state `learning`, due = now + 10 min. Else state `review`, due = now + max(1, round(interval(S, retention))) days.
- **Learning/review** card with `t = (now − last_review_at) / 1 day`:
  - if `t < 1`: `S = shortTermS(S, G)`, `D = nextD(D, G)`.
  - else `R = R(t, S)`; `D' = nextD(D, G)`; `S = G == 1 ? forgetS(D, S, R) : recallS(D, S, R, G)`; `D = D'`. (Use the **old** D in the S formulas.)
  - G == 1: `lapses++`, state `learning`, due = now + 10 min. Otherwise state `review`, due = now + clamp(round(interval(S, retention)), 1, maxIntervalDays) days; for G == 2 cap the interval at the previous interval if that is smaller, and for G == 4 make it at least previous + 1 day.
- `reps++`, `last_review_at = now`. Return the log `{ rating, elapsedDays: t, stability: S, difficulty: D }`.

## Queue (`dueQueue`)
1. Due cards: not suspended, state ≠ new, `due_at ≤ now`, ordered by `due_at`.
2. Then new cards, limit `newPerDay − (new cards first reviewed since local midnight)`. Order: origin `mistake` first; then by topic mastery ascending (unknown = 0.5); then topic weight descending; then `created_at`.
3. Interleave: after every 4 due cards, one new card.

`reviewCard` also calls `updateMastery(courseId, topicId, topicName, rating ≥ 3 ? 1 : rating == 2 ? 0.6 : 0, { alpha: 0.1 })` when `topic_id` is set.

## Generation (job `cards_generate`, group `"cards"`)
Payload `{ topicIds?: [...], fromMistakes?: bool }`. `stages: ["topics", "mistakes"]`.
- **topics**: one task per topic (given ids, or all topics of the map). Input:
  - topic name/summary;
  - the glossary terms and formulas of the topic;
  - retrieved lecture chunks (`retrieve(query: topic name + summary, levels: ["lecture"], topicIds: [id], k: 5)`);
  - fronts of existing cards for the topic (to avoid duplicates).
  Call `cards_generate` (role `reasoning`). Insert with `origin: course`.
- **mistakes** (only if `fromMistakes`): one task. Input:
  - all `attempt_answers.mistakes` of graded attempts of the course from the last 60 days (with the question statement ≤ 600 chars and the topic name);
  - the "What was missing or wrong" parts of finished explain sessions' summaries;
  - existing mistake-card fronts.
  Call `cards_from_mistakes` (role `reasoning`). Insert with `origin: mistake`, `kind: mistake`.
- Dedupe in `createCards`: skip if `jaccard(tokenize(front), tokenize(existing front)) ≥ 0.7` within the course.

### `prompts/cards_generate.js` (role `reasoning`, feature `cards`, temperature 0.4, maxTokens 3000, cache on)
System:
```
You write flashcards for a university course, for spaced-repetition review and for spoken quizzes. Write in the course's language and keep its notation.
Make {n} cards that together cover what a student must remember about the topic: key definitions, theorems and their conditions, formulas and what each symbol means, and the main procedures. Prefer understanding over trivia.
Each card:
- "front": one clear question that has one short answer (no yes/no questions, no "list everything about"). It must make sense when read aloud, so write formulas in words where needed ("the derivative of x squared").
- "back": the answer in 1 to 3 short sentences or one formula (LaTeX $...$ allowed), complete enough to grade a spoken answer.
- "kind": "definition", "formula", "concept" or "procedure".
- "spoken": the front rewritten for text-to-speech, with no LaTeX or symbols.
Do not repeat the existing cards.
Return one JSON object and nothing else: {"cards": [{"front", "back", "kind", "spoken"}]}
```
User: topic, summary, glossary/formulas, material, existing fronts. `n = config.cards.perTopic`.
Validate: 1–15 cards, non-empty strings, kind enum. `spoken` is stored in `source.spoken` (used by train mode instead of `front`).

### `prompts/cards_from_mistakes.js` (role `reasoning`, feature `cards`, temperature 0.3, maxTokens 3000, cache on)
System:
```
You turn a student's mistakes into flashcards that train exactly what they got wrong. Write in the course's language and keep its notation.
For each distinct mistake (merge duplicates), write one card whose front asks the point the student got wrong (without hinting at the wrong version) and whose back gives the correct answer and, in one short sentence, the trap to avoid.
Return one JSON object and nothing else: {"cards": [{"front", "back", "topic": "topic name", "spoken"}]}
```
User: the mistakes list (with topic and question excerpt) + explain gaps + existing mistake fronts.
Validate as above; `topic` is matched to the map by normalized name (`topic_id` null if no match).

## Train mode (in `public/review.js`)
- Available when `window.speechSynthesis` exists. Speech recognition: `window.SpeechRecognition || window.webkitSpeechRecognition`; if missing, show a text field instead (typing fallback).
- Voice language: `card.language === "fr" ? "fr-FR" : "en-US"`. Pick the first `speechSynthesis.getVoices()` voice whose `lang` starts with that.
- Loop per card:
  1. Speak `source.spoken || front` and show the front.
  2. Listen: `recognition.lang` as above, `interimResults: true`, stop on `onspeechend`/`onend` or after 20 s; show the live transcript; a "Done" button stops early; "Skip" shows the answer and rates Again.
  3. `POST /api/train/grade { cardId, answer }` → `{ verdict, rating, feedback }`. Speak the feedback and show the back.
  4. `POST /api/cards/:id/review { rating, mode: "train", answer }`. The student can override the rating with 4 buttons for 3 s before it auto-advances.
- "Start" is a button (browsers require a user gesture before speech).

### `prompts/train_grade.js` (role `fast`, feature `train_grade`, temperature 0, maxTokens 300, cache off)
System:
```
You grade a student's spoken answer to a flashcard. The answer was transcribed by speech recognition, so ignore spelling, filler words and small recognition errors, and accept spoken forms of formulas ("x squared"). Judge the meaning against the expected answer. Reply in the card's language.
Return one JSON object and nothing else:
{"verdict": "correct" | "partial" | "wrong", "rating": 4 if correct and complete, 3 if correct, 2 if partially correct, 1 if wrong or empty, "feedback": "one short spoken sentence: confirm, or give the correct answer briefly"}
```
User: `Question: <front>\nExpected answer: <back>\nStudent's answer: "<answer>"`.
Validate: enums; rating 1–4.

## Endpoints (`routes/cards.js`)
- `GET /api/review/summary` → `{ courses: [{ courseId, title, due, newAvailable }] }`.
- `GET /api/courses/:id/cards/due` → `{ cards: [card], due, newAvailable }` (queue of up to 50).
- `GET /api/courses/:id/cards?topicId=` → list.
- `POST /api/courses/:id/cards/generate` `{ topicIds?, fromMistakes? }` → `{ jobId }` (400 if there is no course map and `fromMistakes` is not set).
- `PATCH /api/cards/:id` `{ front?, back?, suspended? }`; `DELETE /api/cards/:id`.
- `POST /api/cards/:id/review` `{ rating: 1..4, mode: "cards"|"train", answer? }` → `{ card }` (next due).
- `POST /api/train/grade` `{ cardId, answer }` → `{ verdict, rating, feedback }` (empty answer → `{ verdict: "wrong", rating: 1, feedback: <back> }` without a model call).

## Review page UI (`review.html`, cards mode)
- Header: course title, "12 due · 5 new", back link to the course.
- Card: front (markdown + latex), tap or "Show answer" → back, then 4 buttons Again / Hard / Good / Easy, each labelled with its next interval ("10 min", "3 d"), computed client-side by calling `POST /api/cards/:id/review?preview=1` once per card (returns the four outcomes without saving).
- Keyboard: Space shows the answer; 1–4 rate.
- End: "Done for today" with the counts and the next due time.

## Tests
- `test/fsrs.test.js`:
  - A new card rated Good → S = w[2] = 3.173, D = D0(3), due in 3 days.
  - Again on a new card → learning, due in 10 min.
  - A review after exactly S days with Good → R ≈ 0.9 and the stability increases.
  - Again after the interval → lapses+1, S ≤ old S.
  - D stays within [1, 10] over 100 random ratings; intervals ≤ maxIntervalDays.
  - Same-day review uses the short-term formula.
  - Hard ≤ Good ≤ Easy intervals for the same state.
- `test/cards.test.js` (temp storage, mocked fetch):
  - Generation inserts cards, dedupes similar fronts, maps mistake topics by name.
  - `dueQueue` ordering (due first, mistakes first among new, newPerDay limit counted since local midnight, interleaving).
  - `reviewCard` writes a `card_reviews` row and updates mastery with alpha 0.1.
  - `train/grade` with an empty answer makes no model call; normal → validated output.
  - Preview returns 4 outcomes and changes nothing.

## CLAUDE.md updates
- §1: flashcards and train mode.
- §3: new files (incl. `review.html`).
- §4: new subsection "Flashcards and train mode" (FSRS, queue, generation, Web Speech).
- §5: `cards` config.
- §6: tests.
- §7: decisions "FSRS-5 with default weights, implemented in-house"; "speech is browser-only (no server audio); typing fallback".

## Done when
- `npm test` passes.
- On the user's course: make cards for all topics and from mistakes; review a session where intervals change with the ratings; run an audio quiz in Chrome or Safari (speak, get graded, hear feedback); the course list shows due counts.

## Session policy
**CLEAR** after this phase. Phase 7 is canvas and handwriting work.

## Deviations
(none yet)
