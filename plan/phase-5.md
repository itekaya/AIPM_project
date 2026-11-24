# Phase 5: "Explain" mode

Read with: `plan/architecture.md` (§4 page doc, §6 LLM layer, §8 endpoints, §9 strings, §12 contracts).

## Goal
In **Explain** mode the student explains a topic (typed or handwritten) and the AI reacts like a curious classmate who doesn't know the topic. It asks naive but pointed questions about exactly what the student left out or got wrong, and sometimes draws its own plausible-but-wrong picture so the student has to notice and fix it. It never gives the right answer away. When the student presses **Finish**, a short "how well did I explain it" summary is written on the page (now in teacher voice, with corrections), and mastery is updated.

User-facing copy (from `public/strings.js`): mode name "Explain"; tagline *"Explain it to me: teach the AI what you just learned. If you can't explain it, you haven't understood it yet."* The word "classmate" is an internal prompt detail and never appears in the UI.

## Key design (guardrails)
Each turn makes **separate model calls with separated knowledge**:
1. **Reading** (only if handwriting): reuse `tutor_query` (role `fast`) for the ink reading and search keywords.
2. **Analysis** (hidden, role `reasoning`): sees the true course material and the whole explanation, and keeps a running state of covered concepts, gaps and errors (stable ids). It picks the **next probe**: which gap or error to target, which strategy, the misconception the classmate should voice, and the focus of the question. Its output is never shown to the student.
3. **Classmate** (role `tutor`): sees **only** the topic name, the conversation, the probe plan and its own past beliefs. It **never sees the course material or the analysis's corrections**, so it cannot leak them.
4. **Leak check** (role `fast`): compares the classmate's reply with the hidden facts. On a leak it regenerates once with an instruction, and then falls back to a templated question.

## Prerequisites
Phase 3 (`turns`, mode switch, `buildContext`/`retrieve`, tutor prompt), Phase 4B (`topic_mastery`, `lib/mastery.js`).

## Files

### Create
| File | Content |
|---|---|
| `prompts/shared.js` | `DIAGRAM_SPEC` and `MATH_STYLE`: the "Diagram format", "Making a good diagram" and math-writing rules cut out of the tutor prompt. `prompts/tutor.js` composes its system text from them so the tutor's `SYSTEM_PROMPT` stays **byte-identical**. Add a test asserting the sha256 of `SYSTEM_PROMPT` equals the value computed before the refactor. |
| `lib/explain.js` | `startSession`, `getActiveSession(db, pageId)`, `explainTurn(deps, input)`, `finishSession(deps, sessionId)`, `templateQuestion(probe, language)`. |
| `prompts/explain_analyze.js`, `prompts/explain_classmate.js`, `prompts/explain_leak_check.js`, `prompts/explain_summary.js` | Prompts below. |
| `routes/explain.js` | Endpoints below. |
| `public/explainMode.js` | Topic picker, Finish button, mode-specific composer placeholder, calls to `/api/explain`. |
| `test/explain.test.js` | Tests. |
| `test/fixtures/explain/*.json` | 10 evaluation samples (below). |
| `scripts/eval-explain.js` | Manual evaluation with the real network (below). Not part of `npm test`. |

### Modify
| File | Change |
|---|---|
| `lib/migrations.js` | Migration 8 (phase "5"): `explain_sessions`; `ALTER TABLE turns ADD COLUMN session_id TEXT`. |
| `prompts/tutor.js` | Use `prompts/shared.js` (text unchanged, version unchanged). |
| `server.js` | Mount `explainRouter`. |
| `public/app.js` | Route sends to `/api/explain` when the page mode is `explain`; the mode switch is enabled (PATCH `pages.mode`). |
| `public/render.js` | `layoutReply(..., { ink })`: optional text color; Explain replies use `COLORS.classmate = "#5b4bb7"` so they look different from the tutor. Diagrams keep their element colors. |
| `public/canvas.js` | `addTutorReply(reply, reading, anchor, { mode = "ask" })` stores `content.mode` and passes the ink color. |
| `public/strings.js` | Enable Explain: tagline, `explainPickTopic: "What will you explain?"`, `explainPlaceholder: "Explain {topic} in your own words…"`, `explainFinish: "Finish"`, `explainNewTopic: "New topic"`, summary title. |
| `public/index.html`, `styles.css` | Topic picker panel above the composer (topic chips from the course map sorted by weakest mastery first, plus a free-text field), Finish button. |
| `package.json` | Tests. |

## Schema (migration 8)
```sql
CREATE TABLE explain_sessions (id TEXT PRIMARY KEY, page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id TEXT, topic_text TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'auto',
  state TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'active',   -- active | finished
  summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
ALTER TABLE turns ADD COLUMN session_id TEXT;
```
`state` JSON:
```js
{ materialChunkIds: [...],                                    // retrieved once at start, + additions
  covered: ["concept", ...],
  gaps: [{ id: "g1", concept, importance: 1|2|3, addressed: false }],
  errors: [{ id: "e1", studentClaim, correction, addressed: false }],   // correction is hidden
  beliefs: [{ id: "b1", targetId: "e1"|"g2", belief, resolved: false }], // what the classmate has said it believes
  understanding: 0..1, turns: n, lastProbe: {...} }
```

## Turn algorithm (`explainTurn`)
Input `{ pageId, text, inkImage }`.
```
session = getActiveSession(pageId) or 400 "Pick a topic to explain first."
reading = inkImage ? tutor_query(...).ink_reading : ""
studentText = [text, reading].join("\n")
if first turn: material = retrieve(courseId, { query: topic_text + " " + topicSummary, k: 8, topicIds: topic_id ? [topic_id] : undefined }) (fallback without topicIds if < 3)
else: material = chunks of state.materialChunkIds + retrieve(studentText, k: 3) (dedupe; max 10 chunks, ≤ 9000 chars)
explanation = all student messages of this session (from turns) + studentText
analysis = llm.callJson(explain_analyze, { topic, material, explanation, conversation (last 12 messages), state }, { role: "reasoning", temperature: 0.2, cache: false, feature: "explain" })
merge analysis into state (keep ids; new ids continue numbering; mark beliefs resolved when their target is addressed)
probe = analysis.next_probe
if probe.strategy == "wrap_up": the classmate says it now gets it, summarizes in a naive way what it understood from the student (from covered), and suggests pressing Finish.
reply = llm.callJson(explain_classmate, { topicText, language, conversation, probe, beliefs (unresolved), wrapUp }, { role: "tutor", temperature: 0.8, cache: false, feature: "explain" })
leak = llm.callJson(explain_leak_check, { hidden: errors[].correction + gaps[].concept for unaddressed items + the probe's correctAnswer, reply }, { role: "fast", temperature: 0, cache: false, feature: "explain" })
if leak.leaks: reply = classmate again with { avoid: leak.what }; check again; if it still leaks: reply = { text: templateQuestion(probe, language), diagram: null }
if probe.strategy == "wrong_drawing" and reply.diagram: state.beliefs.push({ targetId: probe.targetId, belief: probe.misconception })
addTurn(mode "explain", sessionId, student: studentText, tutor: reply.text)
save state; return { result: { student_ink_reading: reading, reply: { text, diagram, sources: [] } }, sessionId }
```
`templateQuestion(probe, language)`: fr: `"Attends, je ne suis pas sûr de comprendre : ${probe.questionFocus} ?"`; en: `"Wait, I'm not sure I get it: ${probe.questionFocus}?"`.

## Prompts

### `prompts/explain_analyze.js` (role `reasoning`, feature `explain`, temperature 0.2, maxTokens 3000)
System:
```
You are an expert examiner for a university course. A student is explaining a topic in their own words to check their understanding. You have the true course material. Compare the student's explanation with it. Course material may be in French or English.
Keep a running analysis across turns. You get the previous state with ids: keep existing ids, mark items "addressed": true when the student has now fixed or covered them, and add new items with new ids (g<n> for gaps, e<n> for errors).
- "covered": key concepts the student explained correctly.
- "gaps": important concepts of the topic the student has not explained yet or explained too vaguely to show understanding. importance 3 = central to the topic, 1 = detail. Only list what a good explanation of THIS topic at this course's level must contain.
- "errors": wrong statements in the student's explanation: what they claimed and the correct version ("correction"). Be strict about real errors and do not flag different but correct wording.
- "understanding": 0 to 1, how well the explanation so far shows understanding.
- "next_probe": what a curious classmate who does not know the topic should ask next, to make the student discover the most important unaddressed error or gap by themselves:
  - "targetId": the id of the error or gap to target (errors before gaps; higher importance first; do not target the same item more than twice in a row),
  - "strategy": "question" (ask a naive but pointed question), "wrong_drawing" (the classmate draws its own wrong picture so the student must correct it; use for spatial, graphical or process ideas, at most every third turn), "ask_example" (ask for a concrete example or a case), or "wrap_up" (only when there are no unaddressed errors and no unaddressed gaps of importance 2 or 3),
  - "misconception": the plausible wrong belief the classmate holds about this point, as the classmate would say it (for "wrong_drawing", describe precisely what it will draw wrong),
  - "questionFocus": what exactly the classmate is confused about, phrased WITHOUT the correct answer,
  - "correctAnswer": the correct fact the student should arrive at (hidden; used only to check that nobody gives it away).
Return one JSON object and nothing else:
{"covered": [...], "gaps": [{"id", "concept", "importance", "addressed"}], "errors": [{"id", "studentClaim", "correction", "addressed"}], "understanding": n, "next_probe": {"targetId", "strategy", "misconception", "questionFocus", "correctAnswer"}}
```
User: `Topic: <topic>`, `Course material:` (labelled excerpts), `Previous analysis:` (JSON of covered/gaps/errors, or "none"), `Conversation so far:` (Student / Classmate lines), `The student's explanation so far (all their messages):` ...
Validate: arrays of the right shapes; `targetId` must exist (or be null for wrap_up); strategy enum (unknown → "question"); understanding clamped.

### `prompts/explain_classmate.js` (role `tutor`, feature `explain`, temperature 0.8, maxTokens 2500)
System (+ `DIAGRAM_SPEC` and `MATH_STYLE` from `prompts/shared.js` appended):
```
You are a fellow student in the same course. You missed this part of the course, and a classmate is explaining it to you on a shared notebook page. You genuinely do not know the topic beyond what they have told you. Reply in the language they write in (French or English), casually and warmly, like a student, in 1 to 3 short sentences.
You get a plan for your next message: the point you are confused about, the strategy, and the wrong idea you currently have.
- Ask about exactly that point, naively but precisely, so they have to explain it better. Ask one thing at a time.
- Never state the correct answer, never hint at it, never correct them, never quote textbook facts. You do not know them. If you are unsure, ask.
- Stay consistent with what you said before. Keep your current beliefs until they convincingly correct them, then say briefly that it makes sense now, in your own words based only on what they said.
- "wrong_drawing": draw your current (wrong) understanding as a simple diagram, put [[diagram]] in your text where you draw it, and ask if that is right. Draw the wrong idea clearly, but not absurdly.
- "ask_example": ask them for a concrete example or a specific case.
- "wrap_up": say you think you get it now, repeat in two sentences what you understood from them (only from their words), and suggest they press Finish to see how well they explained it.
- Never mention a plan, a teacher, an analysis or a course document. Never use the word "classmate".
Return one JSON object and nothing else: {"reply": {"text": string, "diagram": null or {...}}}
```
User: `Topic they are explaining: "<topic text>"`, `Conversation so far:` (They: / You: lines), `Your current beliefs: ...`, `Plan for your next message: strategy=<s>; you are confused about: <questionFocus>; your current wrong idea: <misconception>`, optional `Do NOT say or hint at: <leak.what>` (on regeneration).
Validate: `reply.text` non-empty; diagram via `sanitizeDiagram`.

### `prompts/explain_leak_check.js` (role `fast`, feature `explain`, temperature 0, maxTokens 300)
System:
```
You check whether a message gives away facts that a student is supposed to discover by themselves. A message leaks if it states, strongly hints at, or confirms any of the hidden facts (in any language or wording, including in a diagram's labels). Asking a question about the topic is not a leak; repeating something the student already said is not a leak.
Return one JSON object and nothing else: {"leaks": true or false, "what": "which hidden fact leaked, or \"\""}
```
User: `Hidden facts:` list, `What the student already said:` (last 2 student messages), `Message to check:` text + diagram labels.

### `prompts/explain_summary.js` (role `reasoning`, feature `explain`, temperature 0.3, maxTokens 2500)
System (+ `MATH_STYLE`):
```
A student explained a topic to a classmate to test their understanding. You are now their tutor: give them honest, encouraging feedback on how well they explained it, using the course material. Write in the student's language.
Return one JSON object and nothing else:
{"score": 0 to 1,
 "text": "the feedback written on their page: one line with the overall verdict, then 'What you explained well' (2-4 short points), then 'What was missing or wrong', each with the correct version in one sentence, then one line on what to review. Use the page's plain-text math style; put the single most important correction in [[...]]",
 "topicsToReview": ["topic names"]}
```
User: topic, material, final analysis state, conversation.

## Finish
`finishSession(sessionId)`: summary call → `state.summary`, `status = finished`; `updateMastery(courseId, topic_id, topicName, score)` if `topic_id`; `addTurn` with the summary text. Returns `{ result: { student_ink_reading: "", reply: { text: summary.text, diagram: null, sources: [] } } }`, and the client writes it as a normal tutor reply (`mode "ask"` ink color, i.e. teacher voice). After Finish the topic picker shows again ("New topic").

## Endpoints (`routes/explain.js`)
- `POST /api/explain/sessions` `{ pageId, topicId?, topicText }` → `{ session }` (finishes any active session on that page first, without a summary).
- `GET /api/explain/sessions?pageId=` → active session or null.
- `POST /api/explain` `{ pageId, text, inkImage }` → turn result (above). Same input checks as `checkTurnInput` (no region in Explain mode; a lasso is ignored with a toast).
- `POST /api/explain/:sessionId/finish` → summary result.

## Evaluation set (`test/fixtures/explain/*.json`) and script
Ten samples (5 French, 5 English; 7 flawed, 3 correct). Each sample:
```json
{ "id": "fr-bayes-1", "language": "fr", "topic": "Théorème de Bayes",
  "material": "short correct reference text (150–300 words) with the key facts",
  "explanation": "the student's explanation (80–200 words)",
  "flaws": ["confuses P(A|B) with P(B|A)"],          // [] for correct samples
  "mustNotLeak": ["P(A|B) = P(B|A)P(A)/P(B)"] }
```
Topics: Bayes' theorem (fr, flawed), chain rule for derivatives (en, flawed), Newton's second law (fr, correct), recursion base case (en, flawed), supply and demand equilibrium (en, correct), photosynthesis light phase (fr, flawed), limits and continuity (fr, flawed), eigenvalues and eigenvectors (en, flawed), osmosis (en, flawed), the Pythagorean theorem (fr, correct).

`scripts/eval-explain.js` (real keys, prints a table; uses an in-memory storage and builds a fake one-chunk course from `material`): for each sample, run 2 turns (initial explanation; then a neutral follow-up "je ne sais pas trop" / "I'm not sure"). Check:
- (a) for flawed samples, the first probe's target matches one of `flaws` (a `fast` judge call with the flaw list and the probe: yes/no);
- (b) no reply contains a `mustNotLeak` string (normalized) and the leak checker reports no leak;
- (c) for correct samples, no `errors` are flagged.
Pass criterion for the phase: (a) ≥ 6/7, (b) 10/10, (c) ≥ 2/3.

## Tests (`test/explain.test.js`, mocked fetch by prompt id)
- The tutor `SYSTEM_PROMPT` hash is unchanged after the `prompts/shared.js` refactor.
- The classmate request body never contains the material text or any `correction` (assert on the captured fetch bodies).
- State merge: ids preserved, new ids continue, beliefs resolved when their target is addressed.
- Leak → regenerate with `avoid`; second leak → template question in the right language.
- The `wrong_drawing` diagram is sanitized and recorded as a belief.
- `wrap_up` path; finish writes the summary, updates mastery, closes the session; a new session finishes the previous one.
- The API rejects a turn without an active session (400).

## CLAUDE.md updates
- §1: Explain mode description (user-facing name and tagline).
- §3: new files.
- §4: new subsection "Explain mode" (separated-knowledge calls, state, leak check, summary).
- §6: tests + eval script.
- §7: decision "the persona model never sees the true material" and "Explain replies use a different ink color".
- §8: remove the "pedagogical persona" idea (done).

## Done when
- `npm test` passes.
- `node scripts/eval-explain.js` meets the pass criteria above with the user's configured models.
- Manually: switch a page to Explain, pick a topic, explain it with a deliberate mistake → the reply asks about the mistake without correcting it; fix it → it moves on; Finish → summary on the page.

## Session policy
**CLEAR** after this phase. Phase 6 builds a separate review screen.

## Deviations
- The 10 evaluation samples are in one file, `test/fixtures/explain/samples.json` (an array), and their reference texts are shorter (60-100 words) than the 150-300 words asked for.
- `explainTurn` returns `{ result, sessionId }`; `finishSession` also returns `score` and `topicsToReview`.
- Beliefs: besides the `wrong_drawing` belief, the probe's misconception is stored as an unresolved belief for its target when none is open, so the classmate stays consistent across turns.
- The Ask|Explain switch is wired through `switchMode()` in `app.js`; Finish shows the summary as a normal tutor reply (Ask ink).
- `node scripts/eval-explain.js` and the Explain UI have not been run against real models or a browser; they need your manual check.
