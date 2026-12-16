# LemanThink / Prof Hoo: Hints, Not Answers (EPFL CS-500 · Group 2)

> **Meet Prof Hoo:** an AI tutor and active-solving study desk that guides university students through their own course exercises with progressive hints and questions, so they can solve the next one alone.

**Team (CS-500 AI Product Management, Group 2):** Mridula Chandrika · Harkeerat Singh Sawhney · Tom Vrakking · Aurélien Delille · Ismail Tekaya  
**Current Decision Path:** **Path B · De-risk** (Gate before Spring 2027: >= 1 institutional pilot sponsor, 6+ cold students with >= 50% 24h return, 20 TA-graded hints >= 80% accuracy, and Swiss hosting / Moodle LTI benchmark).  
**Live Hosted Demo:** `https://lemanthink.harkeerat.workers.dev` *(access code provided privately in Moodle Supported Materials; never committed to Git)*.

---

## 1. Repository & Semester Submission Index

| Path | Contents |
|---|---|
| [`presentation/final-poster.pdf`](presentation/final-poster.pdf) | Final submitted A0 Portrait vector poster (`CS500_Group02_Poster.pdf`, `841 × 1189 mm`). |
| [`presentation/assignment-1.pdf`](presentation/assignment-1.pdf) .. [`assignment-7.pdf`](presentation/assignment-7.pdf) | Full semester assignment slide decks (`A1`–`A7`, including A7 Appendix `A1–A12`). |
| [`forms/`](forms/) | **Blank** survey & protocol PDFs only (never filled-in responses or participant PII): A2 food-waste survey, A6 AI-in-education survey, and A7 Study 1 crossover field sheet. |
| [`eval/langsmith_eval_report.md`](eval/langsmith_eval_report.md) | Live LangSmith Golden-30 bilingual eval (`29/30 = 96.7%`, `0/27` direct leaks, `10/10` French lock, `7/7` jailbreaks, `1.61 s` p50). |
| [`eval/heldout_15_report.md`](eval/heldout_15_report.md) | One-shot, zero-tuning Held-Out Unseen 15 eval: Prof Hoo `0/15` leaks (`15/15` pass) vs. Vanilla unprompted `gemini-3.5-flash` (`15/15` direct-answer attempts on transcript audit). |
| [`eval/platform_eval_report.md`](eval/platform_eval_report.md) | Full-platform live LangSmith eval (`v1 24/26 → v2 26/26 = 100%`: `8/8` visual marks, `4/4` 3-solve exams incl. poisoned trap caught, `4/4` multimodal grading, `4/4` RAG grounding, `6/6` hosted iPad QR sync `257 ms`). |
| [`eval/deterministic_verification_report.md`](eval/deterministic_verification_report.md) | Offline deterministic suite snapshot (`73/73` across Suites A–E) + unit tests (`255/255` at poster freeze; now **`261/261`** after adding `test/budgetBreaker.test.js`). |
| [`moodle-extension/`](moodle-extension/) | Temporary MVP Chrome extension for 1-click Moodle course sync (to be replaced by professor-authorized Moodle LTI 1.3 in any university pilot). |
| [`docs/user-test-plan.md`](docs/user-test-plan.md) | User-testing protocol notes. |
| [`plan/`](plan/) & [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md) | Architecture specification and phased build roadmap. |
| [`CLAUDE.md`](CLAUDE.md) | Engineering architecture and module conventions. |

---

## 2. Core Experiment & Verified Build Status (`main`)

Our **core experiment** is the bilingual Socratic hint desk (cutting median latency from `31–66 s` local to `1.6–3.6 s` hosted, reducing direct answer leaks from `24/27` in v1 to `0/27`, and fixing French lock from `1/10` to `10/10`). Around that core, we built three targeted **pilot enablers** so Moodle adoption can be tested realistically:

| Area | What Is Implemented | Verified Status |
|---|---|---|
| **Socratic Hint Desk & Visual Marks** | Enforced 3-hint ladder (`MAX_HINTS=3`), post-hint-3 analogous example + solo check, French language lock, live highlight/circle/callout marks directly on typed notes and handwritten ink (`tutor.js`, `prompts/tutor.js`). | `29/30` Golden-30 (`0/27` leaks) · `15/15` Held-Out Unseen (`0/15` leaks vs. `15/15` vanilla) · `8/8` visual marks |
| **Moodle Sync & Course Atlas** | 1-click Chrome extension (`moodle-extension/`) importing weekly topics and resources into a visual Course Atlas and exam-timed study plan (`lib/moodle.js`, `lib/studyPlan.js`). | `7/7` deterministic Moodle/plan checks |
| **Laptop-First Infinite Canvas + iPad QR** | Infinite multi-sheet workspace (`public/canvas.js`, `public/desk*.js`) supporting typing, rich text, photo capture, and a scoped zero-install iPad QR companion with live SSE sync (`lib/companion.js`, `lib/syncHub.js`). | `6/6` hosted auth/QR probes · `257 ms` live sync round-trip |
| **3-Solve Mock Exams & Audio Flashcards** | EN/FR closed-book mock exam generator verified by 3 independent solve passes + judge (`lib/exams/`), multimodal visual grading, and FSRS-5 spaced-review + spoken audio flashcards (`lib/fsrs.js`, `public/cardsPanel.js`). | `4/4` live exams (`v1 2/4 → v2 4/4`, poisoned trap caught) · `4/4` visual grading · `24/24` FSRS/math checks |
| **Verified Math & Physics Diagrams** | Deterministic diagram compiler (`lib/diagrams.js`) with broken freehand LLM drawing disabled by default (`ENABLE_FREEHAND_LLM_DIAGRAM=false`). | `20/20` deterministic diagram checks |
| **Operational Safety & Cost Guardrails** | 1-click TA `Flag wrong hint` queue, `< 5 min` course/global kill-switch (`lib/telemetry.js`), `DISABLE_FREE_FALLBACK=true` (blocks logging `:free` endpoints), optional LangSmith tracing (`lib/langsmith.js`), and a **SQLite-backed global daily LLM circuit breaker** (`CHF 3.00/day`, `250` non-cached calls/day, `8` max in-flight, fast-fail in `JobRunner`, `GET /api/budget`). | **`261/261`** unit & integration tests passing (`npm test`) incl. 6 circuit-breaker tests (`test/budgetBreaker.test.js`) |

**Unit Economics (Official Paid `gemini-3.5-flash` Rates, commit `827a089`):** `CHF 1.32 / 1M` input, `CHF 7.92 / 1M` output (`0.88 CHF/USD`). Measured live on Golden-30 (`110,302` in / `8,196` out, `1.7` turns/ex): **`CHF 0.007/ex`** (`CHF 0.018/ex` for full 4-turn exercises `C01–C07`; `~CHF 0.022/q` for 3-solve exams). See [eval/deterministic_verification_report.md](eval/deterministic_verification_report.md) for the Azure Switzerland North envelope (`CHF 0.005–0.032/ex`).

**Honest Current Limits:** Live user studies are warm-network `n = 10` (`n = 6` Study 1 + `n = 4` Study 2) tested on earlier models (`gemma3:12b` / `Qwen3:8B`), with `0/6` willing to pay B2C at `CHF 7–9/mo` (vs. `4/4` unpriced "Yes" in Study 2). Blind TA pedagogical grading of 20 hints and cold-student 24-hour retention are pending our pre-Spring 2027 gate. The ungraded class demo runs on Railway (`iad`, US-East) via a Cloudflare Worker proxy; **Swiss FADP hosting** (Azure Switzerland North or EPFL RCP GPUs) and professor-authorized Moodle LTI 1.3 are explicit pilot goals, not current demo hosting.

---

## 3. Quick Start (Local Run in 3 Minutes)

**Prerequisites:** Node.js `>= 20` and npm.

```bash
git clone <repo-url>
cd AIPM_project
npm install
cp .env.example .env
# Add your GEMINI_API_KEY_1 (and optional ACCESS_CODE) to .env; never commit .env
npm start
# Open http://localhost:3000
```

### Run Tests & Evaluations

```bash
# Full offline unit & integration test suite (261 tests, no API key required)
npm test

# Full offline deterministic suite (Suites A-E, 73 checks) + unit tests
node scripts/eval-all.js

# Live LangSmith-logged evaluations (require GEMINI_API_KEY_1; optional LANGSMITH_API_KEY)
npm run eval:langsmith:live   # Golden-30 bilingual Socratic & anti-leak suite
npm run eval:heldout:15       # One-shot unseen 15 vs. vanilla Gemini baseline
npm run eval:platform:live    # 26-case full-platform live feature & infra suite
```

### Security & Environment Variables
- `.env` is gitignored and never tracked in version control. Only `.env.example` is committed.
- `ACCESS_CODE` protects all API routes and requires the user to unlock the UI.
- `DAILY_BUDGET_CHF` (default `3`), `DAILY_MAX_LLM_REQUESTS` (default `250`), and `MAX_IN_FLIGHT_LLM` (default `8`) enforce the global daily circuit breaker in `lib/llm.js` and `server.js`. Check live usage with `GET /api/budget` (requires `x-access-code`).
