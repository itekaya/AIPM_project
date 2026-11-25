// Page-view controller: toolbar, paste, composer, conversation history, and the send flow.
// The shell (shell.js) decides which view is visible; pageController.js loads and autosaves the page.
import { Board } from "./canvas.js";
import { KeyPanel } from "./keyPanel.js";
import { renderDebug } from "./debugTab.js";
import { startActivity } from "./activity.js";
import { explainError } from "./errors.js";
import { accessHeaders, ensureAccess, onAccessDenied } from "./access.js";
import { FONTS } from "./render.js";
import { S, applyStrings } from "./strings.js";
import { api, uploadBlob } from "./api.js";
import { startShell } from "./shell.js";
import { createPageView } from "./pageController.js";
import { createSourceChips } from "./sourceChips.js";
import { createSlideViewer } from "./slideViewer.js";
import { createSlidePicker } from "./slidePicker.js";
import { createExamPage } from "./examPage.js";
import { createExplainMode } from "./explainMode.js";
import { createReviewMode } from "./reviewMode.js";

applyStrings();   // fills the static HTML from strings.js before anything reads it
const $ = (sel) => document.querySelector(sel);
const toastEl = $("#toast");
const composer = $("#composer");
const promptEl = $("#prompt");
const sendBtn = $("#send");
const attachmentsEl = $("#attachments");
const regionChip = $("#region-chip");
const inkChip = $("#ink-chip");
const toolButtons = [...document.querySelectorAll("[data-tool]")];

// lastItem: the most recent block on the page. The conversation itself lives in the database (per notebook).
const state = { mode: "ask", examLocked: false, lastItem: null, waiting: false, token: 0, cancel: null, startupNoticeShown: false };
let reviewMode = null;    // "Check my work", created further down
let sourceChips = null;   // created further down; Board renders before that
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

function updateComposer() {
  const hasRegion = Boolean(board.selection);
  const hasInk = board.pendingInk().length > 0;
  regionChip.hidden = !hasRegion;
  inkChip.hidden = !hasInk;
  attachmentsEl.hidden = !hasRegion && !hasInk;
  const busy = state.waiting || board.isWriting(state.lastItem);
  const mode = busy ? "stop" : "send";
  if (sendBtn.dataset.mode !== mode) {
    sendBtn.dataset.mode = mode;
    sendBtn.innerHTML = busy ? STOP_ICON : SEND_ICON;
    sendBtn.setAttribute("aria-label", busy ? S.stopLabel : S.sendLabel);
  }
  const checkBtn = $("#check-work");
  checkBtn.hidden = state.mode === "explain";
  checkBtn.disabled = state.examLocked || state.waiting || Boolean(reviewMode?.isBusy()) || !(hasRegion ? board.strokesInSelection(board.selection).length : hasInk);
  sendBtn.disabled = state.examLocked || (!busy && !promptEl.value.trim() && !hasRegion && !hasInk);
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
  state.waiting = waiting;
  if (!waiting) state.cancel = null;
  board.setWaiting(waiting ? anchor : null);
  updateComposer();
}

function onSelectionChange(selection) {
  if (selection) showMessage(S.regionCircled);
  updateComposer();
}

const board = new Board({
  scroller: $("#scroller"),
  sizer: $("#sizer"),
  canvas: $("#board"),
  onSelectionChange,
  onMessage: (t) => showMessage(t),
  uploadImage: uploadBlob,
  onRender: () => sourceChips?.sync(),
  onChange() {
    updateComposer();
    pageView.markDirty();
  }
});
// Safari still pinch-zooms the page from a resting palm in some cases despite touch-action, through
// its own gesture events. Cancelling them keeps the page at 100%.
for (const type of ["gesturestart", "gesturechange"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
const keyPanel = new KeyPanel($("#key-panel"), {
  toggle: $("#keys-toggle"),
  onNotices(notices) {
    if (state.startupNoticeShown) return;
    state.startupNoticeShown = true;
    const important = notices.find((n) => n.startsWith("No API keys") || n.startsWith("No provider"));
    if (important) showMessage(important, "error");
  }
});

$("#key-panel [data-tabpane=activity]").append(renderDebug());
// Colored "what is running" cards (bottom left) and a live badge on the Debug button, on every screen.
startActivity({
  toggle: $("#keys-toggle"),
  openDetails: () => {
    keyPanel.setOpen(true);
    $('#key-panel [data-tab="activity"]').click();
  }
});

// ---------- tools ----------

function selectTool(tool) {
  board.setTool(tool);
  for (const b of toolButtons) b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
}

for (const b of toolButtons) b.addEventListener("click", () => selectTool(b.dataset.tool));
$("#undo").addEventListener("click", () => board.undo());
$("#clear").addEventListener("click", clearAll);
$("#region-remove").addEventListener("click", () => board.dropSelection());
selectTool("pen");

const pageVisible = () => !$("#view-page").hidden;

window.addEventListener("keydown", (e) => {
  if (!pageVisible()) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
    e.preventDefault();
    board.undo();
  } else if (mod && e.key === "Enter") {
    e.preventDefault();
    send();
  } else if (!mod && !e.altKey) {
    const tool = { p: "pen", m: "move", e: "eraser", s: "select" }[e.key.toLowerCase()];
    if (tool) selectTool(tool);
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
  board.pasteImage(file);
  showMessage(S.imagePasted);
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
  if (e.target.closest("button")) return;
  promptEl.focus();
});
composer.addEventListener("submit", (e) => {
  e.preventDefault();
  // While the tutor is busy the button is a stop button; Enter in the message box still sends.
  if (e.submitter === sendBtn && sendBtn.dataset.mode === "stop") stop();
  else send();
});
updateComposer();

// Tutor text is laid out with the handwriting font; redraw once fonts are available.
document.fonts?.load(`27px ${FONTS.hand}`).then(() => board.requestRender()).catch(() => {});
document.fonts?.ready.then(() => board.requestRender());

// Page loading and autosave. History (the tutor conversation) is stored inside the page document.
const pageView = createPageView({
  board,
  getExtra: () => examPage.getExtra(),
  onMessage: (t) => showMessage(t),
  onPageLoaded(doc, page) {
    state.lastItem = null;
    slidePicker.reset();
    examPage.open(doc, page);
    switchMode(page?.mode === "explain" ? "explain" : "ask", { save: false });
    state.token++; // an answer still pending for the previous page is dropped
    if (state.waiting) setWaiting(false);
    promptEl.value = "";
    autosize();
    updateComposer();
  }
});

// ---------- course slides: chips, picker, viewer, mode switch ----------

const slideViewer = createSlideViewer({
  getCourseId: () => pageView.getCourseId(),
  async onInsert(img) {
    if (await board.insertImage(img)) showMessage(S.slideAdded);
  }
});
const slidePicker = createSlidePicker({ panelEl: $("#slide-picker"), getCourseId: () => pageView.getCourseId(), viewer: slideViewer });
sourceChips = createSourceChips({
  board,
  overlayEl: $("#overlay"),
  tooltip: S.openSlide,
  onOpen: (src) => slideViewer.open({ documentId: src.documentId, page: src.page || 1 })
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
    promptEl.placeholder = locked ? S.examTutorOff : S.composerPlaceholder;
    updateComposer();
  },
  onExamPage(isExam) {
    $(".mode-switch").hidden = isExam;
    $("#clear").hidden = isExam;
  }
});
$("#slides-btn").addEventListener("click", () => slidePicker.toggle());
$("#slide-picker-close").addEventListener("click", () => slidePicker.toggle());

function setMode(mode) {
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
}
const explainMode = createExplainMode({
  pickerEl: $("#explain-picker"),
  finishBtn: $("#explain-finish"),
  promptEl,
  getPageId: () => pageView.getPageId(),
  getCourseId: () => pageView.getCourseId(),
  showMessage,
  defaultPlaceholder: promptEl.placeholder,
  onChange: updateComposer
});

// Switches Ask / Explain for the current page and remembers it with the page.
async function switchMode(mode, { save = true } = {}) {
  state.mode = mode;
  setMode(mode);
  await explainMode.setActive(mode === "explain");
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
    state.lastItem = board.addTutorReply(result.reply, "", anchor);   // teacher voice: the normal ink color
    pageView.markDirty();
    updateComposer();
  } catch (e) {
    setWaiting(false);
    showMessage(explainError(e), "error");
  }
});
setMode("ask");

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
  if (!reviewMode.available()) showMessage(S.checkWorkHint);
  else reviewMode.run();
});

ensureAccess().then(() => {
  keyPanel.poll();
  // The page is saved (with its exam state) before the exam page controller lets go of it.
  startShell({ openPage: pageView.open, leavePage: async () => { await pageView.leave(); examPage.leave(); } });
});

// ---------- conversation ----------

function clearAll() {
  board.clear();
  state.lastItem = null;
  state.token++;
  if (state.waiting) setWaiting(false);
  updateComposer();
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
  if (state.waiting) return;
  const explain = state.mode === "explain";
  if (explain && !explainMode.hasSession()) {
    showMessage(S.explainPickTopic);
    return;
  }
  const text = promptEl.value.trim();
  const selection = explain ? null : board.selection;
  if (explain && board.selection) showMessage(S.explainNoRegion);
  const ink = board.pendingInk();
  if (!text && !selection && !ink.length) {
    showMessage(S.nothingToSend);
    promptEl.focus();
    return;
  }

  const inkCrop = ink.length ? board.inkCrop(ink) : null;
  const inkImage = inkCrop?.dataUrl ?? null;
  const regionImage = selection ? board.regionCrop(selection) : null;
  let anchor = nextAnchor(inkCrop);

  // Show the typed message on the page right away.
  const note = text ? board.addUserNote(text, anchor) : null;
  if (note) anchor = note;
  promptEl.value = "";
  autosize();

  const regionSources = selection ? board.selectionSources() : [];
  const body = explain ? { pageId: pageView.getPageId(), text, inkImage } : { pageId: pageView.getPageId(), text, inkImage, regionImage, regionSources };
  const token = ++state.token;
  const controller = new AbortController();

  // Put the message back so it can be sent again.
  const putBack = () => {
    if (note) {
      board.removeItem(note);
      promptEl.value = text;
      autosize();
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
  setWaiting(true, anchor);

  try {
    const res = await fetch(explain ? "/api/explain" : "/api/tutor", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...accessHeaders() },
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
    if (!res.ok || !data?.result) {
      fail(data?.error || S.serverHttp(res.status));
      return;
    }
    applyResult(data.result, { text, ink, selection, regionImage, anchor, meta: data.meta, mode: explain ? "explain" : "ask" });
  } catch {
    if (token !== state.token) return;
    setWaiting(false);
    fail(S.serverUnreachable);
  }
}

function applyResult(r, { text, ink, selection, regionImage, anchor, meta, mode = "ask" }) {
  for (const stroke of ink) stroke.sent = true;

  state.lastItem = board.addTutorReply(r.reply, ink.length ? r.student_ink_reading : "", anchor, { mode });
  pageView.markDirty(); // the new reply (and the strokes, now marked as sent) must be saved
  // The stop button stays until the reply is fully written.
  const item = state.lastItem;
  setTimeout(() => {
    if (state.lastItem === item) updateComposer();
  }, board.writingLeft(item) + 50);
  // The circled region has been sent: remove its lasso so the next message does not resend it.
  // Kept if a new lasso was drawn while waiting. Undo brings it back.
  if (selection) board.dropSelection(selection);
  if (meta?.switches?.length) showMessage(meta.switches[meta.switches.length - 1]);
  updateComposer();
}
