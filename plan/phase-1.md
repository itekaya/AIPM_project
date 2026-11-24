# Phase 1: Local persistence, courses, notebooks, pages

Read with: `plan/architecture.md` (§3 storage, §4 page document, §8 endpoints, §9 frontend, §11 tests).

## Goal
Nothing is lost on refresh. The user has courses → notebooks → pages. The existing canvas becomes the page view, autosaved to a local SQLite database; pasted images are stored as files.

## Prerequisites
None (first phase). Current code as described in CLAUDE.md.

## New dependency
`better-sqlite3` (latest major, add to `dependencies`). Justification for CLAUDE.md §2: synchronous, fast, zero-config embedded SQL database with prebuilt binaries for Windows/macOS/Linux on Node 20; `node:sqlite` needs Node ≥ 22.

## Files

### Create
| File | Content |
|---|---|
| `lib/ids.js` | `newId(prefix)` (A§3.1). |
| `lib/db.js` | `openDb(file)`, `migrate(db)`, `tx(db, fn)` (A§3.1). |
| `lib/migrations.js` | `MIGRATIONS = [{ id: 1, phase: "1", sql: <Phase-1 DDL from A§3.4> }]`. |
| `lib/storage.js` | `openStorage({dataDir})`, `openTestStorage()` (A§3.3). Creates `dataDir` and `dataDir/files`. |
| `lib/blobs.js` | `putBlob(storage, buffer, mime)`, `blobPath(storage, sha)`, `blobUrl(sha)`. Allowed mimes now: `image/png → png`, `image/jpeg → jpg`, `image/webp → webp` (Phase 2A adds pdf/pptx/docx). sha256 of the bytes; write to a temp file then `renameSync` (atomic). Insert row with `INSERT OR IGNORE`. |
| `lib/courses.js` | Repository (all functions take `db` first): `listCourses`, `createCourse(db, {title})` (creates "Notebook 1" with one empty page, in one transaction; returns `{course, notebook, page}`), `getCourse`, `renameCourse`, `deleteCourse`, `createNotebook(db, courseId, {title})` (also one page), `renameNotebook`, `deleteNotebook` (refuses to delete the last notebook of a course: returns error), `createPage(db, notebookId, {after})` (position = after.position+1, shifts following pages; default at the end; title `""`), `getPage(db, id)` → page with parsed doc + `prevId`/`nextId` in the same notebook, `savePage(db, id, {rev, doc, title})` → `{ok:true, rev}` or `{ok:false, conflict:true, rev}`, `updatePageMeta(db, id, {title, mode})` (mode ∈ ask/explain), `deletePage` (refuses last page of a notebook), `validatePageDoc(doc)` → `{ok, value|error}`. Row → camelCase mapping. `updated_at` of the course is bumped when any of its pages is saved. |
| `routes/courses.js` | `coursesRouter({storage})`: the Phase-1 rows of A§8 except blobs. 400 on bad input, 404 when not found. Titles: trimmed, 1–120 chars. |
| `routes/blobs.js` | `blobsRouter({storage})`: `POST /api/blobs` with `express.raw({ type: ["image/png","image/jpeg","image/webp"], limit: "15mb" })` → `{sha, url}`; `GET /files/:sha` (A§3.2). |
| `public/api.js` | `api()` wrapper (A§9), `uploadBlob(blob) → {sha, url}`. |
| `public/strings.js` | `S` constants (A§9): app name "Tutor", course/notebook/page labels, all toasts currently hardcoded in `app.js`, save status texts ("Saved", "Saving…", "Not saved, retrying…"), empty states ("No courses yet. Create one to start."). |
| `public/shell.js` | Hash router + course list view + course view (A§9). Exports `startShell({ openPage })`. Course list: cards with title, last updated, "New course" button (prompt dialog via a small inline form, not `window.prompt`), rename/delete in a "⋯" menu (delete asks with an inline confirm, not `confirm()`). Course view: notebooks as sections, each listing pages ("Page 1", "Page 2" when title empty) with "+ Page"; "+ Notebook"; clicking a page navigates to `#/p/<id>`. Empty hash: if `localStorage.lastPageId` exists and loads, go there; otherwise `#/`. |
| `public/pageView.js` | `createPageView({ board, onPageLoaded })`: `open(pageId)` (GET page; `board.load(doc)`; sets breadcrumb; remembers `lastPageId`), autosave (below), prev/next/new-page buttons, title editing in the breadcrumb (contenteditable span, saved through PATCH on blur/Enter). |
| `test/helpers.js` | A§11 helpers. |
| `test/db.test.js`, `test/courses.test.js`, `test/pagesApi.test.js` | See Tests. |

### Modify
| File | Change |
|---|---|
| `package.json` | add `better-sqlite3`; add the new test files to `"test"`. |
| `scripts/ensure-deps.js` | Run `npm install` when **any** dependency listed in package.json is missing from `node_modules` (not only when the folder is missing). |
| `.gitignore` | add `data/`. |
| `config.js` | add `dataDir: "data"`. |
| `server.js` | `createApp({..., storage})` (A§3.3); mount `coursesRouter`, `blobsRouter` (courses router behind `requireCode`; `GET /files/:sha` also behind `requireCode`? **No**: images are loaded by `<img>`/`Image()` which cannot send headers. `/files/:sha` is public; shas are unguessable). `main()` opens `openStorage({ dataDir: path.resolve(ROOT, config.dataDir) })` and logs `Data folder: <path>`. Remove the hosted-mode warning text about Render; keep `PORT`/`HOST` env support. |
| `render.yaml` | **Delete** (data on Render's ephemeral disk would be lost silently). |
| `public/index.html` | Add `<section id="view-courses" hidden>` and `<section id="view-course" hidden>` before `<main id="scroller">`; wrap the page UI (`#scroller`, `.topbar`, `#key-panel`, `.composer-wrap`) in `<div id="view-page" hidden>`. Add to the topbar, left of the dock: a breadcrumb `<nav id="crumbs">` with a back button (to `#/c/<courseId>`), course title, page title (editable), prev/next/new-page buttons and a save status `<span id="save-status">`. Add `<div id="overlay"></div>` inside `#sizer` (used from Phase 3). |
| `public/styles.css` | Styles for the two list views (simple cards, Inter font, same palette), breadcrumb, save status. Must remain usable on iPad (touch targets ≥ 40 px). |
| `public/canvas.js` | See "Board changes". |
| `public/app.js` | Becomes the page-view controller: creates `Board` with `uploadImage` and `onChange`, creates `pageView`, calls `startShell({ openPage: pageView.open })`. Conversation history: `state.history` is loaded from `doc.history` on page open and written back into the doc on save (see below). `clearAll` also clears `history`. Replace hardcoded toast strings with `S.*`. Show the view sections according to the route. |
| `README.md` | Persistence: data folder location, how to back it up (copy `data/`), how to reset (delete it). Remove Render deploy section. |
| `CLAUDE.md` | See "CLAUDE.md updates". |

## Board changes (`public/canvas.js`)
- Constructor option `uploadImage = null` (async `(blob) → {sha, url}`).
- `serialize()` → page doc (A§4) **plus** `history` (passed in by app.js; Board doesn't own it — implement as `serialize(extra = {})` returning `{ v: 1, strokes, images, items, ...extra }`):
  - strokes: only `tool === "pen"`; map to `{ id, tool, width, sent: Boolean(s.sent), points: s.points.map(p => ({ x: r1(p.x), y: r1(p.y), p: r2(p.p), t: p.t })) }`.
  - images: `{ id, blob, x, y, w, h, source }` (skip images without `blob`, i.e. still uploading).
  - items: `{ id, kind, x, y, w, h, ops, content }` (drop `write`, `author`).
- `load(doc)`: resets `images/strokes/tutorItems/undoStack/selection/waitingAt/gesture`, scrolls to top, sets `nextId = 1 + max(all ids)`, strokes get `author: "user"`, images create `img = new Image(); img.src = blobUrl(blob)` and `img.decode().then(() => this.requestRender())` (draw code must skip images whose `img.complete` is false), items are pushed as-is (no `write` → drawn fully). Then `ensureHeight(contentBottom())`, `requestRender()`. Does **not** call `onChange` (so loading doesn't trigger a save).
- `pasteImage(blob)`: after decoding and placing (as today), if `uploadImage` is set: `item.uploading = true`; call it; on success `item.blob = sha; delete item.uploading; this.onChange()`; on failure remove the image (and its undo entry) and `onMessage(S.imageUploadFailed)`.
- `addTutorReply(reply, reading, anchor)`: store `item.content = { mode: "ask", reading, text: reply.text, diagram: reply.diagram }`. `addUserNote(text, ...)`: `item.content = { text }`.
- Call `this.onChange()` after: paste (after upload success), image move/resize (already in pointerUp), `addTutorReply`, `addUserNote`, `removeItem`, `clear`, `undo` (already), erase (already). Avoid double calls where they exist already.

## Autosave (`public/pageView.js`)
- `board.onChange` → `markDirty()`. Debounce 1500 ms → `save()`.
- `save()`: if a save is in flight, mark `pendingAgain` and return. Body `{ rev, doc: board.serialize({ history: state.history }) }`. On 200: `rev = res.rev`, status "Saved". On 409: toast `S.pageChangedElsewhere`, reload the page (`open(pageId)`). On network/5xx: status "Not saved, retrying…", retry after 5 s.
- Before switching page (`open(otherId)`) and on `visibilitychange → hidden`: flush immediately (await if switching; fire-and-forget with `keepalive: true` when hidden; if the body is > 60 KB skip keepalive and just call fetch).
- While the tutor is writing a reply, saving is fine (ops are complete; only the animation is in progress).
- `history` handling: `state.history` is pushed in `applyResult` as today, then `markDirty()`. On page open `state.history = doc.history ?? []`. (Phase 3 replaces this with the `turns` table and deletes `doc.history`.)
- `validatePageDoc` on the server: `v === 1`; arrays present; each stroke has ≤ 20 000 points; ≤ 5 000 strokes; images reference an existing blob sha (check with `blobPath`; unknown sha → reject 400); `history` optional array ≤ 200 entries of `{student, tutor, had_diagram}` strings ≤ 8000 chars; unknown top-level keys are dropped. Return 413 if the JSON body is > 8 MB (`express.json({ limit: "8mb" })` on the pages route).

## Endpoints
Phase-1 rows of A§8. Response shapes:
- `GET /api/courses` → `{ courses: [{ id, title, notebookCount, pageCount, updatedAt }] }` ordered by `updated_at DESC`.
- `POST /api/courses` → `{ course, notebook, page }` (201).
- `GET /api/courses/:id` → `{ course, notebooks: [{ id, title, position, pages: [{ id, title, position, kind, updatedAt }] }] }`.
- `GET /api/pages/:id` → `{ page: { id, notebookId, courseId, courseTitle, notebookTitle, title, kind, mode, rev, doc }, prevId, nextId }`.
- `PUT /api/pages/:id` → `{ rev }` | 409 `{ error, rev }`.
- `POST /api/notebooks/:id/pages` → `{ page }` (201).

## Tests
- `test/db.test.js`: migrate on a fresh DB sets `user_version` = number of migrations; running `migrate` twice is a no-op; foreign keys on (deleting a course deletes notebooks and pages).
- `test/courses.test.js` (repository, temp storage):
  - createCourse creates 1 notebook + 1 page with the empty doc.
  - createPage with `after` inserts at the right position and shifts others; prev/next ids correct.
  - savePage with the current rev succeeds and increments rev; with a stale rev returns conflict and does not change the doc.
  - deletePage refuses the last page; deleteNotebook refuses the last notebook.
  - validatePageDoc: accepts a minimal doc; rejects wrong `v`, too many points, an unknown blob sha; drops unknown keys; accepts `history`.
- `test/pagesApi.test.js` (HTTP via `startApp`):
  - POST course → GET course lists notebook and page.
  - PUT page with a stroke, then GET returns the same doc; stale PUT → 409.
  - POST /api/blobs with a tiny PNG → `{sha, url}`; GET `/files/<sha>` returns the bytes with `image/png`; same bytes twice → same sha, one row; wrong content-type → 415 (express.raw ignores it → respond 415 "Only PNG, JPEG or WebP images").
  - Access code: with `ACCESS_CODE` set, `GET /api/courses` without the header → 401; `/files/:sha` works without it.
- Existing tests still pass (createApp without `storage` uses temp storage).

## CLAUDE.md updates
- §1: remove "Nothing is persisted"; describe courses → notebooks → pages and autosave; remove "deployed on Render".
- §2: add better-sqlite3 with justification; remove Render deploy line.
- §3: new files (`lib/*`, `routes/*`, `public/api.js`, `strings.js`, `shell.js`, `pageView.js`, `test/helpers.js`), delete `render.yaml`.
- §4: new subsection "4.6 Persistence" (storage, page doc format, autosave, 409 policy, `/files`). §4.1 step 1: history comes from the page doc.
- §5: `dataDir`.
- §6: new test files.
- §7: replace "No persistence" decision with "Local persistence in `data/` (SQLite + content-addressed files); undo history and lasso are not saved".
- §9: add "never commit `data/`".

## Done when
- `npm test` passes.
- Manually: create a course, open its page, draw, paste an image, ask the tutor, refresh the browser → everything is there (reply drawn fully without animation, image in place). Add a page, navigate prev/next, rename the page; restart the server → still there.
- `data/` is gitignored and `render.yaml` is gone.

## Session policy
**CLEAR** after this phase. Phase 1B works on the server LLM layer (keyPool, prompts, jobs), not on the frontend files loaded here.

## Deviations
- `public/pageView.js` is named `public/pageController.js`: an ad blocker blocks any URL containing "pageview", which broke the app. The factory is still `createPageView`.
- `startShell({ openPage, leavePage })` also takes `leavePage` (flush before leaving the page view). The shell shows and hides the three views itself.
- The course view also has notebook rename/delete and page delete controls (inline confirm).
