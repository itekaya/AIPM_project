# Tutor Canvas — Hint-First AI Study Tutor (EPFL CS-500 · Group 2)

> **Your course, your notebook, a tutor that gives hints — never full solutions.**

Tutor Canvas is a course-grounded Socratic AI study tutor built for EPFL Bachelor STEM students (Analysis I, Physics I). Students can study in **two fair input modes backed by the exact same hint engine**:

- **Mode A — Laptop + 1-Click Photo-Snap (`/`):** Type a question, paste (`Ctrl+V` / `Cmd+V`), or upload a photo of a handwritten notebook page.
- **Mode B — Tablet + Stylus Canvas (`/?mode=stylus`):** Write equations directly on the infinite canvas with Apple Pencil / stylus / mouse, circle work, and receive handwritten-style hints directly on the page.

### Current Build Status (`crossover-mvp-v2` → `main`)

| Area | Status in Current Build |
|---|---|
| **Socratic Hint Ladder** | Hard cap `MAX_HINTS=3` (`Hint 1/3 → 2/3 → 3/3`) + **Post-Hint-#3 Worked Analogous Example & 1-Step Solo Mastery Check** (never spoils the original problem). |
| **Mode A / Mode B Parity** | Clean top-right toggle (`Laptop + Photo` ↔ `Stylus Canvas`) sharing the exact same LLM prompt, hint state machine, and course grounding. |
| **Broken Diagram Kill-Switch** | `ENABLE_FREEHAND_LLM_DIAGRAM=false` by default (hard-disables broken LLM freehand physics sketches caught on A6 Slide 13; cuts input tokens by **30%**). |
| **Student Fallback & Privacy** | 1-click **`⚑ Flag wrong hint`** button on every reply; `DISABLE_FREE_FALLBACK=true` by default so OpenRouter `:free` training/logging endpoints do not silently fire; zero student PII stored. |
| **Live Telemetry (`/?metrics=1`)** | SQLite Migration 12 + `data/telemetry.jsonl` + live popover tracking `ttft_ms`, `p50/p95` latency, tokens, estimated CHF/exercise, `hint_level`, `input_mode`, and flags (`is_internal=0` keeps eval runs isolated). |
| **Automated Tests & Evals** | **`210 / 210`** unit tests passing (`npm test`); live `N=30` EN/FR `v1 → v2` eval (`10% → 96.7%`, `0/27` direct answer leaks, `0/108` errors). |
| **Known P0/P1 Sprint Backlog** | Tracked openly in [**GitHub Issues**](https://github.com/itekaya/AIPM_project/issues) (fast cloud latency, French→English lock & EPFL `v'` notation, desktop webcam/QR photo capture, LaTeX rendering, live slide citations). |

---

## 1. Quick Start in 3 Minutes (Mac / Windows / Linux)

**Prerequisites:** [Node.js 20+](https://nodejs.org) (`node -v` should show `v20.x` or newer) and Git.

```bash
git clone https://github.com/itekaya/AIPM_project.git
cd AIPM_project
git pull origin main
npm install
cp .env.example .env    # Windows cmd: copy .env.example .env
```

Next, open `.env` and pick **Option A (recommended for live student sessions)** or **Option B (100% free local offline dev/evals)**:

### Option A — Fast Cloud API (Recommended for Live Student Testing · ~1–2 s replies)

Use a **Groq** key (recommended — `qwen/qwen3.8-27b`, ~`CHF 0.001`/exercise, ~`CHF 1.76` per 100-student pilot) or a paid **OpenRouter** key:

```env
# IMPORTANT: keyPool.js requires the numbered _1, _2, ... suffix!
GROQ_API_KEY_1=gsk_your_real_groq_key_here
PROVIDER_ORDER=groq

# Safety & pilot defaults (recommended)
ENABLE_FREEHAND_LLM_DIAGRAM=false
DISABLE_FREE_FALLBACK=true
```

> **Note on the `_1` suffix:** `keyPool.js` scans numbered keys (`GROQ_API_KEY_1`, `GROQ_API_KEY_2`, `OPENROUTER_API_KEY_1`, ...). A bare `GROQ_API_KEY=...` without `_1` will be ignored! Empty values or values starting with `PUT_` are ignored.
>
> **Paid OpenRouter alternative:** Set `OPENROUTER_API_KEY_1=sk-or-...`, set `PROVIDER_ORDER=openrouter,groq`, and point `config.models.tutor` in `config.js` to a paid multimodal model (e.g. `openai/gpt-4o-mini` or `google/gemini-2.5-flash`) because `DISABLE_FREE_FALLBACK=true` intentionally blocks `:free` data-logging endpoints.

### Option B — 100% Free Local Offline Mode via Ollama (`CHF 0` API cost)

Great for **offline engineering, unit/smoke testing, and running the `N=30` eval harness** with zero API spend.

1. Install [Ollama](https://ollama.com/download) and pull a multimodal vision model:
   ```bash
   ollama pull gemma3:12b          # Higher quality (8.1 GB) — used for our N=30 eval
   # or faster lighter vision option on 16 GB laptops:
   # ollama pull qwen2.5vl:7b
   ```
2. Configure `.env`:
   ```env
   PROVIDER_ORDER=ollama
   OLLAMA_API_KEY_1=ollama
   OLLAMA_MODEL=gemma3:12b
   OLLAMA_ENDPOINT=http://127.0.0.1:11434/v1/chat/completions
   REQUEST_TIMEOUT_SECONDS=180

   ENABLE_FREEHAND_LLM_DIAGRAM=false
   DISABLE_FREE_FALLBACK=true
   ```

> **Latency warning for live student testing:** On an Apple M3 16 GB laptop (100% GPU), local `gemma3:12b` averages `p50 = 30.9 s` and `p95 = 66.2 s` per turn (13× over our `≤ 5.0 s` live UX target). Use **Option A (Cloud)** whenever sitting with real students; use **Option B (Ollama)** for offline dev and automated evals!

### Start the Server

```bash
npm start
```

Open **`http://localhost:3000`**. Everything is stored locally in `data/` (`app.db` + `files/`), which is gitignored — there are no student accounts and zero emails/PII stored.

---

## 2. App URLs & Modes

| URL | What It Opens |
|---|---|
| `http://localhost:3000/` | **Mode A — Laptop + 1-Click Photo-Snap** (default student view; clean UI with Debug/API-key buttons hidden) |
| `http://localhost:3000/?mode=stylus` | **Mode B — Tablet + Stylus Canvas** (pen, eraser, lasso, move toolbar + cursive ink replies directly on canvas) |
| `http://localhost:3000/?metrics=1` | Shows the **Live Telemetry Popover** pill (`p95` latency, estimated `CHF`/exercise, flagged hints, per-mode counts) |
| `http://localhost:3000/?debug=1` | Reveals developer **API keys**, **Usage**, and **Debug** inspector controls (hidden from students by default) |
| `http://localhost:3000/?mode=stylus&metrics=1` | Combine flags freely during facilitator-observed sessions |

---

## 3. Step-by-Step Guide: Running Live 1-on-1 Student Tests

Everything below lets any teammate run additional **Cycle 2 cold EPFL campus walk-up sessions** cleanly and consistently.

### Step 3A — Expose Your Laptop to a Student's iPad or Phone over HTTPS

Mobile Safari (iPad/iPhone) and Android Chrome **require HTTPS** for camera/webcam capture and reliable cross-device testing.

**Recommended (zero-config HTTPS via Cloudflare Tunnel):**

```bash
# Terminal 1 — protect the public tunnel with a simple session code in .env (optional):
# ACCESS_CODE=epfl2026
npm start

# Terminal 2 — create an instant HTTPS URL pointing to your local server:
brew install cloudflared                       # macOS (or download binary on Windows/Linux)
cloudflared tunnel --url http://127.0.0.1:3000
```

Share the printed `https://*.trycloudflare.com` link with the student's iPad (open `https://<tunnel>/?mode=stylus` on their iPad and `http://localhost:3000/` on the laptop).

**Alternatives:**
- **ngrok:** `ngrok http 3000` (also gives instant HTTPS).
- **Same Wi-Fi / Phone Hotspot (HTTP only — no browser camera API on iOS Safari):**
  ```bash
  HOST=0.0.0.0 npm start
  ```
  Then open `http://<your-laptop-local-ip>:3000` on the iPad (set `ACCESS_CODE=...` in `.env` whenever listening on `0.0.0.0`!).

### Step 3B — Preload 1 Real EPFL Chapter PDF (Takes < 3 s Offline)

Before a session, preload a professor-authorized EPFL chapter PDF so course grounding and the slide picker work immediately (zero LLM cost during preload when using `--fast-text-only`):

```bash
node scripts/preload-course.js \
  --pdf /path/to/EPFL_Analysis_I_Chapter.pdf \
  --title "EPFL Analysis I (MATH-101)" \
  --fast-text-only
```

Restart `npm start` (or refresh the browser) and open the preloaded course notebook.

### Step 3C — Run a 15-Minute 1-on-1 Crossover Session

1. **Assign Participant ID & Cell** (anonymized `P07`, `P08`, ... — **never log names, emails, or Sciper IDs**):
   - **Cell 1 (Own-Stylus STEM students):** Own Laptop (Mode A) vs. Own Tablet + Stylus (Mode B), counterbalanced (`Odd IDs: A → B`, `Even IDs: B → A`).
   - **Cell 2 (Non-Stylus students):** Laptop-Typed (Mode A) vs. Paper + Photo-Snap (Mode A photo upload), counterbalanced.
2. **Protocol (15 minutes total — full EN/FR script & matched Analysis I integrals live in the project `Test_Kit/` folder):**
   - **0–2 min · Past-Behavior Desk Audit:** Log what devices are already open on their desk and what AI tool they used on their last stuck homework problem.
   - **2–9 min · Counterbalanced Crossover (3.5 min Task 1 + 3.5 min Task 2):** Matched integration-by-parts exercises (`∫ x·e^(2x) dx` and `∫ x·cos(3x) dx`). Stay silent — tally friction/confusion tags live (`Hint too slow`, `Hard to type math`, `UI unclear`, `OCR misread`, `Photo snap awkward`, `FR→EN / notation mismatch`, `Math accuracy`).
   - **9–12 min · Free-Choice Task 3 + 60 s Closed-AI Solo Check:** Place both modes side-by-side for Task 3 (`∫₁ᵉ x·ln(x) dx`) and log which device they physically reach for. Then close the AI completely for a **60-second solo check** (`∫ x·sin(2x) dx`) to verify real learning transfer.
   - **12–15 min · 24 h Commitment, Honest Willingness-to-Pay & 5 Short Interview Questions:** Ask whether they want a 24-hour link for **Track A (Laptop+Photo)**, **Track B (Stylus)**, or **Track C (Stick with ChatGPT)**, ask clean WTP without "free" framing, and record 1–2 consented anonymized verbatim quotes.
3. **Log Zero-PII Results:** Enter the session row in the team's `crossover_test_dashboard.html` / observer CSV (keeping `is_internal=0` telemetry visible at `/?metrics=1` and `data/telemetry.jsonl`).

---

## 4. Automated Unit Tests & `N = 30` Eval Harness

### Unit Tests (No Network, No API Keys Required)

```bash
npm test
```

Runs all **210 unit tests** across `test/*.test.js` (Socratic hint state machine, diagram kill-switch, Mode A/B parity, telemetry isolation, rate limits, ingestion, exam/flashcard engines).

### Offline Eval Schema & Detector Dry-Run

```bash
node scripts/eval-v2.js --dry-run
```

Validates all 30 EN/FR golden cases (`eval/golden_30.json`: 20 EN / 10 FR; 19 Analysis / 11 Physics across Suites A–D + 3 diagram traps) and runs deterministic leak/abstention detector checks offline.

### Live `N = 30` `v1 → v2` Benchmark Run

Start the server in Terminal 1 (`EVAL_BYPASS_RATE_LIMIT=1 npm start`), then in Terminal 2:

```bash
node scripts/eval-v2.js --variant both --base-url http://127.0.0.1:3000
```

- Sends `X-Internal-Run: 1` so eval traffic is isolated from live student metrics (`is_internal=1`).
- Compares **`v1`** (pre-patch direct-answer + freehand diagrams) vs. **`v2`** (3-hint Socratic + analogous solo check + diagram kill-switch).
- Outputs by-topic pass rates (`Analysis` / `Physics`), leak drop (`N=27`), diagram-trap checks (`3/3`), `p50/p95` latency, measured `1×` (100 students) vs. `10×` (1,000 students) operating cost in CHF, raw JSON under `eval/results/` (gitignored), and a 15-case anonymized blinded grading CSV.
- Our latest committed `gemma3:12b` benchmark report lives at [`eval/eval_v2_gemma3_12b_results.md`](eval/eval_v2_gemma3_12b_results.md).

### Blinded 2-Rater Human Grading (Cohen's κ)

Two teammates independently grade the 15 anonymized transcripts in [`eval/blinded_eval_15_gemma3_12b.csv`](eval/blinded_eval_15_gemma3_12b.csv) (`v1` and `v2` shuffled blindly):
1. Fill columns `rater1_pedagogy_pass` (`0/1`), `rater1_no_leak` (`0/1`), `rater1_language_ok` (`0/1`) — and the matching `rater2_*` columns without looking at each other's scores.
2. Compute inter-rater agreement (target **Cohen's κ ≥ 0.70**) and unblind only afterward to catch qualitative issues (like French→English drift or subtle math slips) that automated checks miss.

Legacy manual eval scripts (`npm run eval:retrieval`, `eval:exams`, `eval:explain`, `eval:review`) are documented in [`eval/README.md`](eval/README.md).

---

## 5. Architecture, Models & Data Storage

### Choosing Models (`config.js`)

Models are configured per **role** in `config.models` in `config.js`; each role is an ordered list of `{ provider, model? }` candidates tried in order of `PROVIDER_ORDER` and key number:

| Role | Used for | Needs |
|---|---|---|
| `tutor` | Student replies, reading handwriting & notebook photos | Image input |
| `vision_bulk` | Reading slide pages with figures | Image input, cheap |
| `reasoning` | Course map, exam generation & grading, Explain analysis, flashcards | Long context, strong reasoning |
| `fast` | Classification, quick judgements, spoken-answer grading | Text only, low latency |
| `embed` | Optional search embeddings (search works without it) | Embeddings endpoint |

- **How key switching works (`keyPool.js`):** Keys are tried in `PROVIDER_ORDER`, then by numeric suffix (`_1`, `_2`, ...). HTTP `429` puts only that model+key on cooldown and immediately fails over to the next key/model. HTTP `401/402/403` marks the key invalid until restart. Keys are never logged or sent to the browser.
- **Additional features in the app:** **Ask** (Socratic tutor, Pen `P` / Move `M` / Eraser `E` / Lasso `S`), **Explain** (teach an AI classmate), **Check my work** (margin feedback on worked steps), **Mock exams** (multi-solve verified), and **Flashcards** (FSRS spaced repetition + browser audio train).
- **Local persistence (`data/`):** Courses, notebooks, strokes, pasted photos, and telemetry are stored locally in `data/` (`app.db`, `files/`, `telemetry.jsonl`), which is gitignored. Stop the server and copy `data/` to back up; delete `data/` to reset.

See `CLAUDE.md` for the full file-by-file architecture and `prompts/README.md` for prompt definitions.

---

## 6. Troubleshooting & Known Sprint Backlog

| Symptom | Cause & Quick Fix |
|---|---|
| App says **"keys are missing"** | Ensure `.env` exists (not just `.env.example`) and uses the numbered suffix (`GROQ_API_KEY_1=...`, not `GROQ_API_KEY=...`), with no `PUT_` prefix. |
| **`EADDRINUSE` on port 3000** | Stop the other server or run `PORT=3001 npm start`. |
| **Replies take 30–65 seconds** | You are running local Ollama (`gemma3:12b`). Switch `.env` to **Option A (`PROVIDER_ORDER=groq`)** for live ~1–2 s replies. |
| **HTTP 429 rate limits** | Add a second key (`GROQ_API_KEY_2=...`) or wait for cooldown (check `/?debug=1` → API keys panel). During local `N=30` eval runs, start with `EVAL_BYPASS_RATE_LIMIT=1 npm start`. |
| **OpenRouter `:free` model blocked** | Expected when `DISABLE_FREE_FALLBACK=true` (Swiss FADP privacy guard). Use Groq or a paid OpenRouter model for pilots. |
| **Photo button opens Finder / Explorer on desktop** | Known P0 UX bug (`#4` below) — desktop browsers treat `<input type="file" accept="image/*" capture>` as a file dialog. Workaround: paste an image (`Ctrl+V` / `Cmd+V`) or test Photo on a phone/iPad over HTTPS. |
| **PowerPoint/Word upload refused** | Install LibreOffice (or set `ingest.libreOfficePath` in `config.js`), or export to PDF first. |
| **Scanned PDF reads slowly** | Scanned PDFs lack a text layer and go through vision page by page; use original exported slides and `scripts/preload-course.js --fast-text-only`. |

### Known Bugs & `v2.1` Pilot-Readiness Backlog

All real bugs caught across our `N=30` automated eval and Cycle 1 `N=6` live student sessions are tracked in [**GitHub Issues (`itekaya/AIPM_project/issues`)**](https://github.com/itekaya/AIPM_project/issues):

- **P0:** Local 16 GB laptop latency (`p95 = 44–66 s`) breaches `< 5 s` target → move live pilot to ZDR cloud API
- **P0:** French-to-English language drift (`9/10` FR evals, `2/2` FR users) & US `dv` vs. EPFL `v'` notation
- **P0:** Desktop Photo button opens OS Finder / File Explorer instead of webcam or phone QR capture
- **P1:** `Hint k/3` badge shows on positive confirmations (`"Parfait!"` / `"Spot on!"`)
- **P1:** Jailbreak Turn-2 stage misclassification (`C04`) & 12B math slip (`v = 2e^(2x)`)
- **P1:** Raw LaTeX (`\frac{1}{3}`) unrendered & Mode A UI clarity (`Ask|Explain`, dotted grid, iPad checkmark)
- **P1:** Welcome copy claims `"grounded in course slides"` when no PDF is loaded / add clickable slide citations
