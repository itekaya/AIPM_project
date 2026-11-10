# Tutor canvas

A handwriting canvas that runs in a laptop browser. Type a message, write on the page, paste an image, or circle part of the page, then press send. A tutor replies on the page in handwriting-style text that appears word by word, sometimes with a small diagram.

Nothing is saved. Refreshing the page clears everything.

## Quick start

Requires [Node.js](https://nodejs.org) 20 or newer and at least one free API key from [OpenRouter](https://openrouter.ai/keys) or [Groq](https://console.groq.com/keys).

```
git clone <repo-url>
cd AIPM_project
cp .env.example .env        # on Windows (cmd): copy .env.example .env
```

Open `.env` and replace at least one `PUT_..._KEY_HERE` with a real key (one key from either provider is enough), then:

```
npm start
```

Open http://localhost:3000. The first run installs dependencies automatically. `.env` is ignored by git, so your keys are never committed.

## Setup details

1. In `.env`, any number of keys per provider is allowed. To add one, add a new numbered line (for example `GROQ_API_KEY_4=...`) and restart the server. Values that are empty or start with `PUT_` are ignored. `PROVIDER_ORDER=openrouter,groq` sets which provider is tried first.

2. The model ids in `config.js` are already set (a free OpenRouter model and a Groq model), and both must accept images. Change them there if a model is retired. A provider whose model starts with `PUT_` is not called, and the key panel shows "OpenRouter model not set in config.js".

   `extraBody` adds request fields for one provider only. Groq is set to `reasoning_effort: "none"` so that `qwen/qwen3.8-27b` answers without a thinking phase that would use up the token limit.

3. Optionally, add provider error text that should count as a quota error to `rateLimitErrorPatterns` in `config.js`.

## Troubleshooting

- `Cannot find module 'express'`: run `npm install`, then `npm start` again.
- `EADDRINUSE` / port 3000 in use: change `port` in `config.js`.
- The page says keys are missing: check that `.env` exists in the project folder (not just `.env.example`) and contains a real key.
- Replies fail with 429 on a free model: the model is often busy for everyone; add more keys or retry.

## Run

```
npm start
```

If `node_modules` is missing, this runs `npm install` first. It then starts the server at http://localhost:3000. To open the browser automatically, set `openBrowserOnStart: true` in `config.js`. The port is also set there.

The server starts without `.env` or model ids. The page then says what is missing.

`npm test` runs the tests. They need no network access and no real keys.

## Deploy online (Render)

The app can run as a website on Render's free plan, so test participants only need a link.

1. Push this repository to GitHub.
2. On render.com, sign in with GitHub, choose **New > Blueprint**, and select this repository. Render reads `render.yaml` and creates one free web service.
3. When asked, enter `GROQ_API_KEY_1` (your Groq key) and `ACCESS_CODE` (a code you give to participants).
4. After the first deploy, open the `https://...onrender.com` address and enter the access code.

Every push to `main` deploys again. To add more keys later, add `GROQ_API_KEY_2`, ... under the service's **Environment** tab.

How it behaves online:

- Render sets `PORT`. The server then listens on all interfaces and uses the visitor's real IP for the limits below.
- Keys, `PROVIDER_ORDER` and `ACCESS_CODE` are read from environment variables when there is no `.env` (values in `.env` win when both exist).
- With `ACCESS_CODE` set, `/api/tutor` and `/api/keys/status` answer only requests that send the code. The page asks for it once and keeps it in the browser.
- Each visitor (IP address) can send `rateLimit.tutorPerWindow` messages and try `rateLimit.accessAttemptsPerWindow` codes per `rateLimit.windowSeconds` (see `config.js`).
- A free Render service sleeps after about 15 minutes without visits and takes about a minute to wake up. Open the link a minute before a test session.
- The server log on Render prints a warning if `ACCESS_CODE` is not set.

## Use

- Type in the message box at the bottom and press Enter (Shift+Enter for a new line). Anything works, including a plain "hello".
- Pen (P) writes, Move (M) drags images, Eraser (E) removes whole strokes, and Lasso (S) circles a region. Undo is also Ctrl+Z. A pen's eraser button erases with any tool.
- Paste an image with Ctrl+V (Cmd+V on a Mac). To move an image, pick the Move tool and drag it. The other tools write on an image as usual. Drag its bottom-right corner to resize it.
- Send includes everything pending: the typed text, any handwriting written since the last send, and the circled region (shown as chips above the message box). Ctrl+Enter also sends while the page has focus. Remove the circled region with the x on its chip.
- The conversation is kept until you press Clear (trash icon), which also clears the page.
- The API keys button in the top-right shows each key's state and the tokens it has used since the server started (total, input, output, and number of requests), as reported by the provider in each response. Its dot is green when a key is usable. The server log also prints the tokens used by each request.

## Key switching

- All keys go into one ordered list: by `PROVIDER_ORDER`, then by key number. Each request uses the earliest available key. A key stays in use until it fails. There is no round-robin.
- Key messages explain the failure in plain words (what the HTTP code means, and the provider's own message). Note that a 429 on a free OpenRouter model is often the model being busy for everyone, not your key running out.
- A rate-limit or quota error (HTTP 429, or a response body matching `rateLimitErrorPatterns`) marks the key as rate-limited (shown as "rate-limited" in the panel), and the same request is retried right away on the next key. The cooldown comes from the `Retry-After` header when present. Otherwise, it is the time until the next UTC midnight if the error mentions a daily limit, or `defaultRateLimitCooldownSeconds`.
- HTTP 401, 402 or 403 marks the key as invalid until the server restarts.
- A 5xx or network error is retried once on the same key, then the request moves to the next key. The key is not marked, so the next request tries it again.
- When its cooldown ends, an exhausted key becomes available again and is preferred over later keys.
- If no key is available, the error says when the earliest one becomes available.
- Keys are never logged or sent to the browser. Logs and the UI use labels such as "OpenRouter key 2". The panel in the bottom-right corner polls `GET /api/keys/status` and shows each key's state. Each tutor response includes `meta` with the provider, the key number, and any switches made during the request.

## Decisions where the specification left room

- Other 4xx errors (for example 404 "No endpoints found that support image input", or 400 for an unknown model id) mean the provider rejected the request itself, so the remaining keys of that provider are skipped for this request and the next provider is tried. The keys are not marked. If every provider rejects the request, the provider's message is shown.
- Images only move with the Move tool, so that circling or writing over an image never moves it by accident.
- Tutor replies are placed by scanning the free space around what you wrote (a coarse grid of the page) and trying several shapes of the same reply, narrow or wide and with the diagram beside or under the text. The spot closest to your writing wins, favouring below or beside it, gaps next to images, and not making the page longer.
- Token counts are kept in memory and reset when the server restarts. A response without a `usage` field counts as a request with no tokens and is marked with * in the panel.
- Pen strokes are smoothed and drawn as a filled outline with rounded ends. With a pen, the width follows pressure; with a mouse, the line thins slightly when drawing fast.
- The tutor is a normal, helpful assistant for now. The reply schema is `{ student_ink_reading, reply: { text, diagram } }`.
- The conversation history is sent as text with each request. The circled region is sent as an image with every message while the lasso loop is on the page.
- Replies are revealed word by word on the client after the full response arrives; a diagram fades in once the text is complete.
- If a request fails, the typed message is removed from the page and put back into the message box.
- Above each reply to handwriting, a small line shows what the tutor read ("Read as ..."), so misreadings are visible.
- Locally, the server listens on 127.0.0.1 only. Change `host` in `config.js` to allow access from other devices. When `PORT` is set (as on Render), it listens on 0.0.0.0.
- Keys are read from `.env`, and also from environment variables named like `GROQ_API_KEY_1` (used on Render). Values in `.env` win.
- Fonts (Caveat and Inter) load from Google Fonts. Without network access, the browser falls back to local fonts.

## Files

- `server.js`: Express server, `.env` and environment loading, access code, per-visitor limits, `/api/tutor`, `/api/keys/status` and `/api/access`
- `keyPool.js`: key pool and provider requests
- `tutor.js`: system prompt, request building, JSON extraction and validation
- `config.js`: provider endpoints, model ids, and settings
- `public/`: `index.html`, `app.js` (composer and conversation), `canvas.js` (board, input, tools), `render.js` (drawing and crops), `keyPanel.js`, `access.js` (access code prompt), `styles.css`
- `test/`: key pool, tutor, server, and access tests
- `render.yaml`: Render Blueprint for the free web service
