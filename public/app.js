// Page-view controller: toolbar, Mode A/B parity toggle, photo-snap/paste, composer,
// Socratic tutor send flow, flag feedback, and optional ?debug=1 / ?metrics=1 panels.
// The shell (shell.js) decides which view is visible; pageController.js loads and autosaves the page.
import { Board } from "./canvas.js";
import { KeyPanel } from "./keyPanel.js";
import { renderDebug } from "./debugTab.js";
import { startActivity } from "./activity.js";
import { explainError } from "./errors.js";
import { accessHeaders, ensureAccess, onAccessDenied } from "./access.js";
import { FONTS, renderPhotoDataUrl } from "./render.js";
import { S, applyStrings } from "./strings.js";
import { api, uploadBlob, getCompanionToken, companionHeaders } from "./api.js";
import { openCompanionModal, closeCompanionModal, updateCompanionPresence } from "./companionModal.js";
import { startShell, rememberPage } from "./shell.js";
import { createPageView } from "./pageController.js";
import { createSourceChips } from "./sourceChips.js";
import { createSlideViewer } from "./slideViewer.js";
import { createSlidePicker } from "./slidePicker.js";
import { createExamPage } from "./examPage.js";
import { createExplainMode } from "./explainMode.js";
import { createReviewMode } from "./reviewMode.js";
import { createTelemetryPanel } from "./telemetryPanel.js";
import { createWebcamModal } from "./webcamModal.js";
import { createDiagramPopover } from "./diagramPopover.js";
import { takeHandoff, h } from "./ui.js";
import { createCommandPalette } from "./commandPalette.js";
import { bus } from "./deskBus.js";
import { createDesk } from "./desk.js";

applyStrings();   // fills the static HTML from strings.js before anything reads it
const $ = (sel) => document.querySelector(sel);

const urlParams = new URLSearchParams(location.search);
const DEBUG_UI = urlParams.get("debug") === "1";
const METRICS_UI = urlParams.get("metrics") === "1";
const INTERNAL_RUN = urlParams.get("internal") === "1";
const INPUT_MODE_KEY = "tutor-input-mode";

function isCanvasOnlyUrl() {
  if (new URLSearchParams(location.search).get("canvasOnly") === "1") return true;
  const hashQuery = location.hash.split("?")[1] || "";
  return new URLSearchParams(hashQuery).get("canvasOnly") === "1";
}
let canvasOnly = isCanvasOnlyUrl();

const toastEl = $("#toast");
const composer = $("#composer");
const promptEl = $("#prompt");
const sendBtn = $("#send");
const attachmentsEl = $("#attachments");
const photoChip = $("#photo-chip");
const photoThumbEl = $("#photo-thumb");
const photoNameEl = $("#photo-name");
const photoInputEl = $("#photo-input");
const photoActionsEl = $("#photo-actions");
const photoBtn = $("#photo-btn");
const webcamBtn = $("#webcam-btn");
const dropOverlayEl = $("#drop-overlay");
const diagramBtn = $("#diagram-btn");
const diagramPopoverEl = $("#diagram-popover");
const regionChip = $("#region-chip");
const inkChip = $("#ink-chip");
const toolButtons = [...document.querySelectorAll("[data-tool]")];
const coToolButtons = [...document.querySelectorAll("[data-co-tool]")];
const penColorButtons = [...document.querySelectorAll("[data-pen-color]")];
const penWidthButtons = [...document.querySelectorAll("[data-pen-width]")];
const hlColorButtons = [...document.querySelectorAll("[data-hl-color]")];
const penColorDotEl = $("#pen-color-dot");
const hlColorDotEl = $("#hl-color-dot");
const penPopoverEl = $("#pen-popover");
const hlPopoverEl = $("#hl-popover");
const undoBtn = $("#undo");
const redoBtn = $("#redo");
const coUndoBtn = $("#co-undo");
const coRedoBtn = $("#co-redo");
const zoomOutBtn = $("#zoom-out");
const zoomInBtn = $("#zoom-in");
const zoomResetBtn = $("#zoom-reset");
const zoomFitBtn = $("#zoom-fit");
const coZoomResetBtn = $("#co-zoom-reset");
const canvasOnlyPillEl = $("#canvas-only-pill");
const coSyncBadgeEl = $("#co-sync-badge");
const coExitBtn = $("#co-exit-btn");
const companionBtn = $("#companion-btn");
const companionLiveDot = $("#companion-live-dot");
const companionBtnLabel = $("#companion-btn-label");
const inputModeButtons = [...document.querySelectorAll("[data-input-mode]")];

// Public runtime config loaded from GET /api/config (safe defaults until loaded).
const appConfig = {
  enableFreehandDiagram: false,
  disableFreeFallback: true,
  maxHints: 3,
  modelLabel: "",
  modeDefault: "laptop"
};

function parseModeParam(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "stylus" || v === "b" || v === "mode_b" || v === "canvas") return "stylus";
  if (v === "laptop" || v === "a" || v === "mode_a" || v === "photo") return "laptop";
  return null;
}

function readStoredInputMode() {
  try {
    return parseModeParam(localStorage.getItem(INPUT_MODE_KEY));
  } catch {
    return null;
  }
}

const urlModeOverride = parseModeParam(urlParams.get("mode"));
const storedModePref = readStoredInputMode();

// lastItem: the most recent block on the page. The conversation itself lives in the database (per notebook).
const state = {
  mode: "ask",
  inputMode: canvasOnly ? "stylus" : (urlModeOverride || storedModePref || "laptop"),
  tool: "pen",
  penColor: "#262626",
  penWidth: 2.8,
  highlighterColor: "#FFE066",
  presence: { deviceCount: 0, ipadCount: 0 },
  pendingPhoto: null,   // { dataUrl, file, name }
  examLocked: false,
  lastItem: null,
  sending: false,
  waiting: false,
  token: 0,
  cancel: null,
  startupNoticeShown: false,
  pinnedSlides: [],      // [{documentId, page, title}] max 2: sent as regionSources with the next message
  resetHintsNext: false, // "New problem": the next turn starts a fresh hint ladder
  lastStage: null,       // last tutor turn: { hintLevel, maxHints, turnStage, guardrail, language }
  killSwitch: null       // { reason } while course staff paused the tutor
};
let reviewMode = null;    // "Check my work", created further down
let sourceChips = null;   // created further down; Board renders before that
let explainMode = null;   // created further down
let pageView = null;      // created further down
let slidePicker = null;   // created further down
const SEND_ICON = sendBtn.innerHTML;
const STOP_ICON = '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/></svg>';
let toastTimer = 0;

function showMessage(text, kind = "info") {
  clearTimeout(toastTimer);
  toastEl.textContent = text || "";
  toastEl.dataset.kind = kind;
  toastEl.classList.toggle("show", Boolean(text));
  if (text) toastTimer = setTimeout(() => toastEl.classList.remove("show"), kind === "error" ? 14000 : 3500);
}

function syncPlaceholder() {
  if (state.examLocked) {
    promptEl.placeholder = S.examTutorOff;
  } else if (state.mode === "explain") {
    if (explainMode?.hasSession()) return; // explainMode sets its topic-specific placeholder
    promptEl.placeholder = S.explainPickPlaceholder;
  } else {
    promptEl.placeholder = state.inputMode === "laptop" ? S.composerPlaceholderLaptop : S.composerPlaceholder;
  }
}

function updateComposer() {
  const hasPhoto = Boolean(state.pendingPhoto);
  const hasRegion = Boolean(board.selection);
  const hasInk = board.pendingInk().length > 0;
  const hasBoardImages = board.images.some((im) => !im.source);
  const hasCheckableInk = hasRegion ? board.strokesInSelection(board.selection).length > 0 : hasInk;
  const hasCheckableImage = hasPhoto || hasBoardImages;
  const hasPinned = state.mode === "ask" && state.pinnedSlides.length > 0;
  photoChip.hidden = !hasPhoto;
  regionChip.hidden = !hasRegion;
  inkChip.hidden = !hasInk;
  attachmentsEl.hidden = !hasPhoto && !hasRegion && !hasInk && !hasPinned;
  renderPinned();
  syncRails();
  const busy = state.waiting || board.isWriting(state.lastItem);
  const mode = busy ? "stop" : "send";
  if (sendBtn.dataset.mode !== mode) {
    sendBtn.dataset.mode = mode;
    sendBtn.innerHTML = busy ? STOP_ICON : SEND_ICON;
    sendBtn.setAttribute("aria-label", busy ? S.stopLabel : S.sendLabel);
  }
  const checkBtn = $("#check-work");
  const hasTypedWork = state.inputMode === "laptop" && promptEl.value.trim().length > 0;
  checkBtn.hidden = state.mode === "explain";
  checkBtn.disabled = state.examLocked || state.waiting || Boolean(reviewMode?.isBusy()) || !(hasCheckableInk || hasCheckableImage || hasTypedWork);
  if (photoActionsEl) photoActionsEl.hidden = state.mode === "explain";
  photoBtn.hidden = state.mode === "explain";
  photoBtn.disabled = state.examLocked || state.waiting;
  if (webcamBtn) {
    webcamBtn.hidden = state.mode === "explain";
    webcamBtn.disabled = state.examLocked || state.waiting;
  }
  if (diagramBtn) diagramBtn.disabled = state.examLocked;
  const paused = Boolean(state.killSwitch);
  composer.classList.toggle("paused", paused);
  composer.classList.toggle("thinking", state.waiting);
  sendBtn.disabled = state.examLocked || (!busy && (paused || (!promptEl.value.trim() && !hasPhoto && !hasRegion && !hasInk)));
  if (paused) checkBtn.disabled = true;
}

// ---------- pinned slides (Ask Prof Hoo from the reference drawer) ----------

function renderPinned() {
  const box = $("#pinned-chips");
  if (!box) return;
  const list = state.mode === "ask" ? state.pinnedSlides : [];
  const key = list.map((p) => `${p.documentId}:${p.page}`).join("|");
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...list.map((p, i) => h("span", { class: "chip pinned-chip" },
    h("span", { class: "pin-glyph", "aria-hidden": "true" }, "▣"),
    h("span", {}, S.lt.reader.pinned(`${p.title || S.lt.reader.slide} · p.${p.page}`)),
    h("button", { type: "button", class: "chip-x", "aria-label": S.lt.reader.unpin, onclick: () => {
      state.pinnedSlides.splice(i, 1);
      updateComposer();
    } }, "×"))));
}

function pinSlide(ref) {
  if (!ref?.documentId) return;
  const k = `${ref.documentId}:${ref.page || 1}`;
  if (!state.pinnedSlides.some((p) => `${p.documentId}:${p.page}` === k)) {
    if (state.pinnedSlides.length >= 2) {
      showMessage(S.lt.reader.pinnedLimit);
      state.pinnedSlides.shift();
    }
    state.pinnedSlides.push({ documentId: ref.documentId, page: ref.page || 1, title: ref.title || ref.documentTitle || "" });
  }
  if (state.mode !== "ask") switchMode("ask");
  updateComposer();
  promptEl.focus();
}

// ---------- Socratic rail (Ask) and Feynman bar (Explain) ----------

const STAGE_ORDER = ["concept", "hint_1", "hint_2", "hint_3", "analogous_solo_check", "completed"];

function stageIndex(st) {
  if (!st) return -1;
  if (st.turnStage === "completed") return 5;
  if (st.turnStage === "analogous_solo_check") return 4;
  const lvl = Number(st.hintLevel) || 0;
  if (lvl >= 1) return Math.min(3, lvl);
  return 0;
}

function syncRails() {
  const rail = $("#socratic-rail");
  const bar = $("#feynman-bar");
  if (rail) {
    const show = state.mode === "ask" && !state.examLocked && Boolean(state.lastStage) && !state.killSwitch;
    rail.hidden = !show;
    if (show) {
      const st = state.lastStage;
      const key = JSON.stringify([st, state.resetHintsNext]);
      if (rail.dataset.key !== key) {
        rail.dataset.key = key;
        const idx = state.resetHintsNext ? -1 : stageIndex(st);
        const L = S.lt.board;
        const chip = (label, onclick, extra = "") => h("button", { type: "button", class: `rail-chip ${extra}`, onclick }, label);
        const ask = (prompt) => () => {
          promptEl.value = prompt;
          autosize();
          updateComposer();
          promptEl.focus();
        };
        rail.replaceChildren(
          h("ol", { class: "rail-steps" }, STAGE_ORDER.map((s, i) => h("li", {
            class: `rail-step${i < idx ? " done" : ""}${i === idx ? " current" : ""}`
          }, h("span", { class: "rail-dot", "aria-hidden": "true" }), h("span", { class: "rail-label" }, L.stages[s])))),
          h("div", { class: "rail-meta" },
            st.guardrail ? h("span", { class: "rail-badge guard", title: st.guardrail }, "⛨ ", L.guardrail) : null,
            st.language ? h("span", { class: "rail-badge lang" }, String(st.language).toUpperCase()) : null),
          h("div", { class: "rail-chips" },
            idx >= 1 && idx < 4 ? chip(L.nextHint, ask(L.nextHintPrompt), "primary") : null,
            chip(L.similar, ask(L.similarPrompt)),
            chip(L.checkStep, ask(L.checkStepPrompt)),
            chip(L.newProblem, () => {
              state.resetHintsNext = true;
              showMessage(L.newProblemToast);
              updateComposer();
              promptEl.focus();
            }, "ghost")));
      }
    }
  }
  if (bar) {
    const p = state.mode === "explain" ? explainMode?.progress?.() : null;
    bar.hidden = !p;
    if (p) {
      const key = JSON.stringify(p);
      if (bar.dataset.key !== key) {
        bar.dataset.key = key;
        const L = S.lt.board;
        const pct = Math.round((Number(p.understanding) || 0) * (p.understanding > 1 ? 1 : 100));
        bar.replaceChildren(...[
          h("div", { class: "fy-meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) },
            h("span", { class: "fy-fill", style: `width:${pct}%` })),
          h("span", { class: "fy-pct mono" }, L.understanding(pct)),
          h("span", { class: "fy-chip gap" }, L.gaps(p.openGapsCount || 0)),
          h("span", { class: "fy-chip err" }, L.errors(p.openErrorsCount || 0)),
          p.readyToFinish ? h("span", { class: "fy-chip ready" }, L.readyToFinish) : null,
          (p.covered || []).length ? h("span", { class: "fy-covered" }, (p.covered || []).slice(0, 6).map((c) => h("span", { class: "fy-tag" }, String(c.name || c.label || c)))) : null
        ].filter(Boolean));
      }
    }
  }
}

// ---------- kill switch banner ----------

function setKillSwitch(ks) {
  state.killSwitch = ks && ks.enabled ? { reason: ks.reason || "" } : null;
  const banner = $("#ks-banner");
  if (banner) {
    banner.hidden = !state.killSwitch;
    $("#ks-banner-reason").textContent = state.killSwitch ? (state.killSwitch.reason || S.lt.board.ksDefault) : "";
  }
  updateComposer();
}

async function refreshKillSwitch() {
  const courseId = pageView?.getCourseId?.();
  if (!courseId) return setKillSwitch(null);
  try {
    const ks = await api(`/api/admin/killswitch?courseId=${encodeURIComponent(courseId)}`);
    setKillSwitch(ks?.killSwitch || ks);
  } catch {
    // Unknown state: do not block the student; a 503 on send still shows the banner.
  }
}

// Stops the tutor: cancels a pending answer (the message goes back into the box), or stops the
// reply being written, keeping what is already on the page.
function stop() {
  if (state.waiting) {
    state.token++;
    state.cancel?.();
    setWaiting(false);
    showMessage(S.stoppedBack);
  } else if (board.isWriting(state.lastItem)) {
    board.stopWriting(state.lastItem);
    showMessage(S.stopped);
  }
  updateComposer();
}

function setWaiting(waiting, anchor = null) {
  const changed = state.waiting !== waiting;
  state.waiting = waiting;
  if (!waiting) state.cancel = null;
  board.setWaiting(waiting ? anchor : null);
  updateComposer();
  if (changed) bus.emit("tutor:busy", { busy: waiting, mode: state.mode });
}

function onSelectionChange(selection) {
  if (selection) showMessage(S.regionCircled);
  updateComposer();
}

function syncZoomUi(cam) {
  const c = cam || board?.getCamera?.();
  const scale = Number(c?.scale ?? c?.zoom ?? 1);
  const pct = Number.isFinite(scale) && scale > 0 ? Math.round(scale * 100) : 100;
  const label = `${pct}%`;
  if (zoomResetBtn) zoomResetBtn.textContent = label;
  if (coZoomResetBtn) coZoomResetBtn.textContent = label;
}

function syncUndoRedo() {
  const canUndo = typeof board?.canUndo === "function" ? Boolean(board.canUndo()) : true;
  const canRedo = typeof board?.canRedo === "function" ? Boolean(board.canRedo()) : false;
  if (undoBtn) undoBtn.disabled = !canUndo;
  if (coUndoBtn) coUndoBtn.disabled = !canUndo;
  if (redoBtn) redoBtn.disabled = !canRedo;
  if (coRedoBtn) coRedoBtn.disabled = !canRedo;
}

const board = new Board({
  scroller: $("#scroller"),
  sizer: $("#sizer"),
  canvas: $("#board"),
  onSelectionChange,
  onMessage: (t) => showMessage(t),
  uploadImage: uploadBlob,
  onRender: () => sourceChips?.sync(),
  onCameraChange: (cam) => syncZoomUi(cam),
  onHistoryChange: () => syncUndoRedo(),
  onChange() {
    updateComposer();
    syncUndoRedo();
    pageView?.markDirty();
  }
});

// ---------- Spatial Desk: frame + linked context ----------
// The desk mounts the rail / stage / coach panes around this whiteboard and links them through deskBus.
let shellRef = null;
const desk = createDesk({
  go: (hash) => (shellRef ? shellRef.go(hash) : (location.hash = hash)),
  api,
  onOpenDocFallback: (d) => slidePicker?.show({ documentId: d.documentId, page: d.page || 1, title: d.title })
});

// In Spatial Desk mode (or distraction-free Canvas-Only mode), hide the generic desktop empty headline.
const rawBoardRender = board.render.bind(board);
board.render = function () {
  const realEmpty = Board.prototype.isEmpty.call(board);
  if (document.body.classList.contains("desk-on") || document.body.classList.contains("canvas-only")) {
    board.isEmpty = () => false;
  }
  try { rawBoardRender(); } finally { delete board.isEmpty; }
  desk.setPaperEmpty?.(realEmpty && !board.waitingAt);
};

// Opens a document page in the desk Reader (stage pane) or, without one, the reference drawer.
function openDoc(ref) {
  if (!ref?.documentId) return;
  if (desk.hasStage()) bus.emit("open-doc", { documentId: ref.documentId, page: ref.page || 1, title: ref.title || "" });
  else slidePicker?.show(ref);
}

const shaOf = (url) => String(url || "").split("?")[0].split("/").pop();

// FLIP: a ghost of the slide flies from where it was picked up (rail thumbnail) to where it landed.
function flyGhost(fromRect, item, url) {
  if (!fromRect || !item || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const cr = $("#board").getBoundingClientRect();
  const cam = board.getCamera?.() || { x: 0, y: 0, zoom: 1 };
  const zoom = Number(cam.zoom) || 1;
  const to = {
    x: cr.left + (item.x - (Number(cam.x) || 0)) * zoom,
    y: cr.top + (item.y - (Number(cam.y) || 0)) * zoom,
    w: item.w * zoom,
    h: item.h * zoom
  };
  const ghost = h("img", { class: "desk-ghost", src: url, alt: "" });
  Object.assign(ghost.style, { left: `${to.x}px`, top: `${to.y}px`, width: `${to.w}px`, height: `${to.h}px` });
  document.body.append(ghost);
  const sx = (fromRect.w || 60) / to.w;
  const sy = (fromRect.h || 40) / to.h;
  const anim = ghost.animate([
    { transform: `translate(${fromRect.x - to.x}px, ${fromRect.y - to.y}px) scale(${sx}, ${sy})`, opacity: 0.9, boxShadow: "0 4px 12px rgba(0,0,0,.4)" },
    { transform: `translate(${(fromRect.x - to.x) * 0.35}px, ${(fromRect.y - to.y) * 0.35 - 40}px) scale(${(sx + 1) / 2 * 1.04})`, opacity: 1, boxShadow: "0 40px 80px -20px rgba(0,0,0,.55)", offset: 0.55 },
    { transform: "translate(0,0) scale(1)", opacity: 1, boxShadow: "0 2px 6px rgba(0,0,0,.18)" }
  ], { duration: 620, easing: "cubic-bezier(.16,1,.3,1)" });
  anim.onfinish = anim.oncancel = () => {
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140 }).onfinish = () => ghost.remove();
  };
}

// pin: a slide (or any course image) lands on the paper, under the cursor when it was dropped there.
bus.on("pin", async (d) => {
  if (!d?.imageUrl || viewPageEl.hidden) return;
  if (state.examLocked) return showMessage(S.lt.board.examLocked);
  const source = d.documentId ? { documentId: d.documentId, page: Number(d.page) || 1 } : undefined;
  const item = await board.insertImage({ sha: d.sha || shaOf(d.imageUrl), url: d.imageUrl, naturalW: d.width, naturalH: d.height, source });
  if (!item) return;
  if (Number.isFinite(d.clientX) && Number.isFinite(d.clientY)) {
    const p = board.toDoc({ clientX: d.clientX, clientY: d.clientY });
    item.x = p.x - item.w / 2;
    item.y = p.y - item.h / 2;
    board.ensureHeight?.(item.y + item.h);
    board.requestRender();
  }
  pageView.markDirty();
  updateComposer();
  showMessage(S.slideAdded);
  requestAnimationFrame(() => flyGhost(d.fromRect, item, d.imageUrl));
});

// ask: prefill the composer (with the slide pinned as context) and send unless send:false.
bus.on("ask", (d) => {
  if (!d || viewPageEl.hidden) return;
  if (state.examLocked) return showMessage(S.lt.board.examLocked);
  if (d.ref?.documentId) pinSlide(d.ref);
  else if (state.mode !== "ask") switchMode("ask");
  if (d.prompt) {
    promptEl.value = String(d.prompt).slice(0, 2000);
    autosize();
  }
  updateComposer();
  if (d.send === false || !promptEl.value.trim()) {
    promptEl.focus();
    return;
  }
  send();
});

const STAGE_NAME = (lvl, turnStage) => {
  if (turnStage === "completed" || turnStage === "analogous_solo_check") return turnStage;
  const n = Number(lvl) || 0;
  return n >= 1 ? `hint_${Math.min(3, n)}` : "concept";
};

// tutor:turn: what the last turn looked like, for the coach (ladder, sources, explain coverage).
function emitTurn(data, mode, extra = {}) {
  const r = data?.result || {};
  const meta = data?.meta || {};
  const hintLevel = Number(r.hintLevel ?? r.hint_level ?? data?.hintLevel ?? meta.hintLevel ?? 0) || 0;
  const turnStage = r.turnStage ?? r.turn_stage ?? data?.turnStage ?? meta.turnStage ?? null;
  const ctx = bus.last("context") || {};
  const p = data?.progress || null;
  const sources = (Array.isArray(r.reply?.sources) ? r.reply.sources : [])
    .filter((s) => s && s.documentId)
    .map((s) => ({ documentId: s.documentId, page: s.page || 1, title: s.title || s.documentTitle || "", label: s.label || "", exerciseId: s.exerciseId || null }));
  bus.emit("tutor:turn", {
    mode,
    stage: mode === "explain" ? (extra.finished ? "completed" : "explain") : STAGE_NAME(hintLevel, turnStage),
    turnStage,
    hintLevel,
    maxHints: Number(r.maxHints ?? data?.maxHints ?? meta.maxHints ?? appConfig.maxHints ?? 3) || 3,
    sources,
    topicId: meta.topicId || r.topicId || ctx.topicId || null,
    topicName: meta.topicName || ctx.topicName || null,
    text: String(r.reply?.text || ""),
    studentText: extra.studentText || "",
    guardrail: meta.guardrailTriggered || null,
    language: meta.detectedLanguage || data?.detectedLanguage || null,
    understanding: p ? p.understanding ?? null : null,
    covered: p ? (p.covered || []) : null,
    openGapsCount: p ? p.openGapsCount ?? 0 : null,
    openErrorsCount: p ? p.openErrorsCount ?? 0 : null,
    turns: p ? p.turns ?? null : null,
    readyToFinish: p ? Boolean(p.readyToFinish) : null,
    score: extra.score ?? null,
    topicsToReview: extra.topicsToReview || null,
    ts: Date.now()
  });
}

// Leaving the whiteboard for Home / old course tabs tears the desk down.
window.addEventListener("lt:view-rendered", () => {
  if ($("#view-page").hidden) desk.unmount();
});

// Safari still pinch-zooms the page from a resting palm in some cases despite touch-action, through
// its own gesture events. Cancelling them keeps the page at 100%.
for (const type of ["gesturestart", "gesturechange"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

// Developer Debug drawer + bottom-left activity tray: strictly gated behind ?debug=1.
let keyPanel = { poll() {}, showSwitches() {} };
if (DEBUG_UI) {
  document.body.classList.add("debug-ui");
  const keysToggle = $("#keys-toggle");
  keysToggle.hidden = false;
  keyPanel = new KeyPanel($("#key-panel"), {
    toggle: keysToggle,
    onNotices(notices) {
      if (state.startupNoticeShown) return;
      state.startupNoticeShown = true;
      const important = notices.find((n) => n.startsWith("No API keys") || n.startsWith("No provider"));
      if (important) showMessage(important, "error");
    }
  });
  $("#key-panel [data-tabpane=activity]").append(renderDebug());
  startActivity({
    toggle: keysToggle,
    openDetails: () => {
      keyPanel.setOpen(true);
      $('#key-panel [data-tab="activity"]').click();
    }
  });
}

// Optional Live Telemetry pill & collapsible popover (?metrics=1 or Alt+M during live demos).
// Dynamically docked into the active view's top bar so zero bottom-corner floating occlusions occur.
const viewPageEl = $("#view-page");
const metricsToggleBtn = $("#metrics-toggle");

function dockMetricsToggle() {
  if (!metricsToggleBtn) return;
  let target = document.body;
  if (viewPageEl && !viewPageEl.hidden) {
    target = $("#view-page .topbar-right") || document.body;
  } else {
    const slot = [...document.querySelectorAll("[data-metrics-slot]")]
      .find((el) => !el.closest("[hidden]"));
    if (slot) target = slot;
  }
  if (metricsToggleBtn.parentElement !== target) {
    target.append(metricsToggleBtn);
  }
}

const telemetryPanel = createTelemetryPanel({
  toggleBtn: metricsToggleBtn,
  panelEl: $("#metrics-panel"),
  refreshBtn: $("#metrics-refresh"),
  getConfig: () => appConfig,
  getCourseId: () => {
    const pageCid = pageView?.getCourseId?.();
    if (pageCid) return pageCid;
    const m = location.hash.match(/^#\/c\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  },
  onVisibilityChange: () => dockMetricsToggle()
});
window.addEventListener("lt:view-rendered", dockMetricsToggle);
window.addEventListener("hashchange", dockMetricsToggle);
$("#wb-palette-btn")?.addEventListener("click", () => window.dispatchEvent(new CustomEvent("lt:palette")));
if (METRICS_UI) telemetryPanel.setVisible(true);
dockMetricsToggle();

// ---------- Mode A (Laptop + Photo) vs Mode B (Stylus Canvas) ----------

function setInputMode(mode, { persist = false } = {}) {
  const next = mode === "stylus" ? "stylus" : "laptop";
  state.inputMode = next;
  document.body.classList.toggle("mode-laptop", next === "laptop");
  document.body.classList.toggle("mode-stylus", next === "stylus");
  for (const b of inputModeButtons) b.setAttribute("aria-pressed", String(b.dataset.inputMode === next));
  board.setInputMode(next);
  syncPlaceholder();
  updateComposer();

  if (persist) {
    try {
      localStorage.setItem(INPUT_MODE_KEY, next);
    } catch {
      // Private mode or blocked storage; URL still reflects the selection.
    }
    const u = new URL(location.href);
    u.searchParams.set("mode", next);
    history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
  }
}

for (const b of inputModeButtons) {
  b.addEventListener("click", () => setInputMode(b.dataset.inputMode, { persist: true }));
}
setInputMode(state.inputMode);

// ---------- Photo-Snap / Direct Image Attachment ----------

const shortenName = (name) => {
  if (!name) return S.ui.photoAttached;
  return name.length > 22 ? `${name.slice(0, 19)}…` : name;
};

async function attachPhoto(file) {
  if (!file) return;
  try {
    const { dataUrl } = await renderPhotoDataUrl(file, 1024);
    state.pendingPhoto = { dataUrl, file, name: file.name || "" };
    photoThumbEl.src = dataUrl;
    photoNameEl.textContent = shortenName(file.name);
    updateComposer();
    showMessage(S.photoAttachedToast);
    promptEl.focus();
  } catch {
    showMessage(S.photoReadFailed, "error");
  }
}

function clearPhoto() {
  state.pendingPhoto = null;
  photoThumbEl.removeAttribute("src");
  photoNameEl.textContent = S.ui.photoAttached;
  photoInputEl.value = "";
  updateComposer();
}

const webcamModal = createWebcamModal({
  onCapture: (file) => attachPhoto(file),
  onFallbackUpload: () => {
    if (!state.examLocked && !state.waiting) photoInputEl.click();
  },
  onError: (msg) => showMessage(msg, "error")
});

const diagramPopover = diagramBtn && diagramPopoverEl
  ? createDiagramPopover({
    triggerBtn: diagramBtn,
    popoverEl: diagramPopoverEl,
    onOpen: () => slidePicker?.close?.(),
    onInsertDiagram({ diagram, assertionsPassed, meta, title, template }) {
      const anchor = nextAnchor(null);
      state.lastItem = board.addVerifiedDiagram(diagram, { title, assertionsPassed, meta, template, anchor });
      pageView.markDirty();
      updateComposer();
      showMessage(S.diagramInsertedToast);
    },
    onError: (msg) => showMessage(msg, "error")
  })
  : null;

photoBtn.addEventListener("click", () => {
  if (!state.examLocked && !state.waiting) photoInputEl.click();
});
webcamBtn?.addEventListener("click", () => {
  if (!state.examLocked && !state.waiting) webcamModal.open();
});
photoInputEl.addEventListener("change", () => {
  const file = photoInputEl.files?.[0];
  photoInputEl.value = "";
  if (file) attachPhoto(file);
});
$("#photo-remove").addEventListener("click", clearPhoto);

// ---------- tools, pen/highlighter popovers, zoom pill, iPad companion & ?canvasOnly=1 ----------

function closeToolPopovers() {
  if (penPopoverEl) penPopoverEl.hidden = true;
  if (hlPopoverEl) hlPopoverEl.hidden = true;
  document.querySelector('[data-tool="pen"]')?.setAttribute("aria-expanded", "false");
  document.querySelector('[data-tool="highlighter"]')?.setAttribute("aria-expanded", "false");
}

function toggleToolPopover(which) {
  const pop = which === "highlighter" ? hlPopoverEl : penPopoverEl;
  const other = which === "highlighter" ? penPopoverEl : hlPopoverEl;
  const trigger = document.querySelector(`[data-tool="${which}"]`);
  const otherTrigger = document.querySelector(`[data-tool="${which === "highlighter" ? "pen" : "highlighter"}"]`);
  if (!pop) return;
  const nextOpen = pop.hidden;
  if (other) other.hidden = true;
  otherTrigger?.setAttribute("aria-expanded", "false");
  pop.hidden = !nextOpen;
  trigger?.setAttribute("aria-expanded", String(nextOpen));
}

function selectTool(tool) {
  state.tool = tool;
  board.setTool?.(tool);
  for (const b of toolButtons) b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
  for (const b of coToolButtons) b.setAttribute("aria-pressed", String(b.dataset.coTool === tool));
}

function setPenColor(hex) {
  if (!hex) return;
  state.penColor = hex;
  board.setPenColor?.(hex);
  if (penColorDotEl) penColorDotEl.style.setProperty("--swatch", hex);
  for (const b of penColorButtons) {
    const active = b.dataset.penColor?.toLowerCase() === hex.toLowerCase();
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  selectTool("pen");
}

function setPenWidth(px) {
  const width = Number(px);
  if (!Number.isFinite(width) || width <= 0) return;
  state.penWidth = width;
  board.setPenWidth?.(width);
  for (const b of penWidthButtons) {
    const active = Number(b.dataset.penWidth) === width;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  selectTool("pen");
}

function setHighlighterColor(hex) {
  if (!hex) return;
  state.highlighterColor = hex;
  board.setHighlighterColor?.(hex);
  if (hlColorDotEl) hlColorDotEl.style.setProperty("--swatch", hex);
  for (const b of hlColorButtons) {
    const active = b.dataset.hlColor?.toLowerCase() === hex.toLowerCase();
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-pressed", String(active));
  }
  selectTool("highlighter");
}

for (const b of toolButtons) {
  b.addEventListener("click", (e) => {
    const t = b.dataset.tool;
    const hitSwatch = Boolean(e.target.closest(".tool-color-dot"));
    if (t === "pen" || t === "highlighter") {
      if (hitSwatch || state.tool === t) {
        selectTool(t);
        toggleToolPopover(t);
      } else {
        closeToolPopovers();
        selectTool(t);
      }
      return;
    }
    closeToolPopovers();
    selectTool(t);
  });
}

for (const b of coToolButtons) {
  b.addEventListener("click", () => selectTool(b.dataset.coTool));
}
for (const b of penColorButtons) {
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    setPenColor(b.dataset.penColor);
  });
}
for (const b of penWidthButtons) {
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    setPenWidth(b.dataset.penWidth);
  });
}
for (const b of hlColorButtons) {
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    setHighlighterColor(b.dataset.hlColor);
  });
}

document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest?.(".tool-slot")) closeToolPopovers();
});

const doUndo = () => { board.undo?.(); syncUndoRedo(); };
const doRedo = () => { board.redo?.(); syncUndoRedo(); };
undoBtn?.addEventListener("click", doUndo);
redoBtn?.addEventListener("click", doRedo);
coUndoBtn?.addEventListener("click", doUndo);
coRedoBtn?.addEventListener("click", doRedo);
$("#clear").addEventListener("click", clearAll);
$("#region-remove").addEventListener("click", () => board.dropSelection());

zoomOutBtn?.addEventListener("click", () => { board.zoomBy?.(0.8); syncZoomUi(); });
zoomInBtn?.addEventListener("click", () => { board.zoomBy?.(1.25); syncZoomUi(); });
zoomResetBtn?.addEventListener("click", () => { board.resetView?.(); syncZoomUi(); });
zoomFitBtn?.addEventListener("click", () => { board.fitContent?.(); syncZoomUi(); });
coZoomResetBtn?.addEventListener("click", () => { board.resetView?.(); syncZoomUi(); });
coZoomResetBtn?.addEventListener("dblclick", () => { board.fitContent?.(); syncZoomUi(); });

function updatePresenceUi(presence) {
  const deviceCount = Math.max(0, Number(presence?.deviceCount) || 0);
  const ipadCount = Math.max(0, Number(presence?.ipadCount) || 0);
  state.presence = { deviceCount, ipadCount };
  const live = ipadCount > 0;
  if (companionBtn) companionBtn.classList.toggle("is-live", live);
  if (companionLiveDot) companionLiveDot.hidden = !live;
  if (companionBtnLabel) companionBtnLabel.textContent = live ? S.ui.ipadLive : S.ui.ipadQr;
  if (coSyncBadgeEl) coSyncBadgeEl.classList.toggle("is-live", deviceCount >= 2 || Boolean(getCompanionToken()));
  bus.emit("companion:presence", state.presence);
  updateCompanionPresence(state.presence);
}

companionBtn?.addEventListener("click", () => {
  const pid = pageView?.getPageId?.();
  if (!pid) return;
  closeToolPopovers();
  diagramPopover?.close?.();
  slidePicker?.close?.();
  const title = $("#crumb-title")?.textContent?.trim() || S.lt.desk.studyNotes;
  openCompanionModal({
    pageId: pid,
    pageTitle: title,
    presence: state.presence,
    onPresence: updatePresenceUi
  });
});

function applyCanvasOnlyMode(active, { remountDesk = false } = {}) {
  canvasOnly = Boolean(active);
  document.body.classList.toggle("canvas-only", canvasOnly);
  if (canvasOnlyPillEl) canvasOnlyPillEl.hidden = !canvasOnly;
  if (coExitBtn) {
    const isDesktopLike = !getCompanionToken() || Boolean(window.matchMedia?.("(pointer: fine)").matches);
    coExitBtn.hidden = !canvasOnly || !isDesktopLike;
  }
  if (canvasOnly) {
    closeToolPopovers();
    closeCompanionModal();
    diagramPopover?.close?.();
    slidePicker?.close?.();
    telemetryPanel?.setVisible?.(false);
    setInputMode("stylus");
    desk.unmount();
    requestAnimationFrame(() => board.resize());
  } else if (remountDesk && pageView?.getPageId?.() && pageView?.getCourseId?.()) {
    desk.prime({ canvasOnly: false });
    desk.mount({
      courseId: pageView.getCourseId(),
      courseTitle: $("#crumb-course")?.textContent || "",
      pageId: pageView.getPageId(),
      canvasOnly: false
    });
    requestAnimationFrame(() => board.resize());
  }
}

coExitBtn?.addEventListener("click", () => {
  try {
    const u = new URL(location.href);
    u.searchParams.delete("canvasOnly");
    const [hPath, hQuery = ""] = (u.hash || "").split("?");
    if (hQuery) {
      const hp = new URLSearchParams(hQuery);
      hp.delete("canvasOnly");
      const rest = hp.toString();
      u.hash = rest ? `${hPath}?${rest}` : hPath;
    }
    const qs = u.searchParams.toString();
    history.replaceState(null, "", `${u.pathname}${qs ? `?${qs}` : ""}${u.hash}`);
  } catch {
    // Ignore URL mutation errors.
  }
  applyCanvasOnlyMode(false, { remountDesk: true });
});

window.addEventListener("hashchange", () => {
  const next = isCanvasOnlyUrl();
  if (next !== canvasOnly) applyCanvasOnlyMode(next, { remountDesk: !next });
});

setPenColor(state.penColor);
setPenWidth(state.penWidth);
setHighlighterColor(state.highlighterColor);
selectTool("pen");
syncUndoRedo();
syncZoomUi();
applyCanvasOnlyMode(canvasOnly);

const pageVisible = () => !viewPageEl.hidden;

// Block Cmd/Ctrl+K command palette while in distraction-free Canvas-Only mode.
window.addEventListener("keydown", (e) => {
  if (canvasOnly && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);

window.addEventListener("keydown", (e) => {
  // Alt+M (metrics HUD) works on every non-canvas-only screen.
  if (!canvasOnly && e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyM" || e.key.toLowerCase() === "m")) {
    e.preventDefault();
    telemetryPanel.toggleEnabled();
    return;
  }
  if (!pageVisible()) return;
  if (e.key === "Escape") {
    if ((penPopoverEl && !penPopoverEl.hidden) || (hlPopoverEl && !hlPopoverEl.hidden)) {
      closeToolPopovers();
      return;
    }
    if (slidePicker?.isOpen?.()) {
      slidePicker.close();
      return;
    }
  }
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement || e.target?.isContentEditable) return;
  if (!e.ctrlKey && !e.metaKey && !e.altKey && slidePicker?.handleKey?.(e)) {
    e.preventDefault();
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && !e.shiftKey && key === "z") {
    e.preventDefault();
    doUndo();
  } else if (mod && ((e.shiftKey && key === "z") || (!e.shiftKey && key === "y"))) {
    e.preventDefault();
    doRedo();
  } else if (mod && e.key === "Enter" && !canvasOnly) {
    e.preventDefault();
    send();
  } else if (!mod && !e.altKey) {
    const onCanvasSurface = canvasOnly || !document.body.dataset.deskSurface || document.body.dataset.deskSurface === "canvas";
    if (!onCanvasSurface) return;
    // Spacebar temporary pan is handled directly by Board (canvas.js); V selects persistent Hand tool.
    const tool = { p: "pen", h: "highlighter", t: "text", v: "hand", m: "move", e: "eraser", s: "select" }[key];
    if (tool) {
      closeToolPopovers();
      selectTool(tool);
    }
  }
});

window.addEventListener("paste", (e) => {
  if (!pageVisible()) return;
  const items = [...(e.clipboardData?.items || [])];
  const file = items.find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile();
  if (!file) {
    // Plain text pasted into the message box is handled by the browser.
    if (e.target !== promptEl) showMessage(S.clipboardNoImage);
    return;
  }
  e.preventDefault();
  if (state.inputMode === "laptop") {
    // Mode A CRITICAL FIX: pasted images attach directly as regionImage with zero Lasso step!
    attachPhoto(file);
  } else {
    board.pasteImage(file);
    showMessage(S.imagePasted);
  }
});

// Ergonomic desktop drag-and-drop directly onto the canvas (Mode A attaches to composer; Mode B places on canvas).
let dragDepth = 0;
const showDropOverlay = (show) => {
  if (dropOverlayEl) dropOverlayEl.hidden = !show;
};
const hasFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes("Files");

viewPageEl.addEventListener("dragenter", (e) => {
  if (state.examLocked || state.mode === "explain" || !hasFileDrag(e)) return;
  e.preventDefault();
  dragDepth++;
  showDropOverlay(true);
});
viewPageEl.addEventListener("dragover", (e) => {
  if (state.examLocked || state.mode === "explain" || !hasFileDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});
viewPageEl.addEventListener("dragleave", (e) => {
  if (!hasFileDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) showDropOverlay(false);
});
viewPageEl.addEventListener("drop", (e) => {
  dragDepth = 0;
  showDropOverlay(false);
  if (state.examLocked || state.mode === "explain") return;
  const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith("image/"));
  if (!file) return;
  e.preventDefault();
  if (state.inputMode === "laptop") {
    attachPhoto(file);
  } else {
    board.pasteImage(file, { dropPoint: board.toDoc(e) });
    showMessage(S.imagePasted);
  }
});

// ---------- composer ----------

function autosize() {
  promptEl.style.height = "auto";
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 180)}px`;
}

promptEl.addEventListener("input", () => {
  autosize();
  updateComposer();
});
promptEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
// Tapping anywhere on the composer (not just the thin text line) opens the keyboard.
composer.addEventListener("click", (e) => {
  if (e.target.closest("button") || e.target.closest("input")) return;
  promptEl.focus();
});
composer.addEventListener("submit", (e) => {
  e.preventDefault();
  // While the tutor is busy the button is a stop button; Enter in the message box still sends.
  if (e.submitter === sendBtn && sendBtn.dataset.mode === "stop") stop();
  else send();
});
updateComposer();

// Tutor text is laid out with the handwriting font in Mode B; redraw once fonts are available.
document.fonts?.load(`27px ${FONTS.hand}`).then(() => board.requestRender()).catch(() => {});
document.fonts?.ready.then(() => board.requestRender());

// Page loading and autosave. History (the tutor conversation) is stored inside the page document.
pageView = createPageView({
  board,
  getExtra: () => examPage.getExtra(),
  onMessage: (t) => showMessage(t),
  onPresence: (p) => updatePresenceUi(p),
  isCanvasOnly: canvasOnly && Boolean(getCompanionToken()) ? true : null,
  onPageLoaded(doc, page) {
    state.lastItem = null;
    closeToolPopovers();
    closeCompanionModal();
    clearPhoto();
    slidePicker.reset();
    diagramPopover?.close();
    examPage.open(doc, page);
    desk.mount({
      courseId: pageView.getCourseId(),
      courseTitle: page?.courseTitle || "",
      pageId: page?.id || pageView.getPageId(),
      canvasOnly
    });
    if (canvasOnly) {
      setInputMode("stylus");
      requestAnimationFrame(() => board.resize());
    }
    syncUndoRedo();
    syncZoomUi();
    // In the desk, "back" leaves for Home: #/c/<id> would land right back on this desk.
    const backEl = $("#crumb-back");
    if (backEl) {
      backEl.href = "#/";
      backEl.setAttribute("aria-label", S.lt.desk.home);
      backEl.dataset.tip = S.lt.desk.home;
    }
    let requestedMode = null;
    try {
      requestedMode = sessionStorage.getItem("lemanthink-open-mode");
      if (requestedMode) sessionStorage.removeItem("lemanthink-open-mode");
    } catch {
      // Ignore storage failures.
    }
    const initialMode = requestedMode === "explain" ? "explain" : (page?.mode === "explain" ? "explain" : "ask");
    state.token++; // an answer still pending for the previous page is dropped
    if (state.waiting) setWaiting(false);
    state.pinnedSlides = [];
    state.lastStage = null;
    state.resetHintsNext = false;
    reviewMode?.abort?.();
    promptEl.value = "";
    // Hand-off from Study Plan / Knowledge Atlas / Materials / Exam Autopsy / ?ask=: prefill, never auto-send.
    const handoff = takeHandoff();
    let askPrefill = handoff?.prompt || "";
    try {
      const legacy = sessionStorage.getItem("lemanthink-prefill-ask");
      if (legacy) {
        sessionStorage.removeItem("lemanthink-prefill-ask");
        if (!askPrefill) askPrefill = legacy;
      }
    } catch { /* storage blocked */ }
    const mode = handoff?.mode === "explain" ? "explain" : initialMode;
    switchMode(mode, { save: false }).then(() => {
      if (mode === "explain" && handoff?.topicId) explainMode.startTopic?.(handoff.topicId, handoff.topicName);
    });
    if (askPrefill && mode === "ask") {
      promptEl.value = askPrefill;
      showMessage(S.lt.board.handoffAsk);
      setTimeout(() => promptEl.focus(), 60);
    }
    autosize();
    syncPlaceholder();
    updateComposer();
    rememberPage(page?.id || pageView.getPageId(), {
      title: page?.title || "",
      courseTitle: page?.courseTitle || ""
    });
    dockMetricsToggle();
    telemetryPanel.refresh();
    refreshKillSwitch();
  }
});

// ---------- course slides: chips, picker, viewer, mode switch ----------

async function pinToCanvas(img) {
  if (state.examLocked) return showMessage(S.lt.board.examLocked);
  if (await board.insertImage(img)) showMessage(S.slideAdded);
}
const slideViewer = createSlideViewer({
  getCourseId: () => pageView.getCourseId(),
  onInsert: pinToCanvas,
  onAsk: (ref) => pinSlide(ref)
});
slidePicker = createSlidePicker({
  panelEl: $("#slide-picker"),
  getCourseId: () => pageView.getCourseId(),
  viewer: slideViewer,
  onOpen: () => diagramPopover?.close(),
  onAsk: (ref) => pinSlide(ref),
  onPin: pinToCanvas,
  onToggle: (open) => $("#slides-btn")?.setAttribute("aria-pressed", String(open))
});
sourceChips = createSourceChips({
  board,
  overlayEl: $("#overlay"),
  tooltip: S.openSlide,
  // Source chips open in the desk Reader (or, without a stage pane, the docked reference drawer).
  onOpen: (src) => openDoc({ documentId: src.documentId, page: src.page || 1, title: src.title }),
  async onFlag(item, reason = "other") {
    const c = item.content || {};
    const body = { reason };
    if (c.callId != null) body.callId = c.callId;
    if (c.turnId != null) body.turnId = c.turnId;
    try {
      if (body.callId != null || body.turnId != null) {
        await api("/api/telemetry/flag", { method: "POST", body });
      }
      pageView.markDirty();
      telemetryPanel.refresh();
      return true;
    } catch {
      showMessage(S.flagFailed, "error");
      return false;
    }
  },
  async onCopy(text) {
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard API may be unavailable on non-HTTPS origins.
    }
  }
});
const examPage = createExamPage({
  board,
  overlayEl: $("#overlay"),
  bannerEl: $("#exam-banner"),
  markDirty: () => pageView.markDirty(),
  showMessage,
  onLock(locked) {
    state.examLocked = locked;
    promptEl.disabled = locked;
    syncPlaceholder();
    updateComposer();
  },
  onExamPage(isExam) {
    $(".mode-switch").hidden = isExam;
    $("#clear").hidden = isExam;
    // Closed book: course reference and Diagram Lab are locked on exam pages.
    if (diagramBtn) {
      diagramBtn.hidden = isExam;
      diagramBtn.disabled = isExam;
    }
    const slidesBtn = $("#slides-btn");
    if (slidesBtn) {
      slidesBtn.disabled = isExam;
      slidesBtn.title = isExam ? S.lt.board.examLocked : "";
    }
    slidePicker.setLocked?.(isExam);
    if (isExam) {
      diagramPopover?.close();
      slidePicker.close?.();
      state.pinnedSlides = [];
    }
  }
});
// The drawer's own close button (#slide-picker-close) is wired inside slidePicker.js.
$("#slides-btn").addEventListener("click", () => {
  if ($("#slides-btn").disabled) return;
  if (desk.hasStage()) {
    const ctx = bus.last("context");
    if (ctx?.documentId) bus.emit("open-doc", { documentId: ctx.documentId, page: ctx.page || 1 });
    else bus.emit("surface", { name: bus.last("surface")?.name === "reader" ? "canvas" : "reader", source: "desk" });
  } else slidePicker.toggle();
});

function setMode(mode) {
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
}
explainMode = createExplainMode({
  pickerEl: $("#explain-picker"),
  finishBtn: $("#explain-finish"),
  promptEl,
  getPageId: () => pageView.getPageId(),
  getCourseId: () => pageView.getCourseId(),
  showMessage,
  defaultPlaceholder: S.composerPlaceholder,
  onChange() {
    syncPlaceholder();
    updateComposer();
  }
});

// Switches Ask / Explain for the current page and remembers it with the page.
async function switchMode(mode, { save = true } = {}) {
  state.mode = mode;
  setMode(mode);
  // A photo attached in Ask mode must never leak into an Explain turn (Explain ignores photos).
  if (mode === "explain" && state.pendingPhoto) clearPhoto();
  await explainMode.setActive(mode === "explain");
  syncPlaceholder();
  updateComposer();
  if (save && pageView.getPageId()) api(`/api/pages/${pageView.getPageId()}`, { method: "PATCH", body: { mode } }).catch(() => {});
}
$("#mode-ask").addEventListener("click", () => switchMode("ask"));
$("#mode-explain").addEventListener("click", () => switchMode("explain"));
$("#explain-finish").addEventListener("click", async () => {
  const anchor = nextAnchor(null);
  setWaiting(true, anchor);
  try {
    const result = await explainMode.finish();
    setWaiting(false);
    const isLaptopMode = state.inputMode === "laptop";
    const scoreLine = scorecardText(result);
    const baseReply = appConfig.enableFreehandDiagram ? result.reply : { ...result.reply, diagram: null };
    const reply = scoreLine ? { ...baseReply, text: `${scoreLine}\n\n${baseReply.text || ""}` } : baseReply;
    state.lastItem = board.addTutorReply(reply, "", anchor, {
      mode: "explain",
      card: isLaptopMode,
      instant: isLaptopMode,
      column: isLaptopMode,
      allowDiagram: Boolean(appConfig.enableFreehandDiagram)
    });
    pageView.markDirty();
    updateComposer();
    emitTurn({ result: { reply: baseReply }, progress: explainMode.progress?.() || null }, "explain", { finished: true, score: result?.score ?? null, topicsToReview: result?.topicsToReview || null });
  } catch (e) {
    setWaiting(false);
    showMessage(explainError(e), "error");
  }
});
setMode("ask");

// One-line Feynman scorecard written above the teacher-voice summary.
function scorecardText(result) {
  const score = result?.score;
  const topics = Array.isArray(result?.topicsToReview) ? result.topicsToReview.filter(Boolean) : [];
  if (score == null && !topics.length) return "";
  const pct = score == null ? null : Math.round(Number(score) <= 1 ? Number(score) * 100 : Number(score));
  const parts = [];
  if (pct != null && Number.isFinite(pct)) parts.push(`${S.lt.board.scoreTitle}: ${pct}%`);
  if (topics.length) parts.push(`${S.lt.board.reviewNext}: ${topics.slice(0, 3).map((t) => t.name || t).join(", ")}`);
  return parts.join(" — ");
}

reviewMode = createReviewMode({
  board,
  getPageId: () => pageView.getPageId(),
  getText: () => promptEl.value.trim(),
  showMessage,
  onBusy: (busy) => {
    $("#check-work").classList.toggle("busy", busy);
    updateComposer();
  },
  onResult: (item) => {
    state.lastItem = item;
    setTimeout(() => { if (state.lastItem === item) updateComposer(); }, board.writingLeft(item) + 50);
  },
  markDirty: () => pageView.markDirty()
});
$("#check-work").addEventListener("click", () => {
  if (reviewMode.available()) {
    reviewMode.run();
    return;
  }
  if (state.pendingPhoto) {
    if (!promptEl.value.trim()) promptEl.value = S.checkWorkPhotoPrompt;
    send();
    return;
  }
  // Only the student's own photos count as "work": course slides pinned on the page are reference material.
  const ownImages = board.images.filter((im) => !im.source);
  if (ownImages.length > 0) {
    const lastImg = ownImages[ownImages.length - 1];
    if (lastImg?.img?.complete && lastImg.img.naturalWidth) {
      const c = document.createElement("canvas");
      const scale = Math.min(1, 1024 / Math.max(lastImg.img.naturalWidth, lastImg.img.naturalHeight));
      c.width = Math.max(1, Math.round(lastImg.img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(lastImg.img.naturalHeight * scale));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(lastImg.img, 0, 0, c.width, c.height);
      state.pendingPhoto = { dataUrl: c.toDataURL("image/jpeg", 0.88), file: null, name: "Canvas image" };
    }
    if (!promptEl.value.trim()) promptEl.value = S.checkWorkPhotoPrompt;
    send();
    return;
  }
  if (state.inputMode === "laptop" && promptEl.value.trim()) {
    const typed = promptEl.value.trim();
    if (!typed.toLowerCase().startsWith("please check my work")) {
      promptEl.value = `${S.checkWorkPhotoPrompt}\n\n${typed}`;
    }
    send();
    return;
  }
  showMessage(S.checkWorkHint);
});

async function loadPublicConfig() {
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    if (!res.ok) return;
    const cfg = await res.json();
    if (cfg && typeof cfg === "object") {
      Object.assign(appConfig, cfg);
      if (!canvasOnly && !urlModeOverride && !storedModePref && cfg.modeDefault) {
        const def = parseModeParam(cfg.modeDefault);
        if (def) setInputMode(def);
      }
      telemetryPanel.refresh();
    }
  } catch {
    // Keep safe defaults if /api/config is unreachable.
  }
}

loadPublicConfig();

const accessReady = getCompanionToken() ? Promise.resolve() : ensureAccess();
accessReady.then(() => {
  keyPanel.poll();
  telemetryPanel.refresh();
  // The page is saved (with its exam state) before the exam page controller lets go of it.
  const shell = startShell({
    openPage: (id) => {
      updatePresenceUi({ deviceCount: 0, ipadCount: 0 });
      desk.prime({ canvasOnly });
      return pageView.open(id);
    },
    leavePage: async () => {
      closeCompanionModal();
      updatePresenceUi({ deviceCount: 0, ipadCount: 0 });
      await pageView.leave();
      examPage.leave();
    }
  });
  shellRef = shell;
  if (!(canvasOnly && getCompanionToken())) {
    createCommandPalette({
      go: shell.go,
      getContext: () => {
        const ctx = shell.getContext();
        return ctx.view === "page" ? { ...ctx, courseId: pageView.getCourseId() } : ctx;
      },
      actions: {
        toggleMetrics: () => telemetryPanel.toggleEnabled(),
        toggleReference: () => !$("#slides-btn")?.disabled && $("#slides-btn").click(),
        openDiagram: () => !state.examLocked && diagramPopover?.open(),
        setMode: (m) => !state.examLocked && switchMode(m),
        openHit: (r) => {
          if (state.examLocked) return;
          if (desk.hasStage() && r?.ref?.documentId) openDoc({ documentId: r.ref.documentId, page: r.ref.page || 1, title: r.ref.title });
          else slidePicker.showHit(r);
        }
      }
    });
  }
});

// ---------- conversation ----------

function clearAll() {
  board.clear();
  clearPhoto();
  state.lastItem = null;
  state.token++;
  if (state.waiting) setWaiting(false);
  updateComposer();
  syncUndoRedo();
  showMessage(S.pageCleared);
  pageView.markDirty();
}

// Where the next block goes: below the newest ink, else below the latest output or the circled region.
function nextAnchor(inkCrop) {
  if (inkCrop) return inkCrop.bounds;
  if (state.lastItem && board.tutorItems.includes(state.lastItem)) return state.lastItem;
  if (board.selection) return board.selection.bounds;
  return board.defaultAnchor();
}

async function send() {
  if (state.waiting || state.sending) return;
  if (state.killSwitch) {
    showMessage(`${S.lt.board.ksTitle}. ${state.killSwitch.reason || S.lt.board.ksDefault}`, "error");
    return;
  }
  const explain = state.mode === "explain";
  if (explain && !explainMode.hasSession()) {
    showMessage(S.explainPickTopic);
    return;
  }
  const text = promptEl.value.trim();
  const selection = explain ? null : board.selection;
  const photo = explain ? null : state.pendingPhoto;
  if (explain && board.selection) showMessage(S.explainNoRegion);
  const ink = board.pendingInk();
  if (!text && !selection && !ink.length && !photo) {
    showMessage(S.nothingToSend);
    promptEl.focus();
    return;
  }

  state.sending = true;
  const isLaptopMode = state.inputMode === "laptop";
  const inkCrop = ink.length ? board.inkCrop(ink) : null;
  const inkImage = inkCrop?.dataUrl ?? null;
  const canvasNotes = !explain && typeof board.exportNotesForTutor === "function"
    ? board.exportNotesForTutor()
    : [];
  const boardCrop = !ink.length && !explain && typeof board.boardInkCrop === "function"
    ? board.boardInkCrop()
    : null;
  const boardInkImage = boardCrop?.dataUrl || undefined;
  const activeInkMeta = inkCrop || boardCrop || null;
  const regionImage = photo ? photo.dataUrl : (selection ? board.regionCrop(selection) : null);
  const effectiveInputMode = state.inputMode === "stylus"
    ? (photo && !ink.length && !selection ? "photo" : "stylus")
    : (photo || regionImage ? "photo" : "laptop");

  let anchor = nextAnchor(inkCrop);
  let pastedPhotoItem = null;
  try {
    if (photo) {
      clearPhoto();
      if (photo.file && isLaptopMode) {
        pastedPhotoItem = await board.pasteImage(photo.file, { column: true, maxW: 340, anchor });
        if (pastedPhotoItem) anchor = pastedPhotoItem;
      }
    }
  } finally {
    state.sending = false;
  }

  // Show the typed message on the page right away.
  const note = text ? board.addUserNote(text, anchor, { column: isLaptopMode }) : null;
  if (note) anchor = note;
  promptEl.value = "";
  autosize();

  // Slides under the lasso plus slides pinned from the reference drawer (deduplicated, pinned first).
  const regionSources = [];
  const seenSrc = new Set();
  for (const s of [...(explain ? [] : state.pinnedSlides), ...(selection ? board.selectionSources() : [])]) {
    const k = `${s.documentId}:${s.page}`;
    if (seenSrc.has(k)) continue;
    seenSrc.add(k);
    regionSources.push({ documentId: s.documentId, page: s.page });
  }
  const pinnedSent = state.pinnedSlides;
  const resetHints = !explain && state.resetHintsNext;
  const body = explain
    ? { pageId: pageView.getPageId(), text, inkImage }
    : {
      pageId: pageView.getPageId(),
      text,
      inkImage,
      ...(boardInkImage ? { boardInkImage } : {}),
      ...(canvasNotes.length ? { canvasNotes } : {}),
      regionImage,
      regionSources,
      inputMode: effectiveInputMode,
      ...(resetHints ? { resetHints: true } : {})
    };
  const token = ++state.token;
  const controller = new AbortController();

  // Put the message and attached photo back so they can be sent again on failure or Stop.
  const putBack = () => {
    if (note) {
      board.removeItem(note);
      promptEl.value = text;
      autosize();
    }
    if (pastedPhotoItem) {
      board.images = board.images.filter((im) => im !== pastedPhotoItem);
      board.requestRender();
    }
    if (photo) {
      state.pendingPhoto = photo;
      photoThumbEl.src = photo.dataUrl;
      photoNameEl.textContent = shortenName(photo.name);
      updateComposer();
    }
  };
  const fail = (message) => {
    putBack();
    showMessage(explainError({ message }), "error");
    updateComposer();
  };
  state.cancel = () => {
    controller.abort();
    putBack();
  };
  if (!(explain && board.selection)) showMessage("");
  setWaiting(true, anchor);

  try {
    const headers = {
      "Content-Type": "application/json",
      ...accessHeaders(),
      ...companionHeaders(),
      ...(INTERNAL_RUN ? { "X-Internal-Run": "1" } : {})
    };
    const res = await fetch(explain ? "/api/explain" : "/api/tutor", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const data = await res.json().catch(() => null);
    if (token !== state.token) return;
    keyPanel.showSwitches(data?.meta);
    setWaiting(false);
    if (res.status === 401 && data?.code === "access_code") {
      fail(S.enterAccessCode);
      onAccessDenied().then(() => keyPanel.poll());
      return;
    }
    if (res.status === 503 && data?.code === "KILL_SWITCH_ACTIVE") {
      putBack();
      setKillSwitch({ enabled: true, reason: data.reason || "" });
      showMessage(`${S.lt.board.ksTitle}. ${data.reason || S.lt.board.ksDefault}`, "error");
      return;
    }
    if (!res.ok || !data?.result) {
      fail(data?.error || S.serverHttp(res.status));
      return;
    }
    if (!explain) {
      // The pinned slides were sent; the ladder reset applies until the tutor starts a new ladder.
      if (state.pinnedSlides === pinnedSent) state.pinnedSlides = [];
      if (resetHints) state.resetHintsNext = false;
    } else {
      explainMode.setProgress?.(data.progress || null);
    }
    applyResult(data, {
      text,
      ink,
      selection,
      hadPhoto: Boolean(photo),
      regionImage,
      anchor,
      meta: data.meta,
      mode: explain ? "explain" : "ask",
      inputMode: effectiveInputMode,
      activeInkMeta
    });
    emitTurn(data, explain ? "explain" : "ask", { studentText: text });
  } catch {
    if (token !== state.token) return;
    setWaiting(false);
    fail(S.serverUnreachable);
  }
}

function applyResult(data, { ink, selection, hadPhoto, anchor, meta, mode = "ask", inputMode = state.inputMode, activeInkMeta = null }) {
  for (const stroke of ink) stroke.sent = true;
  const r = data.result;
  // Verified diagrams (compiled server-side from reply.diagramSpec by lib/diagrams.js, meta.diagramTemplate set)
  // are always drawn; raw freehand LLM diagrams only when the kill-switch flag enables them.
  const allowDiagram = Boolean(appConfig.enableFreehandDiagram || meta?.diagramTemplate);
  const reply = allowDiagram ? r.reply : { ...r.reply, diagram: null };
  const isLaptopMode = state.inputMode === "laptop";

  const hintLevel = r.hintLevel ?? r.hint_level ?? data.hintLevel ?? meta?.hintLevel ?? null;
  const maxHints = r.maxHints ?? data.maxHints ?? meta?.maxHints ?? appConfig.maxHints ?? 3;
  const turnStage = r.turnStage ?? r.turn_stage ?? data.turnStage ?? meta?.turnStage ?? null;
  const callId = r.callId ?? data.callId ?? meta?.callId ?? null;
  const turnId = r.turnId ?? data.turnId ?? meta?.turnId ?? null;
  const reading = (ink.length || hadPhoto || selection) ? (r.student_ink_reading || "") : "";

  state.lastItem = board.addTutorReply(reply, reading, anchor, {
    mode,
    card: isLaptopMode,
    instant: isLaptopMode,
    column: isLaptopMode,
    allowDiagram,
    meta: { hintLevel, maxHints, turnStage, callId, turnId, inputMode }
  });

  const replyAnnotations = Array.isArray(r.reply?.annotations)
    ? r.reply.annotations
    : (Array.isArray(r.annotations) ? r.annotations : []);
  if (replyAnnotations.length && typeof board.applyTutorAnnotations === "function") {
    board.applyTutorAnnotations(replyAnnotations, {
      inkMeta: activeInkMeta,
      tag: { fromTutor: true, turnId }
    });
  }
  pageView.markDirty(); // the new reply, strokes marked as sent, and any visual annotations must be saved

  const item = state.lastItem;
  const waitMs = board.writingLeft(item);
  if (waitMs > 0) {
    // Mode B: the stop button stays until handwriting animation finishes.
    setTimeout(() => {
      if (state.lastItem === item) updateComposer();
    }, waitMs + 50);
  }

  // The circled region has been sent: remove its lasso so the next message does not resend it.
  // Kept if a new lasso was drawn while waiting. Undo brings it back.
  if (selection) board.dropSelection(selection);
  if (meta?.switches?.length && DEBUG_UI) showMessage(meta.switches[meta.switches.length - 1]);
  if (mode === "ask") {
    state.lastStage = {
      hintLevel: Number(hintLevel) || 0,
      maxHints,
      turnStage,
      guardrail: meta?.guardrailTriggered || null,
      language: meta?.detectedLanguage || null
    };
  }
  telemetryPanel.recordTurn?.(data);
  telemetryPanel.refresh();
  updateComposer();
}
