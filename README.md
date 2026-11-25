# Tutor canvas

Your course, your handwriting, a tutor that knows both. Tutor canvas is a notebook page in your browser: you type, write with a pen (mouse, finger or Apple Pencil), paste images or circle part of the page, and the tutor answers **on the page** in handwriting, sometimes with a diagram drawn stroke by stroke. Upload your slides, exercise sheets and past exams, and the tutor, the mock exams and the flashcards all use your own course.

Everything runs on your computer. Work is saved in the `data/` folder; there are no accounts.

## Install

Requires [Node.js](https://nodejs.org) 20 or newer and at least one API key from [OpenRouter](https://openrouter.ai/keys) or [Groq](https://console.groq.com/keys) (free tiers work).

```
git clone <repo-url>
cd AIPM_project
cp .env.example .env        # on Windows (cmd): copy .env.example .env
```

Open `.env`, replace at least one `PUT_..._KEY_HERE` with a real key, then:

```
npm start
```

Open http://localhost:3000. The first run installs dependencies automatically. `.env` is ignored by git, so your keys are never committed. `npm test` runs the automated tests (no network, no real keys).

## Keys

- Any number of keys per provider: add numbered lines such as `GROQ_API_KEY_4=...` and restart. Empty values and values starting with `PUT_` are ignored. `PROVIDER_ORDER=openrouter,groq` sets which provider is tried first. Keys can also come from environment variables with the same names (`.env` wins).
- Optional `ACCESS_CODE=...` asks for a code in the browser, useful if you open the app from another device on your Wi-Fi (set `host` in `config.js` to allow that; locally it listens on 127.0.0.1 only).
- The **API keys** button (top right) shows each key's state, and the **Usage** tab shows calls, cache savings, tokens and an estimated cost per feature and model (today, 7 days, all time).

## Choosing models

Models are set per **role** in `config.models` in `config.js`; each role is an ordered list of `{ provider, model? }` candidates, and the first usable one is tried first (the next on rate limits). No code changes are needed to switch models.

| Role | Used for | Needs |
|---|---|---|
| `tutor` | replies, reading handwriting | image input |
| `vision_bulk` | reading slide pages with figures | image input, cheap |
| `reasoning` | course map, exam generation and grading, Explain analysis, flashcards | long context, strong reasoning |
| `fast` | classification, quick judgements, spoken-answer grading | text only, low latency |
| `embed` | optional search embeddings | an embeddings endpoint; search works without it |

**Free setup (default):** the models already in `config.js` (a free OpenRouter model and Groq's `qwen/qwen3.8-27b`). Add several keys per provider to ride out rate limits.

**Cheap paid setup (example):** keep the roles, set a stronger model on the heavy ones, for instance
```js
reasoning: [{ provider: "openrouter", model: "<a strong reasoning model>" }, { provider: "groq" }],
embed: [{ provider: "openrouter", model: "<an embedding model>" }]
```
A model id that starts with `PUT_` counts as not configured.

Two more knobs in `config.js`:
- `promptRoles`: route one prompt to another role, e.g. `{ exam_solve: "fast" }` sends the three independent solves of exam questions to a cheaper model. Prompt ids are listed in `prompts/README.md`.
- `pricing`: prices in USD per million tokens, e.g. `{ "groq/qwen/qwen3.8-27b": { inputPerMillion: 0.3, outputPerMillion: 0.6 } }`. Only used for the cost estimate in the Usage tab; unlisted models show as free/unknown.

## First course walkthrough

1. Press **Create my first course** on the welcome card and give it a name.
2. In the course view, drop your files into **Materials**: slides, exercise sheets, solutions, past exams, notes (PDF, PNG, JPG; PowerPoint and Word only if LibreOffice is installed, otherwise export to PDF first). Each file is read page by page in the background; progress is shown and survives a restart.
3. Wait for the **Course map** (topics and weights). The **Set up your course** guide at the top of the course walks you through it; the course has four tabs: Materials, Course map, Notebooks (the whiteboards) and Practice (flashcards and mock exams, created on demand).
4. Open a page and ask: type, write, or circle something and press send. Replies cite the slides they used (tap a chip to open the slide). The slide picker (screen icon) inserts a slide onto the page.
5. Try the other modes (below).

## Features

- **Ask:** the grounded tutor. Pen (P), Move (M) for images, Eraser (E), Lasso (S); Ctrl+Z undoes. Send includes the typed text, new handwriting and the circled region.
- **Explain:** switch to Explain, pick a topic and teach it. An AI classmate who does not know the topic asks pointed questions (it never gives the answer); **Finish** gives a teacher's summary and updates your mastery.
- **Check my work:** circle a worked solution (or just write it) and press the check button. Steps verified by calculation get a green tick; a wrong step gets a red underline and a short margin note; an orange "?" marks what could not be decided. It points at the mistake and never gives the corrected result.
- **Mock exams:** in the **Exams** panel generate a full exam, a topic exam or a quiz in the style of your past exams. Every question is solved independently several times and checked; unverifiable questions are dropped. Take the exam on a page (handwriting zones, optional timer); it is graded with partial credit and feeds your weak topics.
- **Flashcards:** the **Review cards** panel makes cards from your course and from your mistakes, scheduled with FSRS. **Review cards** is a phone-friendly page; **Train (audio)** speaks the question, listens to your spoken answer and grades it.

## Your data

Courses, notebooks, pages (strokes, replies, conversation), pasted images and uploaded files are saved automatically in `data/` (`app.db` plus `files/`), which git ignores. Pages autosave about 1.5 s after each change (the top-left shows "Saved"). **Back up** by copying `data/` (stop the server first); **reset** by deleting it. Undo history and the lasso are not saved. Cached model answers that have not been used for 180 days are removed at startup.

## Evaluation and user tests

`eval/` has manual scripts for retrieval quality, exam generation, Explain mode and Check my work (`npm run eval:retrieval`, `eval:exams`, `eval:explain`, `eval:review`); see `eval/README.md`. `docs/user-test-plan.md` is the protocol for comparing the product with a copy-paste chatbot workflow, and `node scripts/export-usage.js` writes anonymised usage counts for it.

## Troubleshooting

- `Cannot find module 'express'`: run `npm install`, then `npm start` again.
- Port 3000 in use (`EADDRINUSE`): change `port` in `config.js`.
- The page says keys are missing: check that `.env` exists in the project folder (not just `.env.example`) and contains a real key.
- **Rate limits (HTTP 429):** free models are often busy for everyone. The request moves to the next key or model right away; add more keys, or wait (the key panel shows when a key is ready again). Long jobs (reading files, building exams) pause and resume by themselves.
- **PowerPoint or Word files are refused:** install LibreOffice (or set `ingest.libreOfficePath` in `config.js`), or export the file to PDF.
- **Audio train mode:** needs `speechSynthesis` for the spoken question and `SpeechRecognition` for the spoken answer. Chrome and Edge support both; Safari supports speaking and, on recent versions, recognition; Firefox has no recognition, so you type your answers instead. Press **Start** first (browsers require a click before speaking).
- A scanned PDF reads slowly or poorly: it has no text layer, so every page goes through the vision model; use the original export when you can.

## How key switching works

- All keys form one ordered list: by `PROVIDER_ORDER`, then by key number; each request uses the earliest available key for its role. A key stays in use until it fails; there is no round-robin.
- A rate-limit or quota error (HTTP 429, or a body matching `rateLimitErrorPatterns`) puts only that model on that key on cooldown and the request retries at once on the next key or model. The cooldown comes from `Retry-After`, else the next UTC midnight for daily limits, else `defaultRateLimitCooldownSeconds`.
- HTTP 401, 402 or 403 marks the key invalid until restart. A 5xx or network error is retried once, then moves on without marking the key. Other 4xx errors mean the provider rejected the request for that model, so the next candidate is tried.
- If nothing is available the error says when the earliest slot is ready. Keys are never logged or sent to the browser; logs and the UI use labels like "OpenRouter key 2". Token counts are in memory and reset on restart (the Usage tab reads the persistent call log).

## Files

See `CLAUDE.md` for the architecture and the file-by-file layout, `IMPLEMENTATION_PLAN.md` and `plan/` for the roadmap and specs, and `prompts/README.md` for every prompt.
