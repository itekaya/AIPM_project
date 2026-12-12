// Board: true infinite 2D canvas document model (images, pen & highlighter strokes,
// draggable rich-text notes, tutor output), 2D pan/zoom camera, tools, symmetric undo/redo,
// live remote SSE merge, and exam answer zone helpers. Everything lives in world coordinates
// (CSS pixels at zoom 1.0); #overlay stays pixel-locked via CSS transform.
import * as R from "./render.js";
import { S } from "./strings.js";
import { blobUrl } from "./api.js";

const DEFAULT_PEN_WIDTH = 2.6;
const DEFAULT_HIGHLIGHTER_WIDTH = 18;
const DEFAULT_HIGHLIGHTER_OPACITY = 0.36;
const LOOP_WIDTH = 2.2;
const ERASER_RADIUS = 12;
const MARGIN = 24;
const MIN_IMAGE_SIDE = 40;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3.0;
const CELL = 8;           // occupancy grid cell size used to place tutor output
const TEXT_WIDE = 380;    // blocks narrower than this are mildly penalised when placing
const PLACE_GAP = 14;     // free space kept between a placed block and anything else
const VIEW_TOP = 76;      // floating toolbar height: page above this is hidden behind it
const VIEW_BOTTOM = 120;  // message box height at the bottom of the screen
const OFFSCREEN_COST = 6; // placement cost per pixel of a reply that would need scrolling to see
const CHIP_ROW = 38;      // height reserved under a reply for stage badge, source chips, and flag button
const PALM_MS = 700;      // touches this soon after pen activity are treated as a resting palm
const TOUCH_SLOP = 10;    // finger travel (px) before a touch starts panning
const NOTE_DEFAULT_W = 300;
const NOTE_MIN_W = 180;
const NOTE_MAX_W = 720;

const BG_CHOICES = [
  { id: "transparent", label: "Transparent", color: "transparent" },
  { id: "cream", label: "Cream", color: "#FFFDF4" },
  { id: "blush", label: "Blush", color: "#FFF1F0" },
  { id: "mint", label: "Mint", color: "#F0FDF7" }
];

const BG_NAME_TO_COLOR = Object.fromEntries(BG_CHOICES.map((c) => [c.id, c.color]));
const BG_COLOR_TO_NAME = Object.fromEntries(BG_CHOICES.map((c) => [c.color.toLowerCase(), c.id]));

function normalizeNoteBg(raw) {
  if (!raw || typeof raw !== "string") return "#FFFDF4";
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (BG_NAME_TO_COLOR[lower]) return BG_NAME_TO_COLOR[lower];
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed) || lower === "transparent") return trimmed;
  return "#FFFDF4";
}

function bgClassFor(color) {
  const key = String(color || "#FFFDF4").trim().toLowerCase();
  return `bg-${BG_COLOR_TO_NAME[key] || "cream"}`;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const reducedMotion = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
const cloneNote = (n) => ({
  id: String(n.id),
  x: Number(n.x) || 0,
  y: Number(n.y) || 0,
  w: Number(n.w) || NOTE_DEFAULT_W,
  html: String(n.html || ""),
  bg: normalizeNoteBg(n.bg),
  updatedAt: Number(n.updatedAt) || Date.now()
});

// Strips unsafe tags/attributes from rich-text note HTML while preserving B/I/U/Mark/H3/Code/Lists/Highlight spans.
const ALLOWED_NOTE_TAGS = new Set(["B", "STRONG", "I", "EM", "U", "MARK", "SPAN", "H3", "UL", "OL", "LI", "P", "DIV", "BR", "CODE"]);

function sanitizeNoteHtml(raw) {
  const str = String(raw || "");
  if (!str) return "";
  if (typeof document === "undefined") {
    return str.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/\son\w+="[^"]*"/gi, "");
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = str;
  const cleanNode = (node) => {
    if (node.nodeType === 3) return document.createTextNode(node.nodeValue || "");
    if (node.nodeType !== 1) return document.createDocumentFragment();
    const tag = node.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "IFRAME" || tag === "OBJECT") {
      return document.createDocumentFragment();
    }
    const target = ALLOWED_NOTE_TAGS.has(tag)
      ? document.createElement(tag.toLowerCase())
      : document.createDocumentFragment();
    if (target instanceof HTMLElement && (tag === "SPAN" || tag === "MARK")) {
      const bg = node.style?.backgroundColor;
      if (bg && /^[#a-z0-9(),.\s%-]+$/i.test(bg)) target.style.backgroundColor = bg;
    }
    for (const child of [...node.childNodes]) target.append(cleanNode(child));
    return target;
  };
  const out = document.createElement("div");
  for (const child of [...tpl.content.childNodes]) out.append(cleanNode(child));
  return out.innerHTML;
}

function isEditableTarget(el) {
  if (!el || !(el instanceof Element)) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest("[contenteditable='true'], [contenteditable='plaintext-only']"));
}

export class Board {
  constructor({
    scroller,
    sizer,
    canvas,
    overlay = null,
    onSelectionChange = () => {},
    onMessage = () => {},
    onChange = () => {},
    onRender = () => {},
    onCameraChange = () => {},
    onHistoryChange = () => {},
    uploadImage = null
  }) {
    this.scroller = scroller;
    this.sizer = sizer;
    this.canvas = canvas;
    this.overlay = overlay || scroller?.querySelector("#overlay") || document.getElementById("overlay");
    this.ctx = canvas.getContext("2d");
    this.onSelectionChange = onSelectionChange;
    this.onMessage = onMessage;
    this.onChange = onChange;
    this.onRender = onRender;
    this.onCameraChange = onCameraChange;
    this.onHistoryChange = onHistoryChange;
    this.uploadImage = uploadImage;

    this.images = [];
    this.strokes = [];      // user strokes: tool "pen" | "highlighter" | "select"
    this.tutorItems = [];   // tutor output blocks: { id, author: "tutor", kind, x, y, w, h, ops }
    this.notes = [];        // draggable rich-text blocks: { id, x, y, w, html, bg, updatedAt }
    this.undoStack = [];
    this.redoStack = [];
    this.selection = null;  // { stroke, polygon, bounds }
    this.tool = "pen";      // "hand" | "pen" | "highlighter" | "text" | "move" | "eraser" | "select"
    this.inputMode = "laptop"; // "laptop" or "stylus"
    this.penColor = R.PEN_COLORS[0];
    this.penWidth = DEFAULT_PEN_WIDTH;
    this.highlighterColor = R.HIGHLIGHTER_COLORS[0];
    this.highlighterWidth = DEFAULT_HIGHLIGHTER_WIDTH;
    this.highlighterOpacity = DEFAULT_HIGHLIGHTER_OPACITY;

    this.camera = { x: 0, y: 0, zoom: 1 };
    this.cameraAnim = 0;

    this.gesture = null;
    this.hoverImage = null;
    this.eraserPos = null;
    this.waitingAt = null;
    this.zones = [];        // exam answer zones { questionId, y0, y1, ... }
    this.locked = false;
    this.nextId = 1;
    this.docHeight = 0;
    this.frame = 0;
    this.lastPenTime = -Infinity;
    this.spaceDown = false;

    this.activeTouches = new Map();
    this.touchSession = null;

    this.noteEls = new Map();
    this.focusedNoteId = null;
    this.draggingNoteId = null;
    this.noteEditBaseline = null;
    this.showExamMarks = true;
    this.annotationOverlayEls = new Map();

    this.changeListeners = new Set();
    this.remoteListeners = new Set();
    this.cameraListeners = new Set();

    // Infinite 2D viewport setup: disable native scrolling on #scroller so pan/zoom works in all directions
    // (including negative X/Y) and #overlay transforms cleanly around (0, 0).
    if (this.scroller) {
      this.scroller.style.overflow = "hidden";
      this.scroller.scrollTop = 0;
      this.scroller.scrollLeft = 0;
    }
    if (this.sizer) {
      this.sizer.style.width = "100%";
      this.sizer.style.height = "100%";
      this.sizer.style.overflow = "hidden";
    }
    if (this.overlay) {
      this.overlay.style.position = "absolute";
      this.overlay.style.inset = "auto";
      this.overlay.style.left = "0";
      this.overlay.style.top = "0";
      this.overlay.style.width = "0";
      this.overlay.style.height = "0";
      this.overlay.style.overflow = "visible";
      this.overlay.style.transformOrigin = "0 0";
      this.overlay.style.willChange = "transform";
    }

    this.resize();
    this.docHeight = this.viewHeight;

    // Middle-mouse / Space+drag panning works even when initiated over an overlay chip or note.
    this.scroller?.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && (e.button === 1 || (this.spaceDown && e.button === 0))) {
        e.preventDefault();
        e.stopPropagation();
        this.startPanGesture(e);
      }
    }, { capture: true });

    canvas.addEventListener("pointerdown", (e) => this.pointerDown(e));
    window.addEventListener("pointermove", (e) => this.pointerMove(e));
    window.addEventListener("pointerup", (e) => this.pointerUp(e));
    window.addEventListener("pointercancel", (e) => this.pointerUp(e));
    canvas.addEventListener("lostpointercapture", (e) => {
      if (this.gesture && this.gesture.type !== "pan") this.pointerUp(e);
    });
    canvas.addEventListener("pointerleave", () => {
      if (!this.gesture) {
        this.eraserPos = null;
        this.hoverImage = null;
        this.requestRender();
      }
    });
    canvas.addEventListener("auxclick", (e) => {
      if (e.button === 1) e.preventDefault();
    });

    // iPadOS Scribble (Pencil handwriting-to-text) claims quick Pencil strokes unless touch events are cancelled.
    for (const type of ["touchstart", "touchmove"]) {
      canvas.addEventListener(type, (e) => e.preventDefault(), { passive: false });
    }
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("selectstart", (e) => e.preventDefault());

    // Capture-phase wheel listener registered BEFORE deskStage mounts: handles smooth 2D pan & cursor-centered zoom.
    window.addEventListener("wheel", (e) => this.onWheel(e), { passive: false, capture: true });

    // Spacebar temporary hand pan (only when canvas is visible and user is not typing).
    window.addEventListener("keydown", (e) => {
      if (e.code !== "Space" || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!this.isCanvasActive() || isEditableTarget(e.target)) return;
      e.preventDefault();
      if (!this.spaceDown) {
        this.spaceDown = true;
        if (!this.gesture) this.updateCursor("grab");
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space" && this.spaceDown) {
        this.spaceDown = false;
        if (!this.gesture) this.updateCursor();
      }
    });
    window.addEventListener("blur", () => {
      if (this.spaceDown) {
        this.spaceDown = false;
        if (!this.gesture) this.updateCursor();
      }
    });

    window.addEventListener("resize", () => this.resize());
    if (window.ResizeObserver && scroller) new ResizeObserver(() => this.resize()).observe(scroller);
  }

  // ---------- listener helpers ----------

  addChangeListener(fn) {
    if (typeof fn === "function") this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  removeChangeListener(fn) {
    this.changeListeners.delete(fn);
  }

  addRemoteListener(fn) {
    if (typeof fn === "function") this.remoteListeners.add(fn);
    return () => this.remoteListeners.delete(fn);
  }

  removeRemoteListener(fn) {
    this.remoteListeners.delete(fn);
  }

  addCameraListener(fn) {
    if (typeof fn === "function") this.cameraListeners.add(fn);
    return () => this.cameraListeners.delete(fn);
  }

  removeCameraListener(fn) {
    this.cameraListeners.delete(fn);
  }

  notifyChange() {
    this.onChange();
    for (const fn of this.changeListeners) {
      try { fn(); } catch { /* listener failure must not break canvas */ }
    }
  }

  notifyHistory() {
    try { this.onHistoryChange({ canUndo: this.canUndo(), canRedo: this.canRedo() }); } catch { /* ignore */ }
  }

  notifyCamera() {
    const cam = this.getCamera();
    try { this.onCameraChange(cam); } catch { /* ignore */ }
    for (const fn of this.cameraListeners) {
      try { fn(cam); } catch { /* ignore */ }
    }
    this.canvas?.dispatchEvent(new CustomEvent("lt:camera-change", { detail: cam }));
  }

  isCanvasActive() {
    const vp = document.getElementById("view-page");
    if (vp && vp.hidden) return false;
    const surf = document.body?.dataset?.deskSurface;
    if (surf && surf !== "canvas" && surf !== "reader") return false;
    return true;
  }

  // ---------- camera & coordinates ----------

  get docWidth() {
    return this.viewWidth || 960;
  }

  getCamera() {
    return { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom };
  }

  screenToWorld(sx, sy) {
    return {
      x: sx / this.camera.zoom + this.camera.x,
      y: sy / this.camera.zoom + this.camera.y
    };
  }

  worldToScreen(wx, wy) {
    return {
      x: (wx - this.camera.x) * this.camera.zoom,
      y: (wy - this.camera.y) * this.camera.zoom
    };
  }

  toDoc(e) {
    const rect = this.canvas.getBoundingClientRect();
    return this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
  }

  syncOverlayTransform() {
    if (!this.overlay) return;
    const { x, y, zoom } = this.camera;
    const tx = -x * zoom;
    const ty = -y * zoom;
    const next = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${zoom.toFixed(4)})`;
    if (this.overlay.style.transform !== next) this.overlay.style.transform = next;
  }

  cancelCameraAnim() {
    if (this.cameraAnim) {
      cancelAnimationFrame(this.cameraAnim);
      this.cameraAnim = 0;
    }
  }

  animateCameraTo(target, { smooth = true, duration = 260 } = {}) {
    this.cancelCameraAnim();
    const tz = clamp(Number(target.zoom ?? this.camera.zoom) || 1, MIN_ZOOM, MAX_ZOOM);
    const tx = Number.isFinite(target.x) ? target.x : this.camera.x;
    const ty = Number.isFinite(target.y) ? target.y : this.camera.y;

    if (!smooth || reducedMotion() || duration <= 0) {
      this.camera.x = tx;
      this.camera.y = ty;
      this.camera.zoom = tz;
      this.syncOverlayTransform();
      this.requestRender();
      this.notifyCamera();
      return;
    }

    const from = { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom };
    const t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);

    const step = (now) => {
      const u = clamp((now - t0) / duration, 0, 1);
      const k = ease(u);
      this.camera.x = from.x + (tx - from.x) * k;
      this.camera.y = from.y + (ty - from.y) * k;
      this.camera.zoom = from.zoom + (tz - from.zoom) * k;
      this.syncOverlayTransform();
      this.requestRender();
      this.notifyCamera();
      if (u < 1) this.cameraAnim = requestAnimationFrame(step);
      else this.cameraAnim = 0;
    };
    this.cameraAnim = requestAnimationFrame(step);
  }

  setZoom(z, cx = null, cy = null) {
    this.cancelCameraAnim();
    const nextZoom = clamp(Number(z) || 1, MIN_ZOOM, MAX_ZOOM);
    const sx = cx != null ? cx : (this.viewWidth || 0) / 2;
    const sy = cy != null ? cy : (this.viewHeight || 0) / 2;
    const world = this.screenToWorld(sx, sy);
    this.camera.zoom = nextZoom;
    this.camera.x = world.x - sx / nextZoom;
    this.camera.y = world.y - sy / nextZoom;
    this.syncOverlayTransform();
    this.requestRender();
    this.notifyCamera();
  }

  zoomBy(factor, cx = null, cy = null) {
    this.setZoom(this.camera.zoom * (Number(factor) || 1), cx, cy);
  }

  resetView({ smooth = true } = {}) {
    this.animateCameraTo({ x: 0, y: 0, zoom: 1 }, { smooth });
  }

  panTo(wx, wy, { smooth = true, center = false, zoom = null } = {}) {
    const tz = zoom != null ? clamp(zoom, MIN_ZOOM, MAX_ZOOM) : this.camera.zoom;
    const tx = center ? wx - ((this.viewWidth || 0) / 2) / tz : wx;
    const ty = center ? wy - ((this.viewHeight || 0) / 2) / tz : wy;
    this.animateCameraTo({ x: tx, y: ty, zoom: tz }, { smooth });
  }

  fitContent({ smooth = true, padding = 64 } = {}) {
    const rects = [...this.occupiedRects()];
    const defaultZoneW = Math.min(Math.max(560, this.docWidth - 96), 900);
    for (const zn of this.zones) {
      rects.push({ x: zn.x ?? 48, y: zn.y0, w: zn.w ?? defaultZoneW, h: Math.max(80, zn.y1 - zn.y0) });
    }
    if (!rects.length) {
      this.resetView({ smooth });
      return;
    }
    const u = R.unionRects(rects);
    const availW = Math.max(160, (this.viewWidth || 800) - padding * 2);
    const availH = Math.max(160, (this.viewHeight || 600) - VIEW_TOP - VIEW_BOTTOM - padding);
    const tz = clamp(Math.min(availW / Math.max(1, u.w), availH / Math.max(1, u.h), 1.2), MIN_ZOOM, MAX_ZOOM);
    const centerScreenY = VIEW_TOP + (Math.max(160, (this.viewHeight || 600) - VIEW_TOP - VIEW_BOTTOM)) / 2;
    const tx = u.x + u.w / 2 - ((this.viewWidth || 800) / 2) / tz;
    const ty = u.y + u.h / 2 - centerScreenY / tz;
    this.animateCameraTo({ x: tx, y: ty, zoom: tz }, { smooth });
  }

  // ---------- sizing and rendering ----------

  resize() {
    if (!this.scroller) return;
    const w = this.scroller.clientWidth;
    const h = this.scroller.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (w === this.viewWidth && h === this.viewHeight && dpr === this.dpr) return;
    this.viewWidth = w;
    this.viewHeight = h;
    this.dpr = dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.docHeight = Math.max(this.docHeight, h);
    this.syncOverlayTransform();
    this.render();
  }

  ensureHeight(y) {
    // Kept for API compatibility; the 2D canvas is genuinely infinite so no DOM sizer growth is needed.
    this.docHeight = Math.max(this.docHeight, Number(y) || 0, this.viewHeight || 0);
  }

  contentBottom() {
    const rects = this.occupiedRects();
    return rects.length ? Math.max(...rects.map((r) => r.y + r.h)) : 0;
  }

  requestRender() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  eraserRadius() {
    return ERASER_RADIUS / Math.max(0.35, this.camera.zoom);
  }

  render() {
    const ctx = this.ctx;
    const cam = this.camera;
    const z = cam.zoom;
    const view = { x: cam.x, y: cam.y, w: (this.viewWidth || 0) / z, h: (this.viewHeight || 0) / z };
    const now = performance.now();

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    R.drawPaper(ctx, cam, this.viewWidth, this.viewHeight);
    if (this.isEmpty() && !this.waitingAt) R.drawEmptyHint(ctx, this.viewWidth, this.viewHeight, this.inputMode);

    ctx.save();
    ctx.scale(z, z);
    ctx.translate(-cam.x, -cam.y);

    // 1. Exam answer zones (framed archival sheets with subtle ruled writing guides)
    const defaultZoneW = Math.min(Math.max(560, this.docWidth - 96), 900);
    for (let i = 0; i < this.zones.length; i++) {
      const zn = this.zones[i];
      const zx = zn.x ?? 48;
      const zw = zn.w ?? defaultZoneW;
      if (!R.rectsOverlap({ x: zx, y: zn.y0, w: zw, h: Math.max(80, zn.y1 - zn.y0) }, view, 40 / z)) continue;
      R.drawExamZone(ctx, zn, i, zx, zw);
    }

    // 2. Images (slides & photos)
    for (const im of this.images) {
      if (!im.img.complete) continue;
      const lifted = this.gesture?.type === "move" && this.gesture.image === im;
      if (R.rectsOverlap(im, view, 40 / z)) R.drawImageItem(ctx, im, lifted);
    }

    // 3. Highlighter strokes — drawn BEHIND tutor items and pen ink!
    for (const s of this.strokes) {
      if (s.tool !== "highlighter") continue;
      if (!R.rectsOverlap(R.strokeBounds(s), view, 24 / z)) continue;
      R.drawStroke(ctx, s, s.color || R.HIGHLIGHTER_COLORS[0]);
    }

    // 4. Tutor items before pen strokes:
    //    - Printed exam questions, Socratic replies, notes, verified diagrams render normally
    //    - Prof Hoo visual annotations render their "under" layer (translucent highlight sweeps & soft fills)
    //      BEHIND the student's pen strokes so dark handwriting remains 100% razor-sharp!
    const overlayAnnotationIds = this.syncAnnotationOverlays();
    let animating = Boolean(this.waitingAt);
    for (const it of this.tutorItems) {
      if (it.kind === "annotation") {
        if (it.content?.examGrading && !this.showExamMarks) continue;
        if (overlayAnnotationIds.has(it.id)) continue;
        if (R.isRevealing(it, now)) animating = true;
        if (R.rectsOverlap(it, view, 24 / z)) R.drawTutorItem(ctx, it, now, "under");
        continue;
      }
      if (R.isRevealing(it, now)) animating = true;
      if (R.rectsOverlap(it, view, 24 / z)) R.drawTutorItem(ctx, it, now);
    }

    // 5. Pen & lasso strokes — always crisp ON TOP of highlighters and tutor highlights
    for (const s of this.strokes) {
      if (s.tool === "highlighter") continue;
      if (!R.rectsOverlap(R.strokeBounds(s), view, 24 / z)) continue;
      if (s.tool === "select") {
        ctx.save();
        ctx.setLineDash([7 / z, 6 / z]);
        R.drawStroke(ctx, s, R.COLORS.lasso);
        ctx.restore();
      } else {
        R.drawStroke(ctx, s, s.color || R.COLORS.ink);
      }
    }

    // 5.5 Prof Hoo visual annotations "over" layer (hand-drawn circles, underlines, checkmarks,
    //     curved pointer arrows, and archival callout tags) rendered cleanly ON TOP of pen strokes!
    for (const it of this.tutorItems) {
      if (it.kind !== "annotation") continue;
      if (it.content?.examGrading && !this.showExamMarks) continue;
      if (overlayAnnotationIds.has(it.id)) continue;
      if (R.rectsOverlap(it, view, 24 / z)) R.drawTutorItem(ctx, it, now, "over");
    }

    // 6. Image resize handles, waiting pulse, and zoom-scaled eraser cursor
    for (const im of this.images) {
      if (im === this.hoverImage || this.gesture?.image === im) R.drawResizeHandle(ctx, im);
    }
    if (this.waitingAt) R.drawWaiting(ctx, this.waitingAt, now);
    if (this.eraserPos && (this.tool === "eraser" || this.gesture?.type === "erase")) {
      R.drawEraserCursor(ctx, this.eraserPos, this.eraserRadius());
    }

    ctx.restore();

    this.syncOverlayTransform();
    this.onRender();
    if (animating) this.requestRender();
  }

  isEmpty() {
    return !this.images.length && !this.strokes.length && !this.tutorItems.length && !this.notes.length;
  }

  // ---------- tools & styling ----------

  setTool(tool) {
    this.tool = tool || "pen";
    this.updateCursor();
    this.requestRender();
  }

  setInputMode(mode) {
    this.inputMode = mode === "stylus" ? "stylus" : "laptop";
    this.updateCursor();
    this.requestRender();
  }

  setPenColor(hex) {
    if (typeof hex === "string" && hex.trim()) this.penColor = hex.trim();
    return this.penColor;
  }

  getPenColor() {
    return this.penColor;
  }

  setPenWidth(px) {
    const w = Number(px);
    if (Number.isFinite(w) && w > 0) this.penWidth = clamp(w, 1, 48);
    return this.penWidth;
  }

  getPenWidth() {
    return this.penWidth;
  }

  setHighlighterColor(hex) {
    if (typeof hex === "string" && hex.trim()) this.highlighterColor = hex.trim();
    return this.highlighterColor;
  }

  getHighlighterColor() {
    return this.highlighterColor;
  }

  setHighlighterWidth(px) {
    const w = Number(px);
    if (Number.isFinite(w) && w > 0) this.highlighterWidth = clamp(w, 6, 48);
    return this.highlighterWidth;
  }

  updateCursor(handle = null) {
    let c = "crosshair";
    if (handle === "move" || handle === "pan") c = "grabbing";
    else if (handle === "resize") c = "nwse-resize";
    else if (handle === "grab") c = "grab";
    else if (this.spaceDown || this.tool === "hand") c = "grab";
    else if (this.tool === "move") c = "default";
    else if (this.tool === "text") c = "text";
    else if (this.tool === "eraser") c = "none";
    else c = "crosshair";
    this.canvas.style.cursor = c;
  }

  pointFromEvent(e, isPen) {
    const p = this.toDoc(e);
    const pressure = isPen && e.pressure > 0 ? e.pressure : 0.5;
    return { x: p.x, y: p.y, p: pressure, t: Math.round(performance.timeOrigin + e.timeStamp) };
  }

  hitHandle(pt) {
    const pad = Math.max(0, 8 / Math.max(0.25, this.camera.zoom) - 4);
    for (let i = this.images.length - 1; i >= 0; i--) {
      const im = this.images[i];
      const r = R.resizeHandle(im);
      if (inside(pt, { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad })) {
        return { type: "resize", image: im };
      }
    }
    return null;
  }

  // Topmost image under the point, optionally with a margin around it.
  imageAt(pt, margin = 0) {
    for (let i = this.images.length - 1; i >= 0; i--) {
      const im = this.images[i];
      if (inside(pt, { x: im.x - margin, y: im.y - margin, w: im.w + 2 * margin, h: im.h + 2 * margin })) return im;
    }
    return null;
  }

  startImageGesture(type, im, pointerId, start) {
    this.gesture = { type, image: im, pointerId, start, from: { x: im.x, y: im.y, w: im.w, h: im.h } };
    this.images = [...this.images.filter((x) => x !== im), im];
    this.updateCursor(type);
  }

  startPanGesture(e) {
    this.cancelCameraAnim();
    this.gesture = {
      type: "pan",
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCamX: this.camera.x,
      startCamY: this.camera.y
    };
    this.updateCursor("pan");
  }

  // ---------- wheel pan & cursor-centered zoom ----------

  onWheel(e) {
    if (!this.scroller || !this.scroller.contains(e.target)) return;
    if (!this.isCanvasActive()) return;

    // Allow natively scrollable exam textareas / result cards to scroll before panning the canvas.
    if (!e.ctrlKey && !e.metaKey && e.target instanceof Element) {
      const scrollable = e.target.closest("textarea, .exam-typed-input, .result-card, .exam-typed-graded");
      if (scrollable && scrollable.scrollHeight > scrollable.clientHeight + 1) {
        const atTop = scrollable.scrollTop <= 0 && e.deltaY < 0;
        const atBottom = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1 && e.deltaY > 0;
        if (!atTop && !atBottom) return;
      }
    }

    const modeScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
    let dx = e.deltaX * modeScale;
    let dy = e.deltaY * modeScale;

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const factor = Math.exp(-clamp(dy, -80, 80) * 0.0085);
      const rect = this.canvas.getBoundingClientRect();
      this.zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
      return;
    }

    e.preventDefault();
    if (e.shiftKey && Math.abs(dx) < 0.01) {
      dx = dy;
      dy = 0;
    }
    this.cancelCameraAnim();
    this.camera.x += dx / this.camera.zoom;
    this.camera.y += dy / this.camera.zoom;
    this.syncOverlayTransform();
    this.requestRender();
    this.notifyCamera();
  }

  // ---------- touch gestures (2D pan + 2-finger pinch zoom + palm rejection) ----------

  touchDown(e) {
    e.preventDefault();
    if (this.gesture || performance.now() - this.lastPenTime < PALM_MS) return;
    this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* optional */ }

    if (this.activeTouches.size === 1) {
      this.touchSession = {
        mode: "pan",
        lastX: e.clientX,
        lastY: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        moved: false
      };
    } else if (this.activeTouches.size >= 2) {
      const [a, b] = [...this.activeTouches.values()];
      this.touchSession = {
        mode: "pinch",
        lastMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        lastDist: Math.max(10, Math.hypot(b.x - a.x, b.y - a.y)),
        moved: true
      };
    }
  }

  touchMove(e) {
    if (!this.activeTouches.has(e.pointerId)) return;
    if (this.gesture || performance.now() - this.lastPenTime < PALM_MS) {
      this.activeTouches.clear();
      this.touchSession = null;
      return;
    }
    this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ts = this.touchSession;
    if (!ts) return;

    if (this.activeTouches.size >= 2) {
      const [a, b] = [...this.activeTouches.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
      if (ts.mode !== "pinch") {
        ts.mode = "pinch";
        ts.lastMid = mid;
        ts.lastDist = dist;
        ts.moved = true;
        return;
      }
      this.cancelCameraAnim();
      const rect = this.canvas.getBoundingClientRect();
      // 1. Pan by midpoint translation
      this.camera.x -= (mid.x - ts.lastMid.x) / this.camera.zoom;
      this.camera.y -= (mid.y - ts.lastMid.y) / this.camera.zoom;
      // 2. Zoom around midpoint
      const ratio = dist / Math.max(10, ts.lastDist);
      const nextZoom = clamp(this.camera.zoom * ratio, MIN_ZOOM, MAX_ZOOM);
      const sx = mid.x - rect.left;
      const sy = mid.y - rect.top;
      const world = this.screenToWorld(sx, sy);
      this.camera.zoom = nextZoom;
      this.camera.x = world.x - sx / nextZoom;
      this.camera.y = world.y - sy / nextZoom;
      ts.lastMid = mid;
      ts.lastDist = dist;
      this.syncOverlayTransform();
      this.requestRender();
      this.notifyCamera();
      return;
    }

    if (ts.mode === "pan") {
      if (!ts.moved && Math.hypot(e.clientX - ts.startX, e.clientY - ts.startY) < TOUCH_SLOP) return;
      ts.moved = true;
      this.cancelCameraAnim();
      this.camera.x -= (e.clientX - ts.lastX) / this.camera.zoom;
      this.camera.y -= (e.clientY - ts.lastY) / this.camera.zoom;
      ts.lastX = e.clientX;
      ts.lastY = e.clientY;
      this.syncOverlayTransform();
      this.requestRender();
      this.notifyCamera();
    }
  }

  touchEnd(e) {
    if (!this.activeTouches.has(e.pointerId)) return;
    const ts = this.touchSession;
    const wasTap = Boolean(ts && !ts.moved && this.activeTouches.size === 1 && performance.now() - ts.startTime < 350);
    this.activeTouches.delete(e.pointerId);
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }

    if (wasTap) {
      if (this.tool === "text") {
        const pt = this.toDoc(e);
        this.addRichNote({ x: pt.x, y: pt.y - 14, focus: true });
      } else {
        this.blurFocusedNote();
      }
    }

    if (this.activeTouches.size === 1) {
      const [rem] = this.activeTouches.values();
      this.touchSession = {
        mode: "pan",
        lastX: rem.x,
        lastY: rem.y,
        startX: rem.x,
        startY: rem.y,
        startTime: performance.now(),
        moved: true
      };
    } else if (this.activeTouches.size === 0) {
      this.touchSession = null;
    }
  }

  // ---------- pointer input (pen, highlighter, text, hand, move, eraser, lasso) ----------

  pointerDown(e) {
    if (e.pointerType === "pen") {
      this.lastPenTime = performance.now();
      this.activeTouches.clear();
      this.touchSession = null;
    }
    if (e.pointerType === "touch") {
      this.touchDown(e);
      return;
    }
    if (this.gesture) return;
    if (e.pointerType === "mouse" && e.button === 1) {
      e.preventDefault();
      this.startPanGesture(e);
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;

    this.blurFocusedNote();
    e.preventDefault();

    if (this.spaceDown || this.tool === "hand") {
      this.startPanGesture(e);
      return;
    }

    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* optional */ }
    const pt = this.toDoc(e);
    const handle = this.hitHandle(pt);
    const lassoTool = e.button !== 5 && !(e.buttons & 32) && (this.tool === "select" || this.tool === "move");

    if (handle) {
      this.startImageGesture(handle.type, handle.image, e.pointerId, pt);
    } else if (lassoTool && this.onLasso(pt)) {
      this.gesture = { type: "lasso", selection: this.selection, pointerId: e.pointerId, last: pt, start: pt };
      this.updateCursor("move");
    } else {
      // Pen eraser barrel/tail button (button 5 / buttons & 32) erases regardless of active tool.
      const activeTool = e.button === 5 || (e.buttons & 32) ? "eraser" : this.tool;
      if (activeTool === "eraser") {
        this.gesture = { type: "erase", pointerId: e.pointerId, last: pt, removed: [], selectionWas: this.selection };
        this.eraserPos = pt;
        this.eraseSegment(pt, pt);
      } else if (activeTool === "move") {
        const im = this.imageAt(pt);
        if (im) this.startImageGesture("move", im, e.pointerId, pt);
      } else if (activeTool === "text") {
        try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* optional */ }
        this.addRichNote({ x: pt.x, y: pt.y - 16, focus: true });
      } else {
        const isPen = e.pointerType === "pen";
        const isHighlighter = activeTool === "highlighter";
        const isSelect = activeTool === "select";
        const stroke = {
          id: this.nextId++,
          author: "user",
          tool: isSelect ? "select" : (isHighlighter ? "highlighter" : "pen"),
          points: [this.pointFromEvent(e, isPen)],
          width: isSelect ? LOOP_WIDTH : (isHighlighter ? this.highlighterWidth : this.penWidth),
          color: isSelect ? undefined : (isHighlighter ? this.highlighterColor : this.penColor),
          opacity: isHighlighter ? this.highlighterOpacity : 1,
          hasPressure: isPen && !isSelect && !isHighlighter,
          pointerType: e.pointerType,
          sent: false
        };
        this.strokes.push(stroke);
        this.gesture = { type: "draw", stroke, pointerId: e.pointerId, isPen };
      }
    }
    this.requestRender();
  }

  pointerMove(e) {
    if (e.pointerType === "touch") {
      this.touchMove(e);
      return;
    }
    if (e.pointerType === "pen") this.lastPenTime = performance.now();
    const g = this.gesture;
    if (!g) {
      if (e.target !== this.canvas) return;
      const pt = this.toDoc(e);
      const handle = this.hitHandle(pt);
      const near = handle ? handle.image : this.imageAt(pt, 12 / this.camera.zoom);
      const overLasso = (this.tool === "select" || this.tool === "move") && this.onLasso(pt);
      const hover = handle?.type
        ?? (this.spaceDown || this.tool === "hand"
          ? "grab"
          : (overLasso || (this.tool === "move" && this.imageAt(pt)) ? "grab" : null));
      this.updateCursor(hover);
      if (near !== this.hoverImage || this.tool === "eraser") {
        this.hoverImage = near;
        this.eraserPos = pt;
        this.requestRender();
      }
      return;
    }
    if (e.pointerId !== g.pointerId) return;

    // A mouse move with no button held means pointerup was missed: finish cleanly.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      this.pointerUp(e);
      return;
    }

    if (g.type === "pan") {
      const dx = (e.clientX - g.startClientX) / this.camera.zoom;
      const dy = (e.clientY - g.startClientY) / this.camera.zoom;
      this.camera.x = g.startCamX - dx;
      this.camera.y = g.startCamY - dy;
      this.syncOverlayTransform();
      this.requestRender();
      this.notifyCamera();
      return;
    }

    const events = e.getCoalescedEvents?.() || [];
    const list = events.length ? events : [e];
    const minDist = 0.8 / Math.max(0.5, this.camera.zoom);

    if (g.type === "draw") {
      const pts = g.stroke.points;
      for (const ev of list) {
        const p = this.pointFromEvent(ev, g.isPen);
        const last = pts[pts.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) >= minDist) pts.push(p);
      }
    } else if (g.type === "erase") {
      for (const ev of list) {
        const p = this.toDoc(ev);
        this.eraseSegment(g.last, p);
        g.last = p;
      }
      this.eraserPos = g.last;
    } else if (g.type === "lasso") {
      const p = this.toDoc(e);
      const dx = p.x - g.last.x;
      const dy = p.y - g.last.y;
      shiftSelection(g.selection, dx, dy);
      g.last = p;
    } else if (g.type === "move") {
      const p = this.toDoc(e);
      g.image.x = g.from.x + p.x - g.start.x;
      g.image.y = g.from.y + p.y - g.start.y;
    } else if (g.type === "resize") {
      const p = this.toDoc(e);
      const ratio = g.from.h / g.from.w;
      const w = Math.max(MIN_IMAGE_SIDE, g.from.w + p.x - g.start.x);
      g.image.w = w;
      g.image.h = w * ratio;
    }
    this.requestRender();
  }

  pointerUp(e) {
    if (e.pointerType === "touch") {
      this.touchEnd(e);
      return;
    }
    if (e.pointerType === "pen") this.lastPenTime = performance.now();
    const g = this.gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    this.gesture = null;
    this.updateCursor();
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }

    if (g.type === "pan") {
      this.requestRender();
      return;
    }

    let mutated = false;
    if (g.type === "draw") {
      const s = g.stroke;
      if (s.tool === "select") {
        this.finishLoop(s);
      } else {
        this.pushUndo({ type: "stroke", stroke: s });
        mutated = true;
      }
    } else if (g.type === "erase") {
      if (g.removed.length) {
        this.pushUndo({ type: "erase", removed: g.removed, selectionWas: g.selectionWas });
        mutated = true;
      }
      if (e.pointerType !== "mouse" || this.tool !== "eraser") this.eraserPos = null;
    } else if (g.type === "lasso") {
      const dx = g.last.x - g.start.x, dy = g.last.y - g.start.y;
      if (dx || dy) this.pushUndo({ type: "moveLasso", selection: g.selection, dx, dy });
    } else if (g.type === "move" || g.type === "resize") {
      const im = g.image;
      if (im.x !== g.from.x || im.y !== g.from.y || im.w !== g.from.w) {
        this.pushUndo({
          type: "transform",
          image: im,
          from: g.from,
          to: { x: im.x, y: im.y, w: im.w, h: im.h }
        });
        mutated = true;
      }
    }
    this.requestRender();
    if (mutated) this.notifyChange();
  }

  finishLoop(stroke) {
    const b = R.strokeBounds(stroke);
    if (stroke.points.length < 6 || b.w < 20 / this.camera.zoom || b.h < 14 / this.camera.zoom) {
      this.strokes = this.strokes.filter((s) => s !== stroke);
      this.onMessage(S.drawClosedLoop);
      return;
    }
    const previous = this.selection;
    const previousIndex = previous ? this.strokes.indexOf(previous.stroke) : -1;
    if (previous) this.strokes = this.strokes.filter((s) => s !== previous.stroke);
    this.selection = { stroke, polygon: stroke.points.map((p) => ({ x: p.x, y: p.y })), bounds: b };
    this.pushUndo({ type: "stroke", stroke, selectionWas: previous, previousIndex });
    this.onSelectionChange(this.selection);
  }

  onLasso(pt) {
    const sel = this.selection;
    if (!sel) return false;
    const b = sel.bounds;
    const near = 14 / Math.max(0.35, this.camera.zoom);
    if (pt.x < b.x - near || pt.x > b.x + b.w + near || pt.y < b.y - near || pt.y > b.y + b.h + near) return false;
    if (pointInPolygon(pt, sel.polygon)) return true;
    const poly = sel.polygon;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], c = poly[(i + 1) % poly.length];
      if (R.distToSegment(pt.x, pt.y, a.x, a.y, c.x, c.y) <= near) return true;
    }
    return false;
  }

  eraseSegment(a, b) {
    const radius = this.eraserRadius();
    const hit = [];
    for (const s of this.strokes) {
      const bounds = R.strokeBounds(s);
      const box = {
        x: Math.min(a.x, b.x) - radius,
        y: Math.min(a.y, b.y) - radius,
        w: Math.abs(a.x - b.x) + 2 * radius,
        h: Math.abs(a.y - b.y) + 2 * radius
      };
      if (!R.rectsOverlap(bounds, box)) continue;
      const reach = radius + (s.width || DEFAULT_PEN_WIDTH) / 2;
      const pts = s.points;
      let touched = false;
      for (let i = 0; i < pts.length && !touched; i++) {
        if (R.distToSegment(pts[i].x, pts[i].y, a.x, a.y, b.x, b.y) <= reach) touched = true;
        else if (i > 0) {
          const d = Math.min(
            R.distToSegment(a.x, a.y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y),
            R.distToSegment(b.x, b.y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y)
          );
          if (d <= reach) touched = true;
        }
      }
      if (touched) hit.push(s);
    }
    if (!hit.length) return;
    for (const s of hit) {
      this.gesture.removed.push({ stroke: s, index: this.strokes.indexOf(s) });
    }
    this.strokes = this.strokes.filter((s) => !hit.includes(s));
    if (this.selection && hit.includes(this.selection.stroke)) {
      this.selection = null;
      this.onSelectionChange(null);
    }
  }

  // ---------- draggable rich-text canvas notes (notes[]) ----------

  makeNoteId() {
    const rand = Math.random().toString(36).slice(2, 6);
    return `n_${Date.now().toString(36)}_${(this.nextId++).toString(36)}_${rand}`;
  }

  addRichNote({ x = null, y = null, w = NOTE_DEFAULT_W, html = "", bg = "#FFFDF4", focus = true } = {}) {
    const center = this.screenToWorld((this.viewWidth || 600) / 2, (this.viewHeight || 400) * 0.35);
    const note = {
      id: this.makeNoteId(),
      x: Math.round((x != null ? x : center.x - w / 2) * 10) / 10,
      y: Math.round((y != null ? y : center.y) * 10) / 10,
      w: clamp(Number(w) || NOTE_DEFAULT_W, NOTE_MIN_W, NOTE_MAX_W),
      html: sanitizeNoteHtml(html),
      bg: normalizeNoteBg(bg),
      updatedAt: Date.now()
    };
    this.notes.push(note);
    this.pushUndo({ type: "addNote", note: cloneNote(note) });
    this.syncNotesDom();
    this.requestRender();
    this.notifyChange();
    if (focus) {
      const entry = this.noteEls.get(note.id);
      if (entry?.body) {
        entry.body.focus();
        // Place caret at end of text
        try {
          const range = document.createRange();
          range.selectNodeContents(entry.body);
          range.collapse(false);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        } catch { /* ignore selection error */ }
      }
    }
    return note;
  }

  blurFocusedNote() {
    if (this.focusedNoteId == null) return;
    const entry = this.noteEls.get(this.focusedNoteId);
    entry?.body?.blur();
  }

  deleteRichNote(noteId, { recordUndo = true } = {}) {
    const idx = this.notes.findIndex((n) => n.id === noteId);
    if (idx < 0) return;
    const [removed] = this.notes.splice(idx, 1);
    if (this.focusedNoteId === noteId) {
      this.focusedNoteId = null;
      this.noteEditBaseline = null;
    }
    if (recordUndo) this.pushUndo({ type: "deleteNote", note: cloneNote(removed), index: idx });
    this.syncNotesDom();
    this.requestRender();
    this.notifyChange();
  }

  notesInBand(y0, y1) {
    return this.notes.filter((n) => {
      const h = Number(n._h) || this.noteEls.get(n.id)?.wrap?.offsetHeight || 60;
      const c = n.y + h / 2;
      return (c >= y0 && c < y1) || (n.y >= y0 - 10 && n.y < y1);
    });
  }

  clearNotesDom() {
    for (const entry of this.noteEls.values()) entry.wrap.remove();
    this.noteEls.clear();
    this.focusedNoteId = null;
    this.draggingNoteId = null;
    this.noteEditBaseline = null;
  }

  clearAnnotationOverlays() {
    for (const entry of this.annotationOverlayEls.values()) {
      entry.hlWrap?.remove();
      entry.inkWrap?.remove();
    }
    this.annotationOverlayEls.clear();
  }

  setExamMarksVisible(visible) {
    this.showExamMarks = Boolean(visible);
    this.requestRender();
  }

  // Renders pointer-events-none SVG mark overlays inside #overlay above opaque .rt-note DOM cards
  // so Prof Hoo's highlights (multiply blend) and hand-drawn circles/underlines/callouts stay 100% visible over rich-text notes.
  syncAnnotationOverlays() {
    const activeIds = new Set();
    if (!this.overlay || typeof document === "undefined") return activeIds;

    const noteBoxes = this.notes.length
      ? this.notes.map((n) => R.noteBounds(this.ctx, n))
      : null;

    for (const it of this.tutorItems) {
      if (it.kind !== "annotation" || !Array.isArray(it.ops) || !it.ops.length) continue;
      if (it.content?.examGrading && !this.showExamMarks) continue;
      const targetsNote = it.content?.target === "note"
        || Boolean(noteBoxes && noteBoxes.some((nb) => R.rectsOverlap(it, nb, 2)));
      if (!targetsNote) continue;

      activeIds.add(it.id);
      const key = `${it.x}|${it.y}|${it.w}|${it.h}|${it.ops.length}`;
      const existing = this.annotationOverlayEls.get(it.id);
      if (existing && existing.key === key) continue;
      existing?.hlWrap?.remove();
      existing?.inkWrap?.remove();

      const built = buildAnnotationSvgLayers(it);
      if (built.hlWrap) this.overlay.append(built.hlWrap);
      if (built.inkWrap) this.overlay.append(built.inkWrap);
      this.annotationOverlayEls.set(it.id, { ...built, key });
    }

    for (const [id, entry] of this.annotationOverlayEls) {
      if (!activeIds.has(id)) {
        entry.hlWrap?.remove();
        entry.inkWrap?.remove();
        this.annotationOverlayEls.delete(id);
      }
    }
    return activeIds;
  }

  syncNotesDom() {
    if (!this.overlay) return;
    const liveIds = new Set(this.notes.map((n) => n.id));
    for (const [id, entry] of this.noteEls) {
      if (!liveIds.has(id)) {
        entry.wrap.remove();
        this.noteEls.delete(id);
      }
    }
    for (const note of this.notes) {
      let entry = this.noteEls.get(note.id);
      if (!entry) {
        entry = this.buildNoteEl(note);
        this.overlay.append(entry.wrap);
        this.noteEls.set(note.id, entry);
      } else {
        this.updateNoteEl(entry, note);
      }
    }
  }

  updateNoteEl(entry, note) {
    entry.note = note;
    const { wrap, body, bgBtns } = entry;
    if (this.draggingNoteId !== note.id) {
      wrap.style.left = `${note.x}px`;
      wrap.style.top = `${note.y}px`;
      wrap.style.width = `${note.w || NOTE_DEFAULT_W}px`;
    }
    const bgColor = normalizeNoteBg(note.bg);
    const activeBgClass = bgClassFor(bgColor);
    for (const bg of BG_CHOICES) {
      wrap.classList.toggle(`bg-${bg.id}`, activeBgClass === `bg-${bg.id}`);
    }
    wrap.style.backgroundColor = bgColor;
    for (const btn of bgBtns) {
      const on = btn.dataset.bgColor === bgColor.toLowerCase();
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    // Never overwrite DOM innerHTML while the user is actively typing in this note!
    if (this.focusedNoteId !== note.id && body.innerHTML !== (note.html || "")) {
      body.innerHTML = sanitizeNoteHtml(note.html || "");
    }
    note._h = wrap.offsetHeight || note._h || 60;
  }

  buildNoteEl(initialNote) {
    const entry = { note: initialNote, wrap: null, body: null, toolbar: null, hlPopover: null, bgBtns: [] };

    const initBg = normalizeNoteBg(initialNote.bg);
    const wrap = document.createElement("div");
    wrap.className = `rt-note ${bgClassFor(initBg)}`;
    wrap.dataset.noteId = String(initialNote.id);
    wrap.style.position = "absolute";
    wrap.style.left = `${initialNote.x}px`;
    wrap.style.top = `${initialNote.y}px`;
    wrap.style.width = `${initialNote.w || NOTE_DEFAULT_W}px`;
    wrap.style.backgroundColor = initBg;
    wrap.style.pointerEvents = "auto";

    // Prevent clicks inside a note from starting strokes on #board (Space+drag / middle click still handled in capture on #scroller).
    wrap.addEventListener("pointerdown", (e) => {
      if (e.button === 1 || this.spaceDown) return;
      e.stopPropagation();
    });

    // --- Floating inline Rich Text Formatting Bar directly above the focused note ---
    const toolbar = document.createElement("div");
    toolbar.className = "rt-toolbar";
    toolbar.hidden = true;
    toolbar.addEventListener("mousedown", (e) => {
      // Keep caret & selection inside .rt-note-body when pressing formatting buttons.
      if (!e.target.closest(".rt-drag-handle")) e.preventDefault();
    });

    const dragHandle = document.createElement("button");
    dragHandle.type = "button";
    dragHandle.className = "rt-drag-handle";
    dragHandle.title = "Drag note";
    dragHandle.setAttribute("aria-label", "Drag note");
    dragHandle.textContent = "⋮⋮";

    let dragState = null;
    dragHandle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.stopPropagation();
      const note = entry.note;
      this.draggingNoteId = note.id;
      wrap.classList.add("dragging");
      try { dragHandle.setPointerCapture(e.pointerId); } catch { /* optional */ }
      dragState = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        from: { x: note.x, y: note.y, w: note.w }
      };
    });
    dragHandle.addEventListener("pointermove", (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const note = entry.note;
      const dx = (e.clientX - dragState.startClientX) / this.camera.zoom;
      const dy = (e.clientY - dragState.startClientY) / this.camera.zoom;
      note.x = Math.round((dragState.from.x + dx) * 10) / 10;
      note.y = Math.round((dragState.from.y + dy) * 10) / 10;
      wrap.style.left = `${note.x}px`;
      wrap.style.top = `${note.y}px`;
    });
    const finishDrag = (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const ds = dragState;
      dragState = null;
      this.draggingNoteId = null;
      wrap.classList.remove("dragging");
      try { dragHandle.releasePointerCapture(e.pointerId); } catch { /* optional */ }
      const note = entry.note;
      if (note.x !== ds.from.x || note.y !== ds.from.y) {
        note.updatedAt = Date.now();
        this.pushUndo({ type: "moveNote", noteId: note.id, from: ds.from, to: { x: note.x, y: note.y, w: note.w } });
        this.notifyChange();
      }
    };
    dragHandle.addEventListener("pointerup", finishDrag);
    dragHandle.addEventListener("pointercancel", finishDrag);

    const mkBtn = (label, title, cls, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `rt-btn${cls ? ` ${cls}` : ""}`;
      b.title = title;
      b.setAttribute("aria-label", title);
      b.textContent = label;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick(b);
      });
      return b;
    };

    const sep = () => {
      const s = document.createElement("span");
      s.className = "rt-sep";
      s.setAttribute("aria-hidden", "true");
      return s;
    };

    const syncHtmlFromBody = () => {
      const note = entry.note;
      const next = sanitizeNoteHtml(body.innerHTML);
      if (next !== note.html) {
        note.html = next;
        note.updatedAt = Date.now();
        note._h = wrap.offsetHeight || note._h || 60;
        this.notifyChange();
      }
    };

    const execCmd = (cmd, val = null) => {
      body.focus();
      try { document.execCommand("styleWithCSS", false, true); } catch { /* ignore */ }
      try { document.execCommand(cmd, false, val); } catch { /* ignore */ }
      syncHtmlFromBody();
      refreshFormatState();
    };

    const toggleHeading = () => {
      body.focus();
      let inHeading = false;
      try {
        const cur = String(document.queryCommandValue("formatBlock") || "").toLowerCase();
        inHeading = cur === "h2" || cur === "h3";
      } catch { /* ignore */ }
      if (!inHeading) {
        const sel = window.getSelection();
        const anchor = sel?.anchorNode;
        const el = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
        if (el?.closest?.("h2, h3")) inHeading = true;
      }
      // Use H3 so headings round-trip intact through backend sanitizeNoteHtml allowlist.
      try { document.execCommand("formatBlock", false, inHeading ? "P" : "H3"); } catch { /* ignore */ }
      syncHtmlFromBody();
      refreshFormatState();
    };

    const applyHighlight = (hex) => {
      body.focus();
      try { document.execCommand("styleWithCSS", false, true); } catch { /* ignore */ }
      if (!hex || hex === "transparent") {
        try { document.execCommand("hiliteColor", false, "transparent"); } catch { /* ignore */ }
        // Also unwrap any explicit <mark> ancestors of selection if present
        const sel = window.getSelection();
        const node = sel?.anchorNode;
        const mark = (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.("mark");
        if (mark && body.contains(mark)) {
          const frag = document.createDocumentFragment();
          while (mark.firstChild) frag.append(mark.firstChild);
          mark.replaceWith(frag);
        }
      } else {
        let applied = false;
        try { applied = document.execCommand("hiliteColor", false, hex); } catch { applied = false; }
        if (!applied) {
          const sel = window.getSelection();
          if (sel && sel.rangeCount && !sel.isCollapsed) {
            const range = sel.getRangeAt(0);
            const mark = document.createElement("mark");
            mark.style.backgroundColor = hex;
            try { range.surroundContents(mark); } catch { /* multi-block selection */ }
          }
        }
      }
      syncHtmlFromBody();
      refreshFormatState();
    };

    const bBtn = mkBtn("B", "Bold (Ctrl+B)", "rt-btn-bold", () => execCmd("bold"));
    const iBtn = mkBtn("I", "Italic (Ctrl+I)", "rt-btn-italic", () => execCmd("italic"));
    const uBtn = mkBtn("U", "Underline (Ctrl+U)", "rt-btn-underline", () => execCmd("underline"));

    // Highlight button + 4-swatch highlight popover
    const hlGroup = document.createElement("span");
    hlGroup.className = "rt-hl-group";
    const hlPopover = document.createElement("span");
    hlPopover.className = "rt-hl-popover";
    hlPopover.hidden = true;
    const hlBtn = mkBtn("H", "Text highlight", "rt-btn-hl", () => {
      hlPopover.hidden = !hlPopover.hidden;
      hlBtn.classList.toggle("active", !hlPopover.hidden);
    });
    for (const hex of R.HIGHLIGHTER_COLORS) {
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "rt-swatch rt-hl-swatch";
      sw.style.backgroundColor = hex;
      sw.title = `Highlight ${hex}`;
      sw.setAttribute("aria-label", `Highlight ${hex}`);
      sw.addEventListener("mousedown", (e) => e.preventDefault());
      sw.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        applyHighlight(hex);
        hlPopover.hidden = true;
        hlBtn.classList.remove("active");
      });
      hlPopover.append(sw);
    }
    const hlClear = document.createElement("button");
    hlClear.type = "button";
    hlClear.className = "rt-swatch rt-swatch-clear";
    hlClear.title = "Clear highlight";
    hlClear.setAttribute("aria-label", "Clear highlight");
    hlClear.textContent = "∅";
    hlClear.addEventListener("mousedown", (e) => e.preventDefault());
    hlClear.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      applyHighlight("transparent");
      hlPopover.hidden = true;
      hlBtn.classList.remove("active");
    });
    hlPopover.append(hlClear);
    hlGroup.append(hlBtn, hlPopover);

    const h2Btn = mkBtn("H2", "Heading", "rt-btn-h2", toggleHeading);
    const ulBtn = mkBtn("•", "Bullet list", "rt-btn-ul", () => execCmd("insertUnorderedList"));

    // Card tint swatches (Transparent, Cream, Blush, Mint) — stored as validated CSS colors
    const bgGroup = document.createElement("span");
    bgGroup.className = "rt-bg-group";
    const bgBtns = BG_CHOICES.map((choice) => {
      const isInit = initBg.toLowerCase() === choice.color.toLowerCase();
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = `rt-swatch rt-bg-swatch rt-bg-${choice.id}${isInit ? " active" : ""}`;
      sw.dataset.bg = choice.id;
      sw.dataset.bgColor = choice.color.toLowerCase();
      sw.title = `Card tint: ${choice.label}`;
      sw.setAttribute("aria-label", `Card tint: ${choice.label}`);
      sw.setAttribute("aria-pressed", String(isInit));
      if (choice.color !== "transparent") sw.style.backgroundColor = choice.color;
      sw.addEventListener("mousedown", (e) => e.preventDefault());
      sw.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const note = entry.note;
        if (note.bg.toLowerCase() === choice.color.toLowerCase()) return;
        const fromBg = note.bg;
        note.bg = choice.color;
        note.updatedAt = Date.now();
        this.updateNoteEl(entry, note);
        this.pushUndo({ type: "editNote", noteId: note.id, fromHtml: note.html, toHtml: note.html, fromBg, toBg: choice.color });
        if (this.noteEditBaseline?.id === note.id) this.noteEditBaseline.bg = choice.color;
        this.notifyChange();
      });
      bgGroup.append(sw);
      return sw;
    });

    const delBtn = mkBtn("×", "Delete note", "rt-btn-del", () => this.deleteRichNote(entry.note.id));

    toolbar.append(dragHandle, sep(), bBtn, iBtn, uBtn, hlGroup, sep(), h2Btn, ulBtn, sep(), bgGroup, sep(), delBtn);

    // --- Editable body ---
    const body = document.createElement("div");
    body.className = "rt-note-body";
    body.contentEditable = "true";
    body.spellcheck = true;
    body.setAttribute("role", "textbox");
    body.setAttribute("aria-multiline", "true");
    body.setAttribute("aria-label", "Rich text canvas note");
    body.dataset.placeholder = "Type a note…";
    body.innerHTML = sanitizeNoteHtml(initialNote.html || "");

    const refreshFormatState = () => {
      try {
        bBtn.classList.toggle("active", document.queryCommandState("bold"));
        iBtn.classList.toggle("active", document.queryCommandState("italic"));
        uBtn.classList.toggle("active", document.queryCommandState("underline"));
        ulBtn.classList.toggle("active", document.queryCommandState("insertUnorderedList"));
        const blk = String(document.queryCommandValue("formatBlock") || "").toLowerCase();
        h2Btn.classList.toggle("active", blk === "h2" || blk === "h3");
      } catch { /* ignore */ }
    };

    body.addEventListener("focus", () => {
      const note = entry.note;
      this.focusedNoteId = note.id;
      this.noteEditBaseline = { id: note.id, html: note.html, bg: note.bg };
      wrap.classList.add("focused");
      toolbar.hidden = false;
      refreshFormatState();
    });

    body.addEventListener("blur", (e) => {
      if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
      const note = entry.note;
      const finalHtml = sanitizeNoteHtml(body.innerHTML);
      const plain = R.extractNotePlainText(finalHtml);
      note.html = finalHtml;
      note._h = wrap.offsetHeight || note._h || 60;
      wrap.classList.remove("focused");
      toolbar.hidden = true;
      hlPopover.hidden = true;
      hlBtn.classList.remove("active");
      if (this.focusedNoteId === note.id) this.focusedNoteId = null;

      const base = this.noteEditBaseline?.id === note.id ? this.noteEditBaseline : null;
      this.noteEditBaseline = null;

      // Remove empty abandoned note created with no text
      if (!plain && base && !R.extractNotePlainText(base.html)) {
        this.notes = this.notes.filter((n) => n.id !== note.id);
        this.undoStack = this.undoStack.filter((u) => !(u.type === "addNote" && u.note?.id === note.id));
        this.syncNotesDom();
        this.requestRender();
        this.notifyChange();
        return;
      }

      if (base && (base.html !== note.html || base.bg !== note.bg)) {
        note.updatedAt = Date.now();
        this.pushUndo({ type: "editNote", noteId: note.id, fromHtml: base.html, toHtml: note.html, fromBg: base.bg, toBg: note.bg });
        this.notifyChange();
      }
    });

    body.addEventListener("input", () => {
      syncHtmlFromBody();
      refreshFormatState();
    });
    body.addEventListener("keyup", refreshFormatState);
    body.addEventListener("mouseup", refreshFormatState);

    body.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        body.blur();
        return;
      }
      e.stopPropagation();
    });

    // Keep text paste inside rich-text notes from triggering app.js's global image-only paste warning!
    body.addEventListener("paste", (e) => {
      const items = [...(e.clipboardData?.items || [])];
      const hasImg = items.some((i) => i.kind === "file" && i.type.startsWith("image/"));
      if (hasImg) return; // let image paste pass through to board if desired
      e.stopPropagation();
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") || "";
      if (text) {
        try { document.execCommand("insertText", false, text); } catch {
          body.append(document.createTextNode(text));
        }
        syncHtmlFromBody();
      }
    });

    // --- Right-edge width resize grip ---
    const resizeHandle = document.createElement("div");
    resizeHandle.className = "rt-resize-handle";
    resizeHandle.title = "Drag to resize width";
    let resState = null;
    resizeHandle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.stopPropagation();
      const note = entry.note;
      this.draggingNoteId = note.id;
      try { resizeHandle.setPointerCapture(e.pointerId); } catch { /* optional */ }
      resState = { pointerId: e.pointerId, startClientX: e.clientX, from: { x: note.x, y: note.y, w: note.w } };
    });
    resizeHandle.addEventListener("pointermove", (e) => {
      if (!resState || e.pointerId !== resState.pointerId) return;
      const note = entry.note;
      const dx = (e.clientX - resState.startClientX) / this.camera.zoom;
      note.w = Math.round(clamp(resState.from.w + dx, NOTE_MIN_W, NOTE_MAX_W));
      wrap.style.width = `${note.w}px`;
      note._h = wrap.offsetHeight || note._h || 60;
    });
    const finishResize = (e) => {
      if (!resState || e.pointerId !== resState.pointerId) return;
      const rs = resState;
      resState = null;
      this.draggingNoteId = null;
      try { resizeHandle.releasePointerCapture(e.pointerId); } catch { /* optional */ }
      const note = entry.note;
      if (note.w !== rs.from.w) {
        note.updatedAt = Date.now();
        this.pushUndo({ type: "moveNote", noteId: note.id, from: rs.from, to: { x: note.x, y: note.y, w: note.w } });
        this.notifyChange();
      }
    };
    resizeHandle.addEventListener("pointerup", finishResize);
    resizeHandle.addEventListener("pointercancel", finishResize);

    wrap.append(toolbar, body, resizeHandle);
    entry.wrap = wrap;
    entry.body = body;
    entry.toolbar = toolbar;
    entry.hlPopover = hlPopover;
    entry.bgBtns = bgBtns;
    return entry;
  }

  // ---------- symmetric undo & redo ----------

  pushUndo(entry) {
    this.undoStack.push(entry);
    this.redoStack = [];
    this.notifyHistory();
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    if (this.gesture) return;
    const a = this.undoStack.pop();
    if (!a) {
      this.onMessage(S.nothingToUndo);
      return;
    }

    if (a.type === "shift") {
      this.applyShift(a.y + a.dy, -a.dy);
    } else if (a.type === "stroke") {
      this.strokes = this.strokes.filter((s) => s !== a.stroke);
      if (this.selection?.stroke === a.stroke) {
        this.selection = null;
        if (a.selectionWas && a.previousIndex >= 0) {
          this.strokes.splice(Math.min(a.previousIndex, this.strokes.length), 0, a.selectionWas.stroke);
          this.selection = a.selectionWas;
        }
        this.onSelectionChange(this.selection);
      }
    } else if (a.type === "erase") {
      const restored = [...a.removed].sort((x, y) => x.index - y.index);
      for (const { stroke, index } of restored) this.strokes.splice(Math.min(index, this.strokes.length), 0, stroke);
      if (!this.selection && a.selectionWas && restored.some((r) => r.stroke === a.selectionWas.stroke)) {
        this.selection = a.selectionWas;
        this.onSelectionChange(this.selection);
      }
    } else if (a.type === "moveLasso") {
      shiftSelection(a.selection, -a.dx, -a.dy);
    } else if (a.type === "annotations") {
      this.tutorItems = this.tutorItems.filter((it) => !a.items.includes(it));
    } else if (a.type === "tutorItem") {
      this.tutorItems = this.tutorItems.filter((it) => it !== a.item);
    } else if (a.type === "paste") {
      this.images = this.images.filter((im) => im !== a.image);
    } else if (a.type === "transform") {
      Object.assign(a.image, a.from);
    } else if (a.type === "addNote") {
      this.notes = this.notes.filter((n) => n.id !== a.note.id);
      this.syncNotesDom();
    } else if (a.type === "deleteNote") {
      this.notes.splice(Math.min(a.index, this.notes.length), 0, cloneNote(a.note));
      this.syncNotesDom();
    } else if (a.type === "moveNote") {
      const n = this.notes.find((x) => x.id === a.noteId);
      if (n) {
        Object.assign(n, a.from);
        this.syncNotesDom();
      }
    } else if (a.type === "editNote") {
      const n = this.notes.find((x) => x.id === a.noteId);
      if (n) {
        n.html = a.fromHtml;
        if (a.fromBg) n.bg = a.fromBg;
        this.syncNotesDom();
      }
    } else if (a.type === "clear") {
      this.images = a.snapshot.images;
      this.strokes = a.snapshot.strokes;
      this.tutorItems = a.snapshot.tutorItems;
      this.notes = (a.snapshot.notes || []).map(cloneNote);
      this.syncNotesDom();
      if (a.snapshot.selection) {
        this.selection = a.snapshot.selection;
        this.onSelectionChange(this.selection);
      }
    }

    this.redoStack.push(a);
    this.requestRender();
    this.notifyHistory();
    this.notifyChange();
  }

  redo() {
    if (this.gesture) return;
    const a = this.redoStack.pop();
    if (!a) {
      this.onMessage("Nothing to redo.");
      return;
    }

    if (a.type === "shift") {
      this.applyShift(a.y, a.dy);
    } else if (a.type === "stroke") {
      if (a.selectionWas) this.strokes = this.strokes.filter((s) => s !== a.selectionWas.stroke);
      this.strokes.push(a.stroke);
      if (a.stroke.tool === "select") {
        this.selection = { stroke: a.stroke, polygon: a.stroke.points.map((p) => ({ x: p.x, y: p.y })), bounds: R.strokeBounds(a.stroke) };
        this.onSelectionChange(this.selection);
      }
    } else if (a.type === "erase") {
      const set = new Set(a.removed.map((r) => r.stroke));
      this.strokes = this.strokes.filter((s) => !set.has(s));
      if (this.selection && set.has(this.selection.stroke)) {
        this.selection = null;
        this.onSelectionChange(null);
      }
    } else if (a.type === "moveLasso") {
      shiftSelection(a.selection, a.dx, a.dy);
    } else if (a.type === "annotations") {
      this.tutorItems.push(...a.items);
    } else if (a.type === "tutorItem") {
      this.tutorItems.push(a.item);
    } else if (a.type === "paste") {
      this.images.push(a.image);
    } else if (a.type === "transform") {
      if (a.to) Object.assign(a.image, a.to);
    } else if (a.type === "addNote") {
      this.notes.push(cloneNote(a.note));
      this.syncNotesDom();
    } else if (a.type === "deleteNote") {
      this.notes = this.notes.filter((n) => n.id !== a.note.id);
      this.syncNotesDom();
    } else if (a.type === "moveNote") {
      const n = this.notes.find((x) => x.id === a.noteId);
      if (n) {
        Object.assign(n, a.to);
        this.syncNotesDom();
      }
    } else if (a.type === "editNote") {
      const n = this.notes.find((x) => x.id === a.noteId);
      if (n) {
        n.html = a.toHtml;
        if (a.toBg) n.bg = a.toBg;
        this.syncNotesDom();
      }
    } else if (a.type === "clear") {
      this.images = [];
      this.strokes = [];
      this.tutorItems = [];
      this.notes = [];
      this.selection = null;
      this.waitingAt = null;
      this.clearNotesDom();
      this.onSelectionChange(null);
    }

    this.undoStack.push(a);
    this.requestRender();
    this.notifyHistory();
    this.notifyChange();
  }

  clear() {
    if (this.isEmpty() || this.locked) return;
    this.pushUndo({
      type: "clear",
      snapshot: {
        images: this.images,
        strokes: this.strokes,
        tutorItems: this.tutorItems,
        notes: this.notes.map(cloneNote),
        selection: this.selection
      }
    });
    this.images = [];
    this.strokes = [];
    this.tutorItems = [];
    this.notes = [];
    this.selection = null;
    this.waitingAt = null;
    this.clearNotesDom();
    this.clearAnnotationOverlays();
    this.onSelectionChange(null);
    this.resetView({ smooth: false });
    this.requestRender();
    this.notifyChange();
  }

  // ---------- images & verified diagrams ----------

  async addImage(blobOrSpec, opts = {}) {
    if (blobOrSpec instanceof Blob) return this.pasteImage(blobOrSpec, opts);
    return this.insertImage(blobOrSpec);
  }

  async pasteImage(blob, { column = false, maxW: customMaxW = null, anchor = null, dropPoint = null } = {}) {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      URL.revokeObjectURL(url);
      this.onMessage(S.imageUnreadable);
      return null;
    }
    const dpr = window.devicePixelRatio || 1;
    let w = img.naturalWidth / dpr;
    let h = img.naturalHeight / dpr;
    const col = this.columnMetrics();
    const viewW = this.viewWidth / this.camera.zoom;
    const maxW = customMaxW ?? (column ? Math.min(360, col.w) : Math.min(640, Math.max(260, viewW - 4 * MARGIN)));
    if (w > maxW) {
      h = (h * maxW) / w;
      w = maxW;
    }
    let x = this.camera.x + 2 * MARGIN;
    let y;
    if (column) {
      x = Math.max(col.x, col.x + col.w - w);
      const startY = anchor
        ? Math.max(this.camera.y + 84 / this.camera.zoom, anchor.y + anchor.h + 14)
        : Math.max(84, this.contentBottom() ? this.contentBottom() + 18 : this.camera.y + 84 / this.camera.zoom);
      y = this.findFreeY(col.x, startY, col.w, h, 14);
    } else if (dropPoint) {
      x = Math.round(dropPoint.x - w / 2);
      y = Math.round(dropPoint.y - h / 2);
    } else {
      y = this.findFreeY(x, this.camera.y + 80 / this.camera.zoom, w, h);
    }
    const item = { id: this.nextId++, kind: "image", img, x, y, w, h };
    this.images.push(item);
    this.pushUndo({ type: "paste", image: item });
    this.ensureHeight(y + h);
    this.scrollIntoView({ x, y: y - 30, w, h: h + 30 });
    this.requestRender();
    this.notifyChange();
    if (this.uploadImage) this.storeImage(item, blob);
    return item;
  }

  addVerifiedDiagram(diagram, { title = "Verified Diagram", assertionsPassed = true, meta = {}, template = "", anchor = null } = {}) {
    const seed = this.nextId * 7919;
    const isLaptop = this.inputMode === "laptop";
    const col = this.columnMetrics();
    const viewW = this.viewWidth / this.camera.zoom;
    const maxWidth = isLaptop ? Math.min(620, col.w) : Math.min(580, Math.max(280, viewW - 2 * MARGIN));
    const layout = R.layoutVerifiedDiagram(this.ctx, diagram, {
      title,
      assertionsPassed,
      meta,
      maxWidth,
      maxHeight: 380,
      seed
    });
    const content = {
      kind: "verified_diagram",
      title,
      template,
      assertionsPassed: Boolean(assertionsPassed),
      meta,
      diagram
    };
    let item;
    if (isLaptop) {
      const startY = anchor
        ? Math.max(this.camera.y + 84 / this.camera.zoom, anchor.y + anchor.h + 16)
        : Math.max(84, this.contentBottom() ? this.contentBottom() + 18 : this.camera.y + 84 / this.camera.zoom);
      const y = this.findFreeY(col.x, startY, col.w, layout.h, 16);
      item = { id: this.nextId++, author: "tutor", kind: "diagram", x: col.x, y, w: layout.w, h: layout.h, ops: layout.ops, content };
      this.tutorItems.push(item);
      this.ensureHeight(y + layout.h);
      this.scrollIntoView(item);
    } else {
      item = this.placeBlock([layout], anchor || this.defaultAnchor(), "diagram");
      item.content = content;
    }
    this.pushUndo({ type: "tutorItem", item });
    this.requestRender();
    this.notifyChange();
    return item;
  }

  // ---------- exam pages & bands ----------

  addFixedItem({ kind, x, y, w, h, ops, content }) {
    const item = { id: this.nextId++, author: "tutor", kind, x, y, w, h, ops, content };
    this.tutorItems.push(item);
    this.ensureHeight(y + h);
    this.requestRender();
    return item;
  }

  applyShift(y, dy) {
    const moved = (top) => top >= y;
    for (const it of this.tutorItems) if (moved(it.y)) it.y += dy;
    for (const im of this.images) if (moved(im.y)) im.y += dy;
    for (const s of this.strokes) {
      if (!moved(R.strokeBounds(s).y)) continue;
      for (const p of s.points) p.y += dy;
      delete s._bounds;
    }
    for (const n of this.notes) {
      if (moved(n.y)) n.y += dy;
    }
    this.syncNotesDom();
    this.ensureHeight(this.contentBottom());
  }

  shiftBelow(y, dy) {
    this.applyShift(y, dy);
    this.pushUndo({ type: "shift", y, dy });
    this.requestRender();
    this.notifyChange();
  }

  // Pen strokes (and optionally highlighters) whose vertical center lies in the band.
  strokesInBand(y0, y1, { includeHighlighter = false } = {}) {
    return this.strokes.filter((s) => {
      if (s.tool !== "pen" && !(includeHighlighter && s.tool === "highlighter")) return false;
      const b = R.strokeBounds(s);
      const c = b.y + b.h / 2;
      return c >= y0 && c < y1;
    });
  }

  // Renders pen + highlighter strokes + rich-text notes + user images inside [y0, y1] as a PNG data URL (or null if empty).
  renderBandToDataUrl(y0, y1, { maxSide = 1400, includeImages = true } = {}) {
    const strokes = this.strokesInBand(y0, y1, { includeHighlighter: true });
    const notes = this.notesInBand(y0, y1);
    const images = includeImages
      ? this.images.filter((im) => !im.source && (im.y + im.h / 2) >= y0 && (im.y + im.h / 2) < y1)
      : [];
    return R.renderBandToDataUrl(strokes, notes, { images, maxSide });
  }

  renderBandWithMeta(y0, y1, { maxSide = 1400, includeImages = true } = {}) {
    const strokes = this.strokesInBand(y0, y1, { includeHighlighter: true });
    const notes = this.notesInBand(y0, y1);
    const images = includeImages
      ? this.images.filter((im) => !im.source && (im.y + im.h / 2) >= y0 && (im.y + im.h / 2) < y1)
      : [];
    const res = R.renderBandWithMeta(strokes, notes, { images, maxSide });
    return res ? { ...res, strokes: strokes.filter((s) => s.tool === "pen") } : null;
  }

  // Pen strokes with at least 60% of their points inside the lasso loop.
  strokesInSelection(selection) {
    if (!selection) return [];
    return this.strokes.filter((s) => {
      if (s.tool !== "pen" || !s.points.length) return false;
      const inPoly = s.points.filter((p) => pointInPolygon(p, selection.polygon)).length;
      return inPoly / s.points.length >= 0.6;
    });
  }

  addAnnotation(built, { content = {}, instant = false, recordUndo = true, silent = false } = {}) {
    if (!built || !Array.isArray(built.ops) || !built.ops.length) return null;
    const item = {
      id: this.nextId++,
      author: "tutor",
      kind: "annotation",
      x: built.x,
      y: built.y,
      w: built.w,
      h: built.h,
      ops: built.ops,
      content
    };
    if (!instant) {
      const total = R.scheduleWriting(this.ctx, item.ops);
      if (total > 0) {
        const speed = Math.max(1, total / Math.min(2400, R.WRITE.maxMs));
        item.write = { start: performance.now(), total, speed };
      }
    }
    this.tutorItems.push(item);
    this.ensureHeight(item.y + item.h);
    if (recordUndo) this.pushUndo({ type: "annotations", items: [item] });
    if (!silent) {
      this.requestRender();
      this.notifyChange();
    }
    return item;
  }

  addAnnotations(list) {
    const items = [];
    let delay = 0;
    const now = performance.now();
    for (const { annotation, content, margin } of list) {
      let { x, y } = annotation;
      if (margin) {
        const layout = { w: annotation.w, h: annotation.h, ops: annotation.ops };
        const best = this.bestPlacement([layout], margin.anchor, { minX: margin.minX });
        if (best) ({ x, y } = best);
        else {
          x = margin.solution.x;
          y = this.findFreeY(x, margin.solution.y + margin.solution.h + 18, annotation.w, annotation.h);
        }
      }
      const item = { id: this.nextId++, author: "tutor", kind: "annotation", x, y, w: annotation.w, h: annotation.h, ops: annotation.ops, content };
      const total = R.scheduleWriting(this.ctx, item.ops);
      if (total > 0) {
        const speed = Math.max(1, total / R.WRITE.maxMs);
        item.write = { start: now + delay, total, speed };
        delay += total / speed + 120;
      }
      this.tutorItems.push(item);
      items.push(item);
      this.ensureHeight(y + annotation.h);
    }
    if (items.length) this.pushUndo({ type: "annotations", items });
    this.requestRender();
    this.notifyChange();
    return { items, durationMs: delay };
  }

  async insertImage({ sha, url, naturalW, naturalH, source }) {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      this.onMessage(S.imageUnreadable);
      return null;
    }
    let w = naturalW || img.naturalWidth;
    let h = naturalH || img.naturalHeight;
    const viewW = this.viewWidth / this.camera.zoom;
    const maxW = Math.min(640, Math.max(260, viewW - 4 * MARGIN));
    if (w > maxW) {
      h = (h * maxW) / w;
      w = maxW;
    }
    const x = this.camera.x + 2 * MARGIN;
    const y = this.findFreeY(x, this.camera.y + 80 / this.camera.zoom, w, h);
    const item = { id: this.nextId++, kind: "image", img, blob: sha, x, y, w, h, source };
    this.images.push(item);
    this.pushUndo({ type: "paste", image: item });
    this.ensureHeight(y + h);
    this.scrollIntoView({ x, y: y - 30, w, h: h + 30 });
    this.requestRender();
    this.notifyChange();
    return item;
  }

  selectionSources() {
    const sel = this.selection;
    if (!sel) return [];
    const seen = new Set();
    const out = [];
    for (const im of this.images) {
      if (!im.source || !R.rectsOverlap(im, sel.bounds)) continue;
      const centerIn = pointInPolygon({ x: im.x + im.w / 2, y: im.y + im.h / 2 }, sel.polygon);
      const vertexIn = sel.polygon.some((p) => inside(p, im));
      if (!centerIn && !vertexIn) continue;
      const key = `${im.source.documentId}:${im.source.page}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ documentId: im.source.documentId, page: im.source.page });
    }
    return out;
  }

  async storeImage(item, blob) {
    item.uploading = true;
    try {
      const { sha } = await this.uploadImage(blob);
      item.blob = sha;
      delete item.uploading;
      this.notifyChange();
    } catch {
      this.images = this.images.filter((im) => im !== item);
      this.undoStack = this.undoStack.filter((a) => a.image !== item);
      this.requestRender();
      this.onMessage(S.imageUploadFailed);
    }
  }

  // ---------- saving, loading & live remote SSE merge ----------

  serialize(extra = {}) {
    const r1 = (n) => Math.round(n * 10) / 10;
    const r2 = (n) => Math.round(n * 100) / 100;
    return {
      v: 1,
      strokes: this.strokes
        .filter((s) => s.tool === "pen" || s.tool === "highlighter")
        .map((s) => {
          const out = {
            id: s.id,
            tool: s.tool,
            width: s.width,
            sent: Boolean(s.sent),
            points: s.points.map((p) => ({ x: r1(p.x), y: r1(p.y), p: r2(p.p), t: p.t }))
          };
          if (s.color) out.color = s.color;
          if (s.opacity != null && s.opacity !== 1) out.opacity = r2(s.opacity);
          return out;
        }),
      images: this.images
        .filter((im) => im.blob)
        .map((im) => ({ id: im.id, blob: im.blob, x: r1(im.x), y: r1(im.y), w: r1(im.w), h: r1(im.h), source: im.source })),
      items: this.tutorItems.map((it) => ({ id: it.id, kind: it.kind, x: it.x, y: it.y, w: it.w, h: it.h, ops: it.ops, content: it.content })),
      notes: this.notes.map((n) => ({
        id: String(n.id),
        x: r1(n.x),
        y: r1(n.y),
        w: r1(n.w || NOTE_DEFAULT_W),
        html: sanitizeNoteHtml(n.html || ""),
        bg: normalizeNoteBg(n.bg),
        updatedAt: Number(n.updatedAt) || Date.now()
      })),
      ...extra
    };
  }

  load(doc = {}) {
    this.cancelCameraAnim();
    this.images = [];
    this.strokes = [];
    this.tutorItems = [];
    this.notes = [];
    this.clearNotesDom();
    this.clearAnnotationOverlays();
    this.showExamMarks = true;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = null;
    this.waitingAt = null;
    this.gesture = null;
    this.hoverImage = null;
    this.camera = { x: 0, y: 0, zoom: 1 };
    this.onSelectionChange(null);

    let maxId = 0;
    for (const s of doc.strokes || []) {
      maxId = Math.max(maxId, Number(s.id) || 0);
      const isHl = s.tool === "highlighter";
      this.strokes.push({
        ...s,
        author: "user",
        tool: isHl ? "highlighter" : "pen",
        width: s.width || (isHl ? DEFAULT_HIGHLIGHTER_WIDTH : DEFAULT_PEN_WIDTH),
        color: s.color || (isHl ? R.HIGHLIGHTER_COLORS[0] : R.COLORS.ink),
        opacity: s.opacity != null ? s.opacity : (isHl ? DEFAULT_HIGHLIGHTER_OPACITY : 1),
        hasPressure: !isHl && Array.isArray(s.points) && s.points.some((p) => p.p !== 0.5),
        sent: Boolean(s.sent)
      });
    }
    for (const im of doc.images || []) {
      maxId = Math.max(maxId, Number(im.id) || 0);
      const img = new Image();
      img.src = blobUrl(im.blob);
      img.decode().then(() => this.requestRender()).catch(() => {});
      this.images.push({ id: im.id, kind: "image", img, blob: im.blob, x: im.x, y: im.y, w: im.w, h: im.h, source: im.source });
    }
    for (const it of doc.items || []) {
      maxId = Math.max(maxId, Number(it.id) || 0);
      this.tutorItems.push({ ...it, author: "tutor" });
    }
    for (const n of doc.notes || []) {
      const nid = String(n.id || this.makeNoteId());
      this.notes.push({
        id: nid,
        x: Number(n.x) || 0,
        y: Number(n.y) || 0,
        w: clamp(Number(n.w) || NOTE_DEFAULT_W, NOTE_MIN_W, NOTE_MAX_W),
        html: sanitizeNoteHtml(n.html || ""),
        bg: normalizeNoteBg(n.bg),
        updatedAt: Number(n.updatedAt) || Date.now()
      });
    }
    this.nextId = maxId + 1;
    this.syncNotesDom();
    this.syncOverlayTransform();
    this.notifyHistory();
    this.notifyCamera();
    this.requestRender();
  }

  // Live SSE sync update: cleanly applies remote strokes, images, tutorItems, and notes WITHOUT disturbing
  // an active pointer gesture, an actively focused/dragged rich-text note, or the user's current camera!
  applyRemoteDoc(doc) {
    if (!doc || typeof doc !== "object") return;
    let maxId = this.nextId - 1;

    // 1. Strokes: adopt incoming pen/highlighter strokes while keeping active live draw stroke & local lasso intact.
    const activeStroke = this.gesture?.type === "draw" ? this.gesture.stroke : null;
    const lassoStroke = this.selection?.stroke || null;
    const nextStrokes = [];
    for (const s of doc.strokes || []) {
      maxId = Math.max(maxId, Number(s.id) || 0);
      if (activeStroke && s.id === activeStroke.id) continue;
      const isHl = s.tool === "highlighter";
      nextStrokes.push({
        ...s,
        author: "user",
        tool: isHl ? "highlighter" : "pen",
        width: s.width || (isHl ? DEFAULT_HIGHLIGHTER_WIDTH : DEFAULT_PEN_WIDTH),
        color: s.color || (isHl ? R.HIGHLIGHTER_COLORS[0] : R.COLORS.ink),
        opacity: s.opacity != null ? s.opacity : (isHl ? DEFAULT_HIGHLIGHTER_OPACITY : 1),
        hasPressure: !isHl && Array.isArray(s.points) && s.points.some((p) => p.p !== 0.5),
        sent: Boolean(s.sent)
      });
    }
    if (lassoStroke) nextStrokes.push(lassoStroke);
    if (activeStroke) nextStrokes.push(activeStroke);
    this.strokes = nextStrokes;

    // 2. Images: reuse already-decoded Image instances by blob sha so slides never flash; keep uploading/dragged images.
    const existingImgByBlob = new Map();
    for (const im of this.images) {
      if (im.blob && im.img) existingImgByBlob.set(im.blob, im.img);
    }
    const movingImg = (this.gesture?.type === "move" || this.gesture?.type === "resize") ? this.gesture.image : null;
    const uploadingImgs = this.images.filter((im) => im.uploading && !im.blob);
    const nextImages = [];
    for (const im of doc.images || []) {
      maxId = Math.max(maxId, Number(im.id) || 0);
      if (movingImg && movingImg.id === im.id) {
        nextImages.push(movingImg);
        continue;
      }
      let img = existingImgByBlob.get(im.blob);
      if (!img) {
        img = new Image();
        img.src = blobUrl(im.blob);
        img.decode().then(() => this.requestRender()).catch(() => {});
      }
      nextImages.push({ id: im.id, kind: "image", img, blob: im.blob, x: im.x, y: im.y, w: im.w, h: im.h, source: im.source });
    }
    for (const up of uploadingImgs) nextImages.push(up);
    this.images = nextImages;

    // 3. Tutor items: keep ongoing write-on animation on items already present locally.
    const existingItemsById = new Map(this.tutorItems.map((it) => [it.id, it]));
    const nextItems = [];
    for (const it of doc.items || []) {
      maxId = Math.max(maxId, Number(it.id) || 0);
      const prev = existingItemsById.get(it.id);
      if (prev && prev.write) nextItems.push(prev);
      else nextItems.push({ ...it, author: "tutor" });
    }
    this.tutorItems = nextItems;

    // 4. Rich-text notes: preserve whichever note the local user is currently typing in or dragging!
    const protectedId = this.focusedNoteId ?? this.draggingNoteId;
    const protectedNote = protectedId != null ? this.notes.find((n) => n.id === protectedId) : null;
    const nextNotes = [];
    let sawProtected = false;
    for (const n of doc.notes || []) {
      const nid = String(n.id || this.makeNoteId());
      if (protectedNote && nid === String(protectedNote.id)) {
        nextNotes.push(protectedNote);
        sawProtected = true;
      } else {
        nextNotes.push({
          id: nid,
          x: Number(n.x) || 0,
          y: Number(n.y) || 0,
          w: clamp(Number(n.w) || NOTE_DEFAULT_W, NOTE_MIN_W, NOTE_MAX_W),
          html: sanitizeNoteHtml(n.html || ""),
          bg: normalizeNoteBg(n.bg),
          updatedAt: Number(n.updatedAt) || Date.now()
        });
      }
    }
    if (protectedNote && !sawProtected) nextNotes.push(protectedNote);
    this.notes = nextNotes;

    this.nextId = Math.max(this.nextId, maxId + 1);
    this.syncNotesDom();
    this.requestRender();

    for (const fn of this.remoteListeners) {
      try { fn(doc); } catch { /* ignore */ }
    }
  }

  // ---------- layout of tutor output ----------

  occupiedRects() {
    return [
      ...this.images.map((im) => ({ x: im.x, y: im.y, w: im.w, h: im.h })),
      ...this.strokes.map((s) => R.strokeBounds(s)),
      ...this.tutorItems,
      ...this.notes.map((n) => R.noteBounds(this.ctx, n))
    ];
  }

  findFreeY(x, y, w, h, gap = 16) {
    const rects = this.occupiedRects();
    let cy = y;
    for (let i = 0; i < 1000; i++) {
      const box = { x, y: cy, w, h };
      const hits = rects.filter((r) => R.rectsOverlap(box, r, gap));
      if (!hits.length) return cy;
      cy = Math.max(...hits.map((r) => r.y + r.h)) + gap + 1;
    }
    return cy;
  }

  // Rasterizes everything inside world region [x0..x1] x [y0..y1] into a coarse occupancy grid.
  occupancy(x0, x1, y0, y1) {
    const cols = Math.max(1, Math.ceil((x1 - x0) / CELL) + 1);
    const rows = Math.max(1, Math.ceil((y1 - y0) / CELL) + 1);
    const cells = new Uint8Array(cols * rows);
    const mark = (r) => {
      const c0 = Math.max(0, Math.floor((r.x - x0) / CELL)), c1 = Math.min(cols - 1, Math.floor((r.x + r.w - x0) / CELL));
      const r0 = Math.max(0, Math.floor((r.y - y0) / CELL)), r1 = Math.min(rows - 1, Math.floor((r.y + r.h - y0) / CELL));
      for (let j = r0; j <= r1; j++) for (let i = c0; i <= c1; i++) cells[j * cols + i] = 1;
    };
    for (const im of this.images) mark(im);
    for (const it of this.tutorItems) mark(it);
    for (const n of this.notes) mark(R.noteBounds(this.ctx, n));
    for (const s of this.strokes) {
      const b = R.strokeBounds(s);
      if (b.y > y1 || b.y + b.h < y0 || b.x > x1 || b.x + b.w < x0) continue;
      if (s.tool === "select") { mark(b); continue; }
      const pts = s.points;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)], p = pts[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(p.x - a.x, p.y - a.y) / (CELL / 2)));
        for (let k = 1; k <= steps; k++) {
          mark({ x: a.x + ((p.x - a.x) * k) / steps - 1, y: a.y + ((p.y - a.y) * k) / steps - 1, w: 2, h: 2 });
        }
      }
    }
    const w = cols + 1;
    const sat = new Int32Array(w * (rows + 1));
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        sat[(j + 1) * w + i + 1] = cells[j * cols + i] + sat[j * w + i + 1] + sat[(j + 1) * w + i] - sat[j * w + i];
      }
    }
    const isFree = (r, gap) => {
      const c0 = Math.max(0, Math.floor((r.x - gap - x0) / CELL)), c1 = Math.min(cols - 1, Math.floor((r.x + r.w + gap - x0) / CELL));
      const r0 = Math.max(0, Math.floor((r.y - gap - y0) / CELL)), r1 = Math.min(rows - 1, Math.floor((r.y + r.h + gap - y0) / CELL));
      if (r0 > r1 || c0 > c1) return true;
      return sat[(r1 + 1) * w + c1 + 1] - sat[r0 * w + c1 + 1] - sat[(r1 + 1) * w + c0] + sat[r0 * w + c0] === 0;
    };
    return { isFree };
  }

  bestPlacement(layouts, anchor, { minX = null } = {}) {
    const viewW = (this.viewWidth || 960) / this.camera.zoom;
    const viewH = (this.viewHeight || 640) / this.camera.zoom;
    const scanLeft = minX != null ? minX : Math.min(this.camera.x + MARGIN, anchor.x);
    const scanRight = Math.max(this.camera.x + viewW - MARGIN, anchor.x + anchor.w + 420);
    const top = anchor.y - 60;
    const bottom = Math.max(this.contentBottom(), anchor.y + anchor.h) + 40;
    const maxH = Math.max(...layouts.map((l) => l.h));
    const occ = this.occupancy(scanLeft - CELL, scanRight + CELL, top - CELL, bottom + maxH + 2 * CELL);
    const pageBottom = this.contentBottom();
    const ax = anchor.x, ay = anchor.y, ar = anchor.x + anchor.w, ab = anchor.y + anchor.h;
    const viewTop = this.camera.y + VIEW_TOP / this.camera.zoom;
    const viewBottom = this.camera.y + viewH - VIEW_BOTTOM / this.camera.zoom;
    let best = null;
    for (const layout of layouts) {
      if (layout.w > scanRight - scanLeft) continue;
      const maxX = scanRight - layout.w;
      const aspect = layout.h / Math.max(1, layout.w);
      const shape = Math.max(0, aspect - 1.5) * 90 + Math.max(0, TEXT_WIDE - layout.w) * 0.08;
      for (let y = top; y <= bottom; y += CELL) {
        const grow = Math.max(0, y + layout.h - pageBottom) * 0.6;
        for (let x = scanLeft; x <= maxX; x += CELL) {
          const dx = Math.max(0, ax - (x + layout.w), x - ar);
          const dy = Math.max(0, ay - (y + layout.h), y - ab);
          const hidden = Math.max(0, y + layout.h - viewBottom) + Math.max(0, viewTop - y);
          let cost = Math.hypot(dx, dy) + grow + shape + hidden * OFFSCREEN_COST;
          if (y + layout.h < ab) cost += 150 + (ab - y - layout.h) * 2;
          else if (y < ay - 20) cost += (ay - 20 - y) * 1.5;
          if (best && cost >= best.cost) continue;
          if (occ.isFree({ x, y, w: layout.w, h: layout.h }, PLACE_GAP)) best = { cost, x, y, layout };
        }
      }
    }
    return best;
  }

  placeBlock(layouts, anchor, kind) {
    const best = this.bestPlacement(layouts, anchor);
    const block = best ? best.layout : layouts[0];
    const viewW = (this.viewWidth || 960) / this.camera.zoom;
    const maxX = this.camera.x + Math.max(MARGIN, viewW - block.w - MARGIN);
    const x = best ? best.x : Math.min(Math.max(this.camera.x + MARGIN, anchor.x), maxX);
    const y = best ? best.y : this.findFreeY(x, anchor.y + anchor.h + 18, block.w, block.h);
    const item = { id: this.nextId++, author: "tutor", kind, x, y, w: block.w, h: block.h, ops: block.ops };
    this.tutorItems.push(item);
    this.ensureHeight(y + block.h);
    this.scrollIntoView(item);
    this.requestRender();
    return item;
  }

  columnMetrics() {
    const viewW = (this.viewWidth || 960) / this.camera.zoom;
    const w = Math.max(280, Math.min(680, viewW - 2 * MARGIN));
    const x = Math.round(this.camera.x + Math.max(MARGIN, (viewW - w) / 2));
    return { x, w };
  }

  addTutorReply(reply, reading, anchor, { mode = "ask", card = false, instant = false, column = false, allowDiagram = false, meta = {} } = {}) {
    const sources = Array.isArray(reply.sources) ? reply.sources : [];
    const diagram = allowDiagram && reply.diagram && Array.isArray(reply.diagram.elements) && reply.diagram.elements.length ? reply.diagram : null;
    const ink = mode === "explain" ? R.COLORS.classmate : undefined;
    const content = {
      mode,
      reading,
      text: reply.text,
      diagram,
      sources,
      hintLevel: meta.hintLevel ?? null,
      maxHints: meta.maxHints ?? 3,
      turnStage: meta.turnStage ?? null,
      callId: meta.callId ?? null,
      turnId: meta.turnId ?? null,
      inputMode: meta.inputMode ?? this.inputMode,
      flagged: false,
      flagReason: null
    };
    const needsChipRow = mode === "ask" || sources.length > 0 || Boolean(content.turnStage) || (content.hintLevel > 0);
    content.hasChipRow = needsChipRow;
    const seed = this.nextId * 7919;
    let item;

    if (column) {
      const col = this.columnMetrics();
      const layout = R.layoutReply(this.ctx, content, col.w, seed, col.w, undefined, { ink, card });
      if (needsChipRow) layout.h += CHIP_ROW;
      const startY = anchor ? Math.max(this.camera.y + 84 / this.camera.zoom, anchor.y + anchor.h + 14) : Math.max(84, this.contentBottom() + 18);
      const y = this.findFreeY(col.x, startY, col.w, layout.h, 14);
      item = { id: this.nextId++, author: "tutor", kind: "reply", x: col.x, y, w: layout.w, h: layout.h, ops: layout.ops, content };
      this.tutorItems.push(item);
      this.ensureHeight(y + layout.h);
      this.scrollIntoView(item);
    } else {
      const viewW = (this.viewWidth || 960) / this.camera.zoom;
      const full = Math.max(240, viewW - 2 * MARGIN);
      const layouts = [];
      const diagramHeights = diagram ? [R.DIAGRAM.maxH, 320, 230] : [R.DIAGRAM.maxH];
      for (const wrap of [200, 260, 320, 380, 440, 520, 620]) {
        if (wrap > full) continue;
        for (const dh of diagramHeights) {
          layouts.push(R.layoutReply(this.ctx, content, Math.max(wrap, 420), seed, wrap, dh, { ink, card }));
          if (diagram && !card && wrap + 32 + R.DIAGRAM.minBeside <= full) {
            layouts.push(R.layoutReply(this.ctx, content, Math.min(full, wrap + 32 + R.DIAGRAM.maxW), seed, wrap, dh, { ink, card }));
          }
        }
      }
      if (!layouts.length) layouts.push(R.layoutReply(this.ctx, content, full, seed, full, undefined, { ink, card }));
      if (needsChipRow) for (const l of layouts) l.h += CHIP_ROW;
      item = this.placeBlock(layouts, anchor, "reply");
      item.content = content;
    }

    if (!instant) {
      const total = R.scheduleWriting(this.ctx, item.ops);
      if (total > 0) item.write = { start: performance.now(), total, speed: Math.max(1, total / R.WRITE.maxMs) };
    }
    this.requestRender();
    this.notifyChange();
    return item;
  }

  isWriting(item) {
    return Boolean(item) && this.tutorItems.includes(item) && R.isRevealing(item, performance.now());
  }

  writingLeft(item) {
    return item ? R.writingLeft(item, performance.now()) : 0;
  }

  stopWriting(item) {
    if (item && R.isRevealing(item, performance.now())) delete item.write;
    this.requestRender();
  }

  addUserNote(text, anchor, { column = false } = {}) {
    if (column) {
      const col = this.columnMetrics();
      const layout = R.layoutUserNote(this.ctx, text, col.w);
      const x = Math.max(col.x, col.x + col.w - layout.w);
      const startY = anchor
        ? Math.max(this.camera.y + 84 / this.camera.zoom, anchor.y + anchor.h + 14)
        : Math.max(84, this.contentBottom() ? this.contentBottom() + 18 : this.camera.y + 84 / this.camera.zoom);
      const y = this.findFreeY(col.x, startY, col.w, layout.h, 14);
      const item = { id: this.nextId++, author: "tutor", kind: "note", x, y, w: layout.w, h: layout.h, ops: layout.ops, content: { text } };
      this.tutorItems.push(item);
      this.ensureHeight(y + layout.h);
      this.scrollIntoView(item);
      this.requestRender();
      this.notifyChange();
      return item;
    }
    const viewW = (this.viewWidth || 960) / this.camera.zoom;
    const item = this.placeBlock([R.layoutUserNote(this.ctx, text, Math.max(240, viewW - 2 * MARGIN))], anchor, "note");
    item.content = { text };
    this.notifyChange();
    return item;
  }

  removeItem(item) {
    this.tutorItems = this.tutorItems.filter((it) => it !== item);
    this.requestRender();
    this.notifyChange();
  }

  defaultAnchor() {
    if (this.inputMode === "laptop") {
      const col = this.columnMetrics();
      return { x: col.x, y: this.camera.y + 84 / this.camera.zoom, w: 0, h: 0 };
    }
    return { x: this.camera.x + 3 * MARGIN, y: this.camera.y + 64 / this.camera.zoom, w: 0, h: 0 };
  }

  dropSelection(only = null) {
    const sel = this.selection;
    if (!sel || (only && sel !== only)) return;
    const index = this.strokes.indexOf(sel.stroke);
    this.strokes = this.strokes.filter((s) => s !== sel.stroke);
    this.pushUndo({ type: "erase", removed: [{ stroke: sel.stroke, index }], selectionWas: sel });
    this.selection = null;
    this.onSelectionChange(null);
    this.requestRender();
  }

  setWaiting(anchor) {
    if (anchor) {
      const x = this.inputMode === "laptop" ? this.columnMetrics().x : anchor.x;
      this.waitingAt = { x, y: this.findFreeY(x, anchor.y + anchor.h + 16, 60, 26, 8) };
    } else {
      this.waitingAt = null;
    }
    this.requestRender();
  }

  scrollIntoView(r) {
    const z = this.camera.zoom;
    const viewW = (this.viewWidth || 960) / z;
    const viewH = (this.viewHeight || 640) / z;
    const topSafe = VIEW_TOP / z;
    const botSafe = VIEW_BOTTOM / z;
    const padX = MARGIN / z;

    let targetX = this.camera.x;
    let targetY = this.camera.y;

    if (r.y + r.h > this.camera.y + viewH - botSafe) {
      targetY = Math.min(r.y - topSafe - 10, r.y + r.h - viewH + botSafe + 16);
    } else if (r.y < this.camera.y + topSafe) {
      targetY = r.y - topSafe - 10;
    }

    if (r.x + r.w > this.camera.x + viewW - padX) {
      targetX = Math.min(r.x - padX, r.x + r.w - viewW + padX);
    } else if (r.x < this.camera.x + padX) {
      targetX = r.x - padX;
    }

    if (Math.abs(targetX - this.camera.x) > 2 || Math.abs(targetY - this.camera.y) > 2) {
      this.panTo(targetX, targetY, { smooth: true });
    }
  }

  // ---------- data for the tutor & visual annotation grounding ----------

  pendingInk() {
    return this.strokes.filter((s) => s.author === "user" && s.tool === "pen" && !s.sent);
  }

  inkCrop(strokes) {
    const crop = R.renderInkCrop(strokes);
    return crop ? { ...crop, strokes } : null;
  }

  // Renders all visible pen strokes on the board (preferring strokes within a generous window around the viewport)
  // so multi-turn follow-up prompts still ground Prof Hoo's visual annotations to existing handwriting.
  boardInkCrop() {
    const allPen = this.strokes.filter((s) => s.tool !== "highlighter" && s.tool !== "select" && s.points?.length);
    if (!allPen.length) return null;
    const z = Math.max(0.1, this.camera.zoom || 1);
    const expandedView = {
      x: this.camera.x - 600,
      y: this.camera.y - 600,
      w: (this.viewWidth || 960) / z + 1200,
      h: (this.viewHeight || 640) / z + 1200
    };
    const inView = allPen.filter((s) => R.rectsOverlap(R.strokeBounds(s), expandedView));
    const targetStrokes = inView.length ? inView : allPen;
    const crop = R.renderInkCrop(targetStrokes);
    return crop ? { ...crop, strokes: targetStrokes } : null;
  }

  exportNotesForTutor() {
    return this.notes
      .map((n) => {
        const b = R.noteBounds(this.ctx, n);
        return {
          id: String(n.id),
          text: R.extractNotePlainText(n.html).slice(0, 800),
          x: Math.round(n.x),
          y: Math.round(n.y),
          w: Math.round(n.w || b.w),
          h: Math.round(n._h || this.noteEls.get(n.id)?.wrap?.offsetHeight || b.h || 64)
        };
      })
      .filter((n) => n.text)
      .slice(0, 20);
  }

  // Converts normalized [ymin, xmin, ymax, xmax] (0..1000) from an ink/band crop back into world coordinates,
  // gently snapping vertical bounds to hug actual pen strokes while keeping horizontal word bounds intact.
  resolveInkBox2d(box2d, inkMeta) {
    if (!Array.isArray(box2d) || box2d.length !== 4 || !inkMeta) return null;
    const nums = box2d.map(Number);
    if (nums.some((v) => !Number.isFinite(v))) return null;
    let [ymin, xmin, ymax, xmax] = nums.map((v) => clamp(v, 0, 1000));
    if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
    if (xmin > xmax) [xmin, xmax] = [xmax, xmin];

    const b = inkMeta.box || inkMeta.bounds || (Number.isFinite(inkMeta.x) ? inkMeta : null);
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return null;
    const pad = Number.isFinite(inkMeta.pad) ? inkMeta.pad : 16;
    const fullX = b.x - pad;
    const fullY = b.y - pad;
    const fullW = (Number(b.w) || 0) + 2 * pad;
    const fullH = (Number(b.h) || 0) + 2 * pad;
    if (fullW <= 0 || fullH <= 0) return null;

    const raw = {
      x: fullX + (xmin / 1000) * fullW,
      y: fullY + (ymin / 1000) * fullH,
      w: Math.max(18, ((xmax - xmin) / 1000) * fullW),
      h: Math.max(18, ((ymax - ymin) / 1000) * fullH)
    };

    const candidateStrokes = Array.isArray(inkMeta.strokes) && inkMeta.strokes.length
      ? inkMeta.strokes
      : this.strokes.filter((s) => s.tool === "pen" && s.points?.length);
    const expandedRaw = { x: raw.x - 8, y: raw.y - 8, w: raw.w + 16, h: raw.h + 16 };
    const overlapping = candidateStrokes.filter((s) => {
      const sb = R.strokeBounds(s);
      const cx = sb.x + sb.w / 2;
      const cy = sb.y + sb.h / 2;
      const touches = R.rectsOverlap(sb, raw) || inside({ x: cx, y: cy }, expandedRaw);
      if (!touches) return false;
      const ovY = Math.max(0, Math.min(sb.y + sb.h, raw.y + raw.h + 6) - Math.max(sb.y, raw.y - 6));
      return ovY / Math.max(1, sb.h) >= 0.4;
    });

    if (overlapping.length) {
      const ub = R.unionRects(overlapping.map((s) => R.strokeBounds(s)));
      if (ub && ub.h >= 10 && ub.h <= raw.h * 1.45) {
        return { x: raw.x, y: ub.y, w: raw.w, h: ub.h };
      }
    }
    return raw;
  }

  // Locates an exact phrase inside a rich-text canvas note via Range.getBoundingClientRect() and converts to world coords.
  resolveNotePhraseBox(noteId, phrase) {
    const cleanPhrase = String(phrase || "").trim();
    let note = noteId ? this.notes.find((n) => String(n.id) === String(noteId)) : null;
    if (!note && cleanPhrase) {
      const needle = cleanPhrase.toLowerCase();
      note = this.notes.find((n) => R.extractNotePlainText(n.html).toLowerCase().includes(needle)) || null;
      if (!note) {
        const tokens = needle.split(/[^a-z0-9\u00c0-\u024f]+/i).filter((t) => t.length >= 3).sort((a, b) => b.length - a.length);
        for (const tok of tokens) {
          note = this.notes.find((n) => R.extractNotePlainText(n.html).toLowerCase().includes(tok)) || null;
          if (note) break;
        }
      }
    }
    if (!note) return null;

    const entry = this.noteEls.get(note.id);
    const wrap = entry?.wrap || this.overlay?.querySelector(`.rt-note[data-note-id="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(note.id)) : String(note.id).replace(/"/g, '\\"')}"]`);
    const body = entry?.body || wrap?.querySelector(".rt-note-body");
    const canvasRect = this.canvas?.getBoundingClientRect?.();
    const zoom = Math.max(0.1, this.camera.zoom || 1);

    if (body && cleanPhrase && canvasRect && typeof document !== "undefined" && typeof document.createTreeWalker === "function") {
      const segments = [];
      let rawConcat = "";
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let tn;
      while ((tn = walker.nextNode())) {
        const val = tn.nodeValue || "";
        if (!val) continue;
        const start = rawConcat.length;
        rawConcat += val;
        segments.push({ node: tn, start, end: rawConcat.length });
      }

      if (rawConcat.length) {
        const lower = rawConcat.toLowerCase();
        const needle = cleanPhrase.toLowerCase();
        let matchStart = lower.indexOf(needle);
        let matchLen = needle.length;

        if (matchStart < 0) {
          // Whitespace-tolerant match across line breaks / inline tags
          const normMap = [];
          let normStr = "";
          let prevSpace = false;
          for (let i = 0; i < lower.length; i++) {
            const isWs = /\s/.test(lower[i]);
            if (isWs) {
              if (!prevSpace && normStr.length) {
                normStr += " ";
                normMap.push(i);
              }
              prevSpace = true;
            } else {
              normStr += lower[i];
              normMap.push(i);
              prevSpace = false;
            }
          }
          const normNeedle = needle.replace(/\s+/g, " ").trim();
          const ni = normStr.indexOf(normNeedle);
          if (ni >= 0 && ni + normNeedle.length - 1 < normMap.length) {
            matchStart = normMap[ni];
            matchLen = normMap[ni + normNeedle.length - 1] - matchStart + 1;
          }
        }

        if (matchStart < 0) {
          // Fallback to longest significant word token
          const tokens = needle.split(/[^a-z0-9\u00c0-\u024f]+/i).filter((t) => t.length >= 3).sort((a, b) => b.length - a.length);
          for (const tok of tokens) {
            const idx = lower.indexOf(tok);
            if (idx >= 0) {
              matchStart = idx;
              matchLen = tok.length;
              break;
            }
          }
        }

        if (matchStart >= 0 && matchLen > 0) {
          const matchEnd = matchStart + matchLen;
          const startSeg = segments.find((s) => matchStart >= s.start && matchStart < s.end);
          const endSeg = segments.find((s) => matchEnd > s.start && matchEnd <= s.end) || startSeg;
          if (startSeg && endSeg) {
            try {
              const range = document.createRange();
              range.setStart(startSeg.node, matchStart - startSeg.start);
              range.setEnd(endSeg.node, Math.min(endSeg.node.nodeValue.length, matchEnd - endSeg.start));
              const rect = range.getBoundingClientRect();
              if (rect && rect.width > 0 && rect.height > 0) {
                const tl = this.screenToWorld(rect.left - canvasRect.left, rect.top - canvasRect.top);
                return {
                  x: tl.x,
                  y: tl.y,
                  w: Math.max(16, rect.width / zoom),
                  h: Math.max(16, rect.height / zoom),
                  noteId: note.id
                };
              }
            } catch { /* fallback to full note rect */ }
          }
        }
      }
    }

    const domRect = wrap?.getBoundingClientRect?.();
    const noteH = domRect && domRect.height > 0 ? domRect.height / zoom : (note._h || R.noteBounds(this.ctx, note).h || 44);
    return {
      x: note.x + 8,
      y: note.y + 8,
      w: Math.max(60, (note.w || NOTE_DEFAULT_W) - 16),
      h: Math.max(28, noteH - 16),
      noteId: note.id
    };
  }

  // Applies validated Prof Hoo visual annotations (from Live Tutor or Mock Exam grading) onto the canvas.
  applyTutorAnnotations(annotations, { inkMeta = null, imageBoxes = null, zoneBox = null, tag = null, instant = false } = {}) {
    if (!Array.isArray(annotations) || !annotations.length) return [];
    const validKinds = new Set(["highlight", "circle", "underline", "tick", "callout", "margin_note"]);
    const created = [];
    let zoneStaggerY = zoneBox ? zoneBox.y + 12 : null;
    let delay = 0;
    const now = performance.now();

    for (let i = 0; i < annotations.length; i++) {
      const ann = annotations[i];
      if (!ann || typeof ann !== "object") continue;
      const rawKind = String(ann.kind || ann.type || "highlight").trim().toLowerCase();
      let kind = validKinds.has(rawKind) ? rawKind : "highlight";
      const color = ann.color || undefined;
      const label = String(ann.label ?? ann.text ?? "").trim();
      const rawTarget = String(ann.target || (ann.noteId ? "note" : (Array.isArray(ann.box_2d) ? "ink" : "zone"))).trim().toLowerCase();

      let box = null;
      let resolvedTarget = rawTarget;

      if (rawTarget === "ink") {
        const idx = Number.isInteger(ann.imageIndex) ? ann.imageIndex : 0;
        const meta = (Array.isArray(imageBoxes) && imageBoxes[idx]) || inkMeta || (Array.isArray(imageBoxes) ? imageBoxes[0] : null);
        box = this.resolveInkBox2d(ann.box_2d, meta);
        if (!box && zoneBox && zoneStaggerY != null) {
          box = { x: zoneBox.x + 12, y: zoneStaggerY, w: Math.min(260, Math.max(120, zoneBox.w - 360)), h: 28 };
          zoneStaggerY += 56;
          resolvedTarget = "zone";
        }
      } else if (rawTarget === "note") {
        box = this.resolveNotePhraseBox(ann.noteId, ann.phrase);
        if (!box && Array.isArray(ann.box_2d)) {
          const meta = inkMeta || (Array.isArray(imageBoxes) ? imageBoxes[0] : null);
          box = this.resolveInkBox2d(ann.box_2d, meta);
          if (box) resolvedTarget = "ink";
        }
      } else {
        // "typed" or "zone": check if phrase lives in a canvas rich-text note first
        if (ann.phrase) {
          const noteBox = this.resolveNotePhraseBox(ann.noteId, ann.phrase);
          if (noteBox) {
            box = noteBox;
            resolvedTarget = "note";
          }
        }
        if (!box && zoneBox && zoneStaggerY != null) {
          box = { x: zoneBox.x + 12, y: zoneStaggerY, w: Math.min(240, Math.max(110, zoneBox.w - 360)), h: 26 };
          zoneStaggerY += 56;
          if (kind !== "tick" && kind !== "callout" && label) kind = "callout";
        }
      }

      if (!box) continue;

      const seed = (this.nextId * 37 + i * 19 + 7) >>> 0;
      const built = R.buildAnnotation(this.ctx, { type: kind, box, text: label, color, seed });
      const content = {
        ...(tag || {}),
        target: resolvedTarget,
        annotationKind: kind,
        color: color || null,
        label,
        ...(box.noteId ? { noteId: box.noteId } : {})
      };
      const item = this.addAnnotation(built, { content, instant: true, recordUndo: false, silent: true });
      if (!item) continue;

      if (!instant && resolvedTarget !== "note") {
        const total = R.scheduleWriting(this.ctx, item.ops);
        if (total > 0) {
          const speed = Math.max(1, total / Math.min(2400, R.WRITE.maxMs));
          item.write = { start: now + delay, total, speed };
          delay += Math.min(420, total / speed) + 90;
        }
      }
      created.push(item);
    }

    if (created.length) {
      this.pushUndo({ type: "annotations", items: created });
      this.requestRender();
      this.notifyChange();
    }
    return created;
  }

  regionCrop(selection) {
    const drawStrokes = this.strokes.filter((s) => s.tool === "pen" || s.tool === "highlighter");
    return R.renderRegionCrop(selection.polygon, this.images, drawStrokes, 1024, this.tutorItems, this.notes);
  }

  renderRegionCrop(selection) {
    return this.regionCrop(selection);
  }
}

function inside(p, r) {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

function pointInPolygon(p, poly) {
  let isIn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) isIn = !isIn;
  }
  return isIn;
}

function shiftSelection(sel, dx, dy) {
  for (const p of sel.stroke.points) {
    p.x += dx;
    p.y += dy;
  }
  for (const p of sel.polygon) {
    p.x += dx;
    p.y += dy;
  }
  sel.bounds = { ...sel.bounds, x: sel.bounds.x + dx, y: sel.bounds.y + dy };
  delete sel.stroke._bounds;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(k, String(v));
  }
  return el;
}

function svgSmoothPathD(pts, closed = false) {
  if (!Array.isArray(pts) || pts.length < 2) return "";
  const f = (n) => Number(n).toFixed(1);
  let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  if (pts.length < 3) {
    for (let i = 1; i < pts.length; i++) d += ` L ${f(pts[i][0])} ${f(pts[i][1])}`;
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ` Q ${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${f(last[0])} ${f(last[1])}`;
  }
  if (closed) d += " Z";
  return d;
}

function buildAnnotationSvgLayers(item) {
  const underOps = [];
  const overOps = [];
  for (const op of item.ops || []) {
    if (op.t === "highlight" || op.layer === "under") underOps.push(op);
    else overOps.push(op);
  }

  const makeWrap = (cls) => {
    const wrap = document.createElement("div");
    wrap.className = cls;
    wrap.style.left = `${item.x}px`;
    wrap.style.top = `${item.y}px`;
    wrap.style.width = `${Math.max(1, item.w)}px`;
    wrap.style.height = `${Math.max(1, item.h)}px`;
    const svg = svgEl("svg", {
      width: Math.max(1, item.w),
      height: Math.max(1, item.h),
      viewBox: `0 0 ${Math.max(1, item.w)} ${Math.max(1, item.h)}`
    });
    wrap.append(svg);
    return { wrap, svg };
  };

  let hlWrap = null;
  if (underOps.length) {
    const { wrap, svg } = makeWrap("tutor-mark-overlay-hl");
    for (const op of underOps) {
      if (op.t === "highlight") {
        svg.append(svgEl("rect", {
          x: op.x, y: op.y, width: op.w, height: op.h, rx: op.r ?? 6,
          fill: op.color,
          stroke: op.border || "none",
          "stroke-width": op.border ? 1.25 : 0
        }));
        if (op.barColor) {
          svg.append(svgEl("rect", {
            x: op.x, y: op.y + 2, width: 3.5, height: Math.max(4, op.h - 4), rx: 2,
            fill: op.barColor
          }));
        }
      } else if (op.t === "fill" && op.pts?.length >= 3) {
        svg.append(svgEl("path", { d: svgSmoothPathD(op.pts, true), fill: op.color }));
      }
    }
    hlWrap = wrap;
  }

  let inkWrap = null;
  if (overOps.length) {
    const { wrap, svg } = makeWrap("tutor-mark-overlay-ink");
    for (const op of overOps) {
      if (op.t === "path" && op.pts?.length >= 2) {
        svg.append(svgEl("path", {
          d: svgSmoothPathD(op.pts, false),
          fill: "none",
          stroke: op.color || R.COLORS.tutor,
          "stroke-width": op.width || 2.4,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "stroke-dasharray": op.dashed ? "9 7" : null
        }));
      } else if (op.t === "card") {
        const rect = svgEl("rect", {
          x: op.x, y: op.y, width: op.w, height: op.h, rx: op.r ?? 9,
          fill: op.color,
          stroke: op.stroke || "none",
          "stroke-width": op.stroke ? 1 : 0
        });
        if (op.shadow) rect.style.filter = "drop-shadow(0 3px 8px rgba(15, 15, 30, 0.10))";
        svg.append(rect);
      } else if (op.t === "dot") {
        svg.append(svgEl("circle", { cx: op.x, cy: op.y, r: op.r, fill: op.color || R.COLORS.tutor }));
      } else if (op.t === "text" && op.text) {
        const tEl = svgEl("text", {
          x: op.x,
          y: op.middle ? op.y : op.y + (op.size || 13) * 0.85,
          fill: op.color || R.COLORS.tutor,
          stroke: "none",
          "stroke-width": 0,
          "font-size": op.size || 13,
          "font-weight": op.weight || 600,
          "font-family": op.font === "ui" ? R.FONTS.ui : R.FONTS.hand,
          "dominant-baseline": op.middle ? "central" : "auto"
        });
        tEl.textContent = op.text;
        svg.append(tEl);
      }
    }
    inkWrap = wrap;
  }

  return { hlWrap, inkWrap };
}
