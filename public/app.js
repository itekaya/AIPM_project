// App wiring: toolbar, paste, composer, conversation history, and the send flow.
import { Board } from "./canvas.js";
import { KeyPanel } from "./keyPanel.js";
import { accessHeaders, ensureAccess, onAccessDenied } from "./access.js";
import { FONTS } from "./render.js";

const $ = (sel) => document.querySelector(sel);
const toastEl = $("#toast");
const composer = $("#composer");
const promptEl = $("#prompt");
const sendBtn = $("#send");
const attachmentsEl = $("#attachments");
const regionChip = $("#region-chip");
const inkChip = $("#ink-chip");
const toolButtons = [...document.querySelectorAll("[data-tool]")];

// history: [{ student, tutor, had_diagram, hint_level }]; lastItem: the most recent block on the page.
const state = { history: [], lastItem: null, waiting: false, token: 0, startupNoticeShown: false };
let toastTimer = 0;

function showMessage(text, kind = "info") {
  clearTimeout(toastTimer);
  toastEl.textContent = text || "";
  toastEl.dataset.kind = kind;
  toastEl.classList.toggle("show", Boolean(text));
  if (text) toastTimer = setTimeout(() => toastEl.classList.remove("show"), kind === "error" ? 9000 : 3500);
}

function updateComposer() {
  const hasRegion = Boolean(board.selection);
  const hasInk = board.pendingInk().length > 0;
  regionChip.hidden = !hasRegion;
  inkChip.hidden = !hasInk;
  attachmentsEl.hidden = !hasRegion && !hasInk;
  sendBtn.disabled = state.waiting || (!promptEl.value.trim() && !hasRegion && !hasInk);
}

function setWaiting(waiting, anchor = null) {
  state.waiting = waiting;
  board.setWaiting(waiting ? anchor : null);
  updateComposer();
}

function onSelectionChange(selection) {
  if (selection) showMessage("Region circled. Ask about it below, or just press send.");
  updateComposer();
}

const board = new Board({
  scroller: $("#scroller"),
  sizer: $("#sizer"),
  canvas: $("#board"),
  onSelectionChange,
  onMessage: (t) => showMessage(t),
  onChange: updateComposer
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

window.addEventListener("keydown", (e) => {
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
  const items = [...(e.clipboardData?.items || [])];
  const file = items.find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile();
  if (!file) {
    // Plain text pasted into the message box is handled by the browser.
    if (e.target !== promptEl) showMessage("The clipboard does not contain an image. Copy an image, then paste with Ctrl+V.");
    return;
  }
  e.preventDefault();
  board.pasteImage(file);
  showMessage("Image pasted. Pick the Move tool to drag it, or drag its corner to resize it.");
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
  send();
});
updateComposer();

// Tutor text is laid out with the handwriting font; redraw once fonts are available.
document.fonts?.load(`27px ${FONTS.hand}`).then(() => board.requestRender()).catch(() => {});
document.fonts?.ready.then(() => board.requestRender());
ensureAccess().then(() => keyPanel.poll());

// ---------- conversation ----------

function clearAll() {
  board.clear();
  state.history = [];
  state.lastItem = null;
  state.token++;
  if (state.waiting) setWaiting(false);
  updateComposer();
  showMessage("Page cleared and conversation reset. Undo restores the drawing.");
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
  const text = promptEl.value.trim();
  const selection = board.selection;
  const ink = board.pendingInk();
  if (!text && !selection && !ink.length) {
    showMessage("Type a message, write on the page, or circle something first.");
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

  const body = { text, inkImage, regionImage, history: state.history };
  const token = ++state.token;
  setWaiting(true, anchor);

  const fail = (message) => {
    // Put the message back so it can be sent again.
    if (note) {
      board.removeItem(note);
      promptEl.value = text;
      autosize();
    }
    showMessage(message, "error");
    updateComposer();
  };

  try {
    const res = await fetch("/api/tutor", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...accessHeaders() },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => null);
    if (token !== state.token) return;
    keyPanel.showSwitches(data?.meta);
    setWaiting(false);
    if (res.status === 401 && data?.code === "access_code") {
      fail("Enter the access code, then send again.");
      onAccessDenied().then(() => keyPanel.poll());
      return;
    }
    if (!res.ok || !data?.result) {
      fail(data?.error || `The server returned HTTP ${res.status}. Send again to retry.`);
      return;
    }
    applyResult(data.result, { text, ink, selection, regionImage, anchor, meta: data.meta });
  } catch {
    if (token !== state.token) return;
    setWaiting(false);
    fail("The server is not reachable. Check that npm start is still running, then send again.");
  }
}

function applyResult(r, { text, ink, selection, regionImage, anchor, meta }) {
  for (const stroke of ink) stroke.sent = true;

  const student = [
    text,
    ink.length ? `(handwritten) ${r.student_ink_reading || "[unreadable]"}` : "",
    regionImage ? "[circled a region of the page]" : ""
  ].filter(Boolean).join(" ");
  state.history.push({ student, tutor: r.reply.text, had_diagram: Boolean(r.reply.diagram || r.reply.drawing), hint_level: r.hint_level || 0 });

  state.lastItem = board.addTutorReply(r.reply, ink.length ? r.student_ink_reading : "", anchor);
  // The circled region has been sent: remove its lasso so the next message does not resend it.
  // Kept if a new lasso was drawn while waiting. Undo brings it back.
  if (selection) board.dropSelection(selection);
  if (meta?.switches?.length) showMessage(meta.switches[meta.switches.length - 1]);
  updateComposer();
}
