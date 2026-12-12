// Board: document model (images, strokes, tutor output), pointer input, tools, undo,
// vertical scrolling and growth. Everything is in document coordinates (CSS pixels);
// the visible canvas is viewport-sized and redrawn at the current scroll offset.
import * as R from "./render.js";
import { S } from "./strings.js";
import { blobUrl } from "./api.js";

const PEN_WIDTH = 2.6;
const LOOP_WIDTH = 2.2;
const ERASER_RADIUS = 10;
const MARGIN = 24;
const GROW_MARGIN = 500;
const MIN_IMAGE_SIDE = 40;
const CELL = 8;           // occupancy grid cell size used to place tutor output
const TEXT_WIDE = 380;    // blocks narrower than this are mildly penalised when placing
const PLACE_GAP = 14;     // free space kept between a placed block and anything else
const VIEW_TOP = 76;      // floating toolbar height: page above this is hidden behind it
const VIEW_BOTTOM = 120;  // message box height at the bottom of the screen
const OFFSCREEN_COST = 6; // placement cost per pixel of a reply that would need scrolling to see
const CHIP_ROW = 38;      // height reserved under a reply for stage badge, source chips, and flag button
const PALM_MS = 700;     // touches this soon after pen activity are treated as a resting palm
const TOUCH_SLOP = 12;    // finger travel (px) before a touch starts scrolling the page

export class Board {
  constructor({ scroller, sizer, canvas, onSelectionChange = () => {}, onMessage = () => {}, onChange = () => {}, onRender = () => {}, uploadImage = null }) {
    this.scroller = scroller;
    this.sizer = sizer;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSelectionChange = onSelectionChange;
    this.onMessage = onMessage;
    this.onChange = onChange;   // called when the drawing changes (strokes added, erased, undone)
    this.onRender = onRender;   // called after every render (the source chips follow the items)
    this.uploadImage = uploadImage; // async (blob) -> { sha, url }; stores pasted images on the server

    this.images = [];
    this.strokes = [];      // user strokes: tool "pen" or "select"
    this.tutorItems = [];   // tutor output blocks: { id, author: "tutor", kind, x, y, w, h, ops }
    this.undoStack = [];
    this.selection = null;  // { stroke, polygon, bounds }
    this.tool = "pen";
    this.inputMode = "laptop"; // "laptop" (Mode A) or "stylus" (Mode B)
    this.gesture = null;
    this.hoverImage = null;
    this.eraserPos = null;
    this.waitingAt = null;
    this.zones = [];        // exam answer zones { y0, y1 }, drawn as faint dashed rectangles
    this.nextId = 1;
    this.docHeight = 0;
    this.frame = 0;
    this.touch = null;          // a finger scrolling the page: { id, y, top, moved }
    this.lastPenTime = -Infinity;

    this.resize();
    this.docHeight = this.viewHeight + GROW_MARGIN;
    this.sizer.style.height = `${this.docHeight}px`;

    canvas.addEventListener("pointerdown", (e) => this.pointerDown(e));
    canvas.addEventListener("pointermove", (e) => this.pointerMove(e));
    canvas.addEventListener("pointerup", (e) => this.pointerUp(e));
    canvas.addEventListener("pointercancel", (e) => this.pointerUp(e));
    canvas.addEventListener("lostpointercapture", (e) => this.pointerUp(e));
    canvas.addEventListener("pointerleave", () => {
      if (!this.gesture) {
        this.eraserPos = null;
        this.hoverImage = null;
        this.requestRender();
      }
    });
    // iPadOS Scribble (Pencil handwriting-to-text) claims quick Pencil strokes that follow a short
    // lift, before any pointer or touch event reaches the page, so a letter mid-word just vanishes.
    // WebKit leaves the Pencil to the page when its touch events are cancelled. Pointer events still
    // fire; only the touch events' default actions (Scribble, compatibility mouse events) are dropped.
    for (const type of ["touchstart", "touchmove"]) {
      canvas.addEventListener(type, (e) => e.preventDefault(), { passive: false });
    }
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("selectstart", (e) => e.preventDefault());
    scroller.addEventListener("scroll", () => this.requestRender());
    window.addEventListener("resize", () => this.resize());
    if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(scroller);
  }

  // ---------- sizing and rendering ----------

  get docWidth() {
    return this.viewWidth;
  }

  resize() {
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
    this.ensureHeight(0);
    this.render();
  }

  ensureHeight(y) {
    const needed = Math.max(y + GROW_MARGIN, this.contentBottom() + GROW_MARGIN, (this.viewHeight || 0) + GROW_MARGIN);
    if (needed > this.docHeight) {
      this.docHeight = Math.ceil(needed / 200) * 200;
      this.sizer.style.height = `${this.docHeight}px`;
    }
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

  render() {
    const ctx = this.ctx;
    const top = this.scroller.scrollTop;
    const view = { x: 0, y: top, w: this.viewWidth, h: this.viewHeight };
    const now = performance.now();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    R.drawPaper(ctx, top, this.viewWidth, this.viewHeight);
    if (this.isEmpty() && !this.waitingAt) R.drawEmptyHint(ctx, this.viewWidth, this.viewHeight, this.inputMode);
    ctx.translate(0, -top);

    for (const z of this.zones) {
      if (z.y1 < top || z.y0 > top + this.viewHeight) continue;
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = "rgba(60, 70, 120, 0.35)";
      ctx.lineWidth = 1.2;
      ctx.strokeRect(48, z.y0, this.docWidth - 96, z.y1 - z.y0);
      ctx.restore();
    }

    for (const im of this.images) {
      if (!im.img.complete) continue;   // still loading from the server
      const lifted = this.gesture?.type === "move" && this.gesture.image === im;
      if (R.rectsOverlap(im, view, 40)) R.drawImageItem(ctx, im, lifted);
    }
    let animating = Boolean(this.waitingAt);
    for (const it of this.tutorItems) {
      if (R.isRevealing(it, now)) animating = true;
      if (R.rectsOverlap(it, view)) R.drawTutorItem(ctx, it, now);
    }
    for (const s of this.strokes) {
      if (!R.rectsOverlap(R.strokeBounds(s), view)) continue;
      if (s.tool === "select") {
        ctx.save();
        ctx.setLineDash([7, 6]);
        R.drawStroke(ctx, s, R.COLORS.lasso);
        ctx.restore();
      } else {
        R.drawStroke(ctx, s, R.COLORS.ink);
      }
    }
    for (const im of this.images) {
      if (im === this.hoverImage || this.gesture?.image === im) R.drawResizeHandle(ctx, im);
    }
    if (this.waitingAt) R.drawWaiting(ctx, this.waitingAt, now);
    if (this.eraserPos && (this.tool === "eraser" || this.gesture?.type === "erase")) {
      R.drawEraserCursor(ctx, this.eraserPos, ERASER_RADIUS);
    }
    this.onRender();
    if (animating) this.requestRender();
  }

  isEmpty() {
    return !this.images.length && !this.strokes.length && !this.tutorItems.length;
  }

  // ---------- tools ----------

  setTool(tool) {
    this.tool = tool;
    this.updateCursor();
    this.requestRender();
  }

  setInputMode(mode) {
    this.inputMode = mode === "stylus" ? "stylus" : "laptop";
    this.updateCursor();
    this.requestRender();
  }

  updateCursor(handle = null) {
    let c = this.inputMode === "laptop" || this.tool === "move" ? "default" : "crosshair";
    if (handle === "move") c = "grabbing";
    else if (handle === "resize") c = "nwse-resize";
    else if (handle === "grab") c = "grab";
    else if (this.inputMode === "stylus" && this.tool === "eraser") c = "none";
    this.canvas.style.cursor = c;
  }

  toDoc(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top + this.scroller.scrollTop };
  }

  pointFromEvent(e, isPen) {
    const p = this.toDoc(e);
    const pressure = isPen && e.pressure > 0 ? e.pressure : 0.5;
    return { x: p.x, y: p.y, p: pressure, t: Math.round(performance.timeOrigin + e.timeStamp) };
  }

  hitHandle(pt) {
    for (let i = this.images.length - 1; i >= 0; i--) {
      const im = this.images[i];
      if (inside(pt, R.resizeHandle(im))) return { type: "resize", image: im };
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
    // Bring the image to the top.
    this.images = [...this.images.filter((x) => x !== im), im];
    this.updateCursor(type);
  }

  // Palm rejection: only the pen (or a mouse) writes. A finger scrolls the page, and any touch
  // that arrives while the pen is active is ignored.
  touchDown(e) {
    e.preventDefault();
    if (this.gesture || this.touch || performance.now() - this.lastPenTime < PALM_MS) return;
    this.touch = { id: e.pointerId, y: e.clientY, top: this.scroller.scrollTop, moved: false };
  }

  touchMove(e) {
    const t = this.touch;
    if (!t || e.pointerId !== t.id) return;
    if (this.gesture || performance.now() - this.lastPenTime < PALM_MS) {
      this.touch = null;
      return;
    }
    const dy = e.clientY - t.y;
    if (!t.moved && Math.abs(dy) < TOUCH_SLOP) return;
    t.moved = true;
    this.scroller.scrollTop = t.top - dy;
  }

  touchEnd(e) {
    if (this.touch && this.touch.id === e.pointerId) this.touch = null;
  }

  pointerDown(e) {
    if (e.pointerType === "pen") {
      this.lastPenTime = performance.now();
      this.touch = null;
    }
    if (e.pointerType === "touch") {
      this.touchDown(e);
      return;
    }
    if (this.gesture) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Capture is optional; it fails for pointers the browser no longer tracks.
    }
    const pt = this.toDoc(e);
    const handle = this.hitHandle(pt);
    const lassoTool = e.button !== 5 && !(e.buttons & 32) && (this.tool === "select" || this.tool === "move");

    if (handle) {
      this.startImageGesture(handle.type, handle.image, e.pointerId, pt);
    } else if (this.inputMode === "laptop" && e.pointerType !== "pen") {
      // In Mode A (Laptop + Photo), prevent stray mouse ink dots on empty paper; still allow moving placed images.
      const im = this.imageAt(pt);
      if (im) this.startImageGesture("move", im, e.pointerId, pt);
    } else if (lassoTool && this.onLasso(pt)) {
      // Pressing on the lasso or inside it drags the loop to circle another spot.
      this.gesture = { type: "lasso", selection: this.selection, pointerId: e.pointerId, last: pt, start: pt };
      this.updateCursor("move");
    } else {
      // Pen eraser button (button 5) erases regardless of the selected tool.
      const tool = e.button === 5 || (e.buttons & 32) ? "eraser" : this.tool;
      if (tool === "eraser") {
        this.gesture = { type: "erase", pointerId: e.pointerId, last: pt, removed: [], selectionWas: this.selection };
        this.eraserPos = pt;
        this.eraseSegment(pt, pt);
      } else if (tool === "move") {
        const im = this.imageAt(pt);
        if (im) this.startImageGesture("move", im, e.pointerId, pt);
      } else {
        const isPen = e.pointerType === "pen";
        const stroke = {
          id: this.nextId++,
          author: "user",
          tool: tool === "select" ? "select" : "pen",
          points: [this.pointFromEvent(e, isPen)],
          width: tool === "select" ? LOOP_WIDTH : PEN_WIDTH,
          hasPressure: isPen && tool !== "select",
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
      const pt = this.toDoc(e);
      const handle = this.hitHandle(pt);
      const near = handle ? handle.image : this.imageAt(pt, 12);
      const overLasso = (this.tool === "select" || this.tool === "move") && this.onLasso(pt);
      this.updateCursor(handle?.type ?? (overLasso || (this.tool === "move" && this.imageAt(pt)) ? "grab" : null));
      if (near !== this.hoverImage || this.tool === "eraser") {
        this.hoverImage = near;
        this.eraserPos = pt;
        this.requestRender();
      }
      return;
    }
    if (e.pointerId !== g.pointerId) return;
    // A mouse move with no button held means the pointerup was missed: end the gesture.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      this.pointerUp(e);
      return;
    }
    const events = e.getCoalescedEvents?.() || [];
    const list = events.length ? events : [e];

    if (g.type === "draw") {
      const pts = g.stroke.points;
      for (const ev of list) {
        const p = this.pointFromEvent(ev, g.isPen);
        const last = pts[pts.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) >= 0.8) pts.push(p);
      }
      this.ensureHeight(pts[pts.length - 1].y);
    } else if (g.type === "erase") {
      for (const ev of list) {
        const p = this.toDoc(ev);
        this.eraseSegment(g.last, p);
        g.last = p;
      }
      this.eraserPos = g.last;
    } else if (g.type === "lasso") {
      const p = this.toDoc(e);
      // Keep the loop on the page (top and left edges).
      const b = g.selection.bounds;
      const dx = Math.max(-b.x, p.x - g.last.x);
      const dy = Math.max(-b.y, p.y - g.last.y);
      shiftSelection(g.selection, dx, dy);
      g.last = { x: g.last.x + dx, y: g.last.y + dy };
      this.ensureHeight(b.y + b.h);
    } else if (g.type === "move") {
      const p = this.toDoc(e);
      g.image.x = Math.max(0, g.from.x + p.x - g.start.x);
      g.image.y = Math.max(0, g.from.y + p.y - g.start.y);
      this.ensureHeight(g.image.y + g.image.h);
    } else if (g.type === "resize") {
      const p = this.toDoc(e);
      const ratio = g.from.h / g.from.w;
      const w = Math.max(MIN_IMAGE_SIDE, g.from.w + p.x - g.start.x);
      g.image.w = w;
      g.image.h = w * ratio;
      this.ensureHeight(g.image.y + g.image.h);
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
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Already released.
    }

    if (g.type === "draw") {
      const s = g.stroke;
      if (s.tool === "select") this.finishLoop(s);
      else this.undoStack.push({ type: "stroke", stroke: s });
    } else if (g.type === "erase") {
      if (g.removed.length) {
        this.undoStack.push({ type: "erase", removed: g.removed, selectionWas: g.selectionWas });
      }
      if (e.pointerType !== "mouse" || this.tool !== "eraser") this.eraserPos = null;
    } else if (g.type === "lasso") {
      const dx = g.last.x - g.start.x, dy = g.last.y - g.start.y;
      if (dx || dy) this.undoStack.push({ type: "moveLasso", selection: g.selection, dx, dy });
    } else if (g.type === "move" || g.type === "resize") {
      const im = g.image;
      if (im.x !== g.from.x || im.y !== g.from.y || im.w !== g.from.w) {
        this.undoStack.push({ type: "transform", image: im, from: g.from });
      }
    }
    this.requestRender();
    this.onChange();
  }

  finishLoop(stroke) {
    const b = R.strokeBounds(stroke);
    if (stroke.points.length < 6 || b.w < 20 || b.h < 14) {
      this.strokes = this.strokes.filter((s) => s !== stroke);
      this.onMessage(S.drawClosedLoop);
      return;
    }
    // Only one lasso at a time: the new loop replaces the previous one (undo brings it back).
    const previous = this.selection;
    const previousIndex = previous ? this.strokes.indexOf(previous.stroke) : -1;
    if (previous) this.strokes = this.strokes.filter((s) => s !== previous.stroke);
    this.selection = { stroke, polygon: stroke.points.map((p) => ({ x: p.x, y: p.y })), bounds: b };
    this.undoStack.push({ type: "stroke", stroke, selectionWas: previous, previousIndex });
    this.onSelectionChange(this.selection);
  }

  // True when the point is inside the current lasso loop or on (near) its line.
  onLasso(pt) {
    const sel = this.selection;
    if (!sel) return false;
    const b = sel.bounds;
    const near = 14;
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
    const hit = [];
    for (const s of this.strokes) {
      const bounds = R.strokeBounds(s);
      const box = { x: Math.min(a.x, b.x) - ERASER_RADIUS, y: Math.min(a.y, b.y) - ERASER_RADIUS, w: Math.abs(a.x - b.x) + 2 * ERASER_RADIUS, h: Math.abs(a.y - b.y) + 2 * ERASER_RADIUS };
      if (!R.rectsOverlap(bounds, box)) continue;
      const reach = ERASER_RADIUS + s.width / 2;
      const pts = s.points;
      let touched = false;
      for (let i = 0; i < pts.length && !touched; i++) {
        // Check each stroke point against the eraser path segment.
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

  // ---------- undo, clear, paste ----------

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
        // Restore the lasso this one replaced.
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
    } else if (a.type === "clear") {
      this.images = a.snapshot.images;
      this.strokes = a.snapshot.strokes;
      this.tutorItems = a.snapshot.tutorItems;
      this.ensureHeight(0);
      if (a.snapshot.selection) {
        this.selection = a.snapshot.selection;
        this.onSelectionChange(this.selection);
      }
    }
    this.requestRender();
    this.onChange();
  }

  clear() {
    if (this.isEmpty() || this.locked) return;
    this.undoStack.push({
      type: "clear",
      snapshot: { images: this.images, strokes: this.strokes, tutorItems: this.tutorItems, selection: this.selection }
    });
    this.images = [];
    this.strokes = [];
    this.tutorItems = [];
    this.selection = null;
    this.waitingAt = null;
    this.docHeight = this.viewHeight + GROW_MARGIN;
    this.sizer.style.height = `${this.docHeight}px`;
    this.scroller.scrollTop = 0;
    this.requestRender();
    this.onChange();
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
    const maxW = customMaxW ?? (column ? Math.min(360, col.w) : Math.min(640, this.docWidth - 4 * MARGIN));
    if (w > maxW) {
      h = (h * maxW) / w;
      w = maxW;
    }
    let x = 2 * MARGIN;
    let y;
    if (column) {
      x = Math.max(MARGIN, col.x + col.w - w);
      const startY = anchor ? Math.max(84, anchor.y + anchor.h + 14) : Math.max(84, this.contentBottom() ? this.contentBottom() + 18 : this.scroller.scrollTop + 84);
      y = this.findFreeY(col.x, startY, col.w, h, 14);
    } else if (dropPoint) {
      x = Math.max(MARGIN, Math.min(this.docWidth - w - MARGIN, Math.round(dropPoint.x - w / 2)));
      y = Math.max(80, Math.round(dropPoint.y - h / 2));
    } else {
      y = this.findFreeY(x, this.scroller.scrollTop + 80, w, h);
    }
    const item = { id: this.nextId++, kind: "image", img, x, y, w, h };
    this.images.push(item);
    this.undoStack.push({ type: "paste", image: item });
    this.ensureHeight(y + h);
    this.scrollIntoView({ x, y: y - 30, w, h: h + 30 });
    this.requestRender();
    this.onChange();
    if (this.uploadImage) this.storeImage(item, blob);
    return item;
  }

  // Inserts a deterministic math/physics verified diagram card cleanly onto the canvas (undoable & persisted).
  addVerifiedDiagram(diagram, { title = "Verified Diagram", assertionsPassed = true, meta = {}, template = "", anchor = null } = {}) {
    const seed = this.nextId * 7919;
    const isLaptop = this.inputMode === "laptop";
    const col = this.columnMetrics();
    const maxWidth = isLaptop ? Math.min(620, col.w) : Math.min(580, this.docWidth - 2 * MARGIN);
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
      const startY = anchor ? Math.max(84, anchor.y + anchor.h + 16) : Math.max(84, this.contentBottom() ? this.contentBottom() + 18 : this.scroller.scrollTop + 84);
      const y = this.findFreeY(col.x, startY, col.w, layout.h, 16);
      item = { id: this.nextId++, author: "tutor", kind: "diagram", x: col.x, y, w: layout.w, h: layout.h, ops: layout.ops, content };
      this.tutorItems.push(item);
      this.ensureHeight(y + layout.h);
      this.scrollIntoView(item);
    } else {
      item = this.placeBlock([layout], anchor || this.defaultAnchor(), "diagram");
      item.content = content;
    }
    this.undoStack.push({ type: "tutorItem", item });
    this.requestRender();
    this.onChange();
    return item;
  }

  // ---------- exam pages ----------

  // Adds a block that was laid out beforehand (a printed exam question): no placement, no animation.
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
    this.ensureHeight(this.contentBottom());
  }

  // Moves everything whose top is at or below y down by dy (one undo step). Used by "More space".
  shiftBelow(y, dy) {
    this.applyShift(y, dy);
    this.undoStack.push({ type: "shift", y, dy });
    this.requestRender();
    this.onChange();
  }

  // Pen strokes whose vertical center lies in the band.
  strokesInBand(y0, y1) {
    return this.strokes.filter((s) => {
      if (s.tool !== "pen") return false;
      const b = R.strokeBounds(s);
      const c = b.y + b.h / 2;
      return c >= y0 && c < y1;
    });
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

  // Adds the marks of "Check my work" one after another (write-on animation), as one undo step.
  // list: [{ annotation: { x, y, w, h, ops }, content, margin?: { minX, anchor, solution } }]. A margin note goes to the
  // right of the solution (x >= margin.minX) near its step, or below the solution when there is no room.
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
          x = Math.max(MARGIN, margin.solution.x);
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
    if (items.length) this.undoStack.push({ type: "annotations", items });
    this.requestRender();
    this.onChange();
    return { items, durationMs: delay };
  }

  // Adds an image that is already stored on the server (a course slide). Same placement and undo as a paste.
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
    const maxW = Math.min(640, this.docWidth - 4 * MARGIN);
    if (w > maxW) {
      h = (h * maxW) / w;
      w = maxW;
    }
    const x = 2 * MARGIN;
    const y = this.findFreeY(x, this.scroller.scrollTop + 80, w, h);
    const item = { id: this.nextId++, kind: "image", img, blob: sha, x, y, w, h, source };
    this.images.push(item);
    this.undoStack.push({ type: "paste", image: item });
    this.ensureHeight(y + h);
    this.scrollIntoView({ x, y: y - 30, w, h: h + 30 });
    this.requestRender();
    this.onChange();
    return item;
  }

  // Course slides under the lasso: unique { documentId, page } of inserted slides that the loop
  // overlaps and whose center or at least one polygon vertex lies inside the loop.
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

  // Uploads a pasted image. It is saved with the page only once it has a blob sha.
  async storeImage(item, blob) {
    item.uploading = true;
    try {
      const { sha } = await this.uploadImage(blob);
      item.blob = sha;
      delete item.uploading;
      this.onChange();
    } catch {
      this.images = this.images.filter((im) => im !== item);
      this.undoStack = this.undoStack.filter((a) => a.image !== item);
      this.requestRender();
      this.onMessage(S.imageUploadFailed);
    }
  }

  // ---------- saving and loading ----------

  // The page document (see plan/architecture.md section 4). `extra` adds top-level keys such as history.
  // The lasso, the selection, the write-on playback state and the undo stack are not saved.
  serialize(extra = {}) {
    const r1 = (n) => Math.round(n * 10) / 10;
    const r2 = (n) => Math.round(n * 100) / 100;
    return {
      v: 1,
      strokes: this.strokes
        .filter((s) => s.tool === "pen")
        .map((s) => ({
          id: s.id,
          tool: "pen",
          width: s.width,
          sent: Boolean(s.sent),
          points: s.points.map((p) => ({ x: r1(p.x), y: r1(p.y), p: r2(p.p), t: p.t }))
        })),
      images: this.images
        .filter((im) => im.blob)
        .map((im) => ({ id: im.id, blob: im.blob, x: im.x, y: im.y, w: im.w, h: im.h, source: im.source })),
      items: this.tutorItems.map((it) => ({ id: it.id, kind: it.kind, x: it.x, y: it.y, w: it.w, h: it.h, ops: it.ops, content: it.content })),
      ...extra
    };
  }

  // Replaces the whole page with a saved document. Does not call onChange (loading is not an edit).
  load(doc) {
    this.images = [];
    this.strokes = [];
    this.tutorItems = [];
    this.undoStack = [];
    this.selection = null;
    this.waitingAt = null;
    this.gesture = null;
    this.hoverImage = null;
    this.onSelectionChange(null);
    let maxId = 0;
    for (const s of doc.strokes || []) {
      maxId = Math.max(maxId, s.id || 0);
      this.strokes.push({ ...s, author: "user", tool: "pen", hasPressure: s.points.some((p) => p.p !== 0.5), sent: Boolean(s.sent) });
    }
    for (const im of doc.images || []) {
      maxId = Math.max(maxId, im.id || 0);
      const img = new Image();
      img.src = blobUrl(im.blob);
      img.decode().then(() => this.requestRender()).catch(() => {});
      this.images.push({ id: im.id, kind: "image", img, blob: im.blob, x: im.x, y: im.y, w: im.w, h: im.h, source: im.source });
    }
    for (const it of doc.items || []) {
      maxId = Math.max(maxId, it.id || 0);
      this.tutorItems.push({ ...it, author: "tutor" }); // no `write`: drawn fully, without animation
    }
    this.nextId = maxId + 1;
    this.docHeight = this.viewHeight + GROW_MARGIN;
    this.sizer.style.height = `${this.docHeight}px`;
    this.ensureHeight(this.contentBottom());
    this.scroller.scrollTop = 0;
    this.requestRender();
  }

  // ---------- layout of tutor output ----------

  occupiedRects() {
    return [
      ...this.images.map((im) => ({ x: im.x, y: im.y, w: im.w, h: im.h })),
      ...this.strokes.map((s) => R.strokeBounds(s)),
      ...this.tutorItems
    ];
  }

  // First y at or below `y` where a w x h block at x does not overlap existing content.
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

  // Rasterizes everything on the page into a coarse grid (CELL px) covering document rows
  // y0..y1, with a summed-area table so "is this rectangle empty?" is O(1).
  occupancy(y0, y1) {
    const cols = Math.ceil(this.docWidth / CELL) + 1;
    const rows = Math.ceil((y1 - y0) / CELL) + 1;
    const cells = new Uint8Array(cols * rows);
    const mark = (r) => {
      const c0 = Math.max(0, Math.floor(r.x / CELL)), c1 = Math.min(cols - 1, Math.floor((r.x + r.w) / CELL));
      const r0 = Math.max(0, Math.floor((r.y - y0) / CELL)), r1 = Math.min(rows - 1, Math.floor((r.y + r.h - y0) / CELL));
      for (let j = r0; j <= r1; j++) for (let i = c0; i <= c1; i++) cells[j * cols + i] = 1;
    };
    for (const im of this.images) mark(im);
    for (const it of this.tutorItems) mark(it);
    for (const s of this.strokes) {
      const b = R.strokeBounds(s);
      if (b.y > y1 || b.y + b.h < y0) continue;
      if (s.tool === "select") { mark(b); continue; }
      // Mark along the path so a long diagonal stroke does not claim its whole bounding box.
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
    // True when no cell within `gap` of the rectangle is occupied.
    const isFree = (r, gap) => {
      const c0 = Math.max(0, Math.floor((r.x - gap) / CELL)), c1 = Math.min(cols - 1, Math.floor((r.x + r.w + gap) / CELL));
      const r0 = Math.max(0, Math.floor((r.y - gap - y0) / CELL)), r1 = Math.min(rows - 1, Math.floor((r.y + r.h + gap - y0) / CELL));
      if (r0 > r1 || c0 > c1) return true;
      return sat[(r1 + 1) * w + c1 + 1] - sat[r0 * w + c1 + 1] - sat[(r1 + 1) * w + c0] + sat[r0 * w + c0] === 0;
    };
    return { isFree };
  }

  // Picks the best spot for one of several candidate layouts (same content, different shapes).
  // Scans every free position near the anchor and scores it: close to the anchor, below or beside
  // it rather than above, not growing the page, and not a tall sliver.
  bestPlacement(layouts, anchor, { minX = 0 } = {}) {
    const top = Math.max(0, anchor.y - 60);
    const bottom = Math.max(this.contentBottom(), anchor.y + anchor.h) + 40;
    const maxH = Math.max(...layouts.map((l) => l.h));
    const occ = this.occupancy(top - CELL, bottom + maxH + 2 * CELL);
    const pageBottom = this.contentBottom();
    const ax = anchor.x, ay = anchor.y, ar = anchor.x + anchor.w, ab = anchor.y + anchor.h;
    // The part of the page the student sees now, between the toolbar and the message box. A reply
    // should land there so the question and the answer are both in view; scrolling is a last resort.
    const viewTop = this.scroller.scrollTop + VIEW_TOP;
    const viewBottom = this.scroller.scrollTop + this.viewHeight - VIEW_BOTTOM;
    let best = null;
    for (const layout of layouts) {
      if (layout.w > this.docWidth - 2 * MARGIN) continue;
      const maxX = this.docWidth - MARGIN - layout.w;
      const aspect = layout.h / layout.w;
      const shape = Math.max(0, aspect - 1.5) * 90 + Math.max(0, TEXT_WIDE - layout.w) * 0.08;
      for (let y = top; y <= bottom; y += CELL) {
        const grow = Math.max(0, y + layout.h - pageBottom) * 0.6;
        for (let x = Math.max(MARGIN, minX); x <= maxX; x += CELL) {
          const dx = Math.max(0, ax - (x + layout.w), x - ar);
          const dy = Math.max(0, ay - (y + layout.h), y - ab);
          const hidden = Math.max(0, y + layout.h - viewBottom) + Math.max(0, viewTop - y);
          let cost = Math.hypot(dx, dy) + grow + shape + hidden * OFFSCREEN_COST;
          if (y + layout.h < ab) cost += 150 + (ab - y - layout.h) * 2;   // entirely above the anchor
          else if (y < ay - 20) cost += (ay - 20 - y) * 1.5;
          if (best && cost >= best.cost) continue;
          if (occ.isFree({ x, y, w: layout.w, h: layout.h }, PLACE_GAP)) best = { cost, x, y, layout };
        }
      }
    }
    return best;
  }

  // Places a block at the best spot found for any of its candidate layouts.
  placeBlock(layouts, anchor, kind) {
    const best = this.bestPlacement(layouts, anchor);
    const block = best ? best.layout : layouts[0];
    const maxX = Math.max(MARGIN, this.docWidth - block.w - MARGIN);
    const x = best ? best.x : Math.min(Math.max(MARGIN, anchor.x), maxX);
    const y = best ? best.y : this.findFreeY(x, anchor.y + anchor.h + 18, block.w, block.h);
    const item = { id: this.nextId++, author: "tutor", kind, x, y, w: block.w, h: block.h, ops: block.ops };
    this.tutorItems.push(item);
    this.ensureHeight(y + block.h);
    this.scrollIntoView(item);
    this.requestRender();
    return item;
  }

  columnMetrics() {
    const w = Math.max(280, Math.min(680, this.docWidth - 2 * MARGIN));
    const x = Math.max(MARGIN, Math.round((this.docWidth - w) / 2));
    return { x, w };
  }

  // Places a tutor reply near the anchor, reshaping it (narrow beside content, wide below, diagram
  // beside or under the text) to fit the free space; in Mode B it is written out as handwriting,
  // while in Mode A (`card: true, instant: true`) it appears instantaneously as a clean card.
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
      const startY = anchor ? Math.max(84, anchor.y + anchor.h + 14) : Math.max(84, this.contentBottom() + 18);
      const y = this.findFreeY(col.x, startY, col.w, layout.h, 14);
      item = { id: this.nextId++, author: "tutor", kind: "reply", x: col.x, y, w: layout.w, h: layout.h, ops: layout.ops, content };
      this.tutorItems.push(item);
      this.ensureHeight(y + layout.h);
      this.scrollIntoView(item);
    } else {
      const full = this.docWidth - 2 * MARGIN;
      const layouts = [];
      // Several shapes (narrow or wide text, diagram in the text or beside it, large or smaller
      // diagram); placement picks the one that fits in view closest to the question.
      const diagramHeights = diagram ? [R.DIAGRAM.maxH, 320, 230] : [R.DIAGRAM.maxH];
      for (const wrap of [200, 260, 320, 380, 440, 520, 620]) {
        if (wrap > full) continue;
        for (const dh of diagramHeights) {
          layouts.push(R.layoutReply(this.ctx, content, Math.max(wrap, 420), seed, wrap, dh, { ink, card }));
          // Beside: give the diagram as much of the remaining width as it can use.
          if (diagram && !card && wrap + 32 + R.DIAGRAM.minBeside <= full) {
            layouts.push(R.layoutReply(this.ctx, content, Math.min(full, wrap + 32 + R.DIAGRAM.maxW), seed, wrap, dh, { ink, card }));
          }
        }
      }
      if (!layouts.length) layouts.push(R.layoutReply(this.ctx, content, full, seed, full, undefined, { ink, card }));
      // Room under the reply for its stage badge, source chips, and flag button.
      if (needsChipRow) for (const l of layouts) l.h += CHIP_ROW;
      item = this.placeBlock(layouts, anchor, "reply");
      item.content = content;
    }

    if (!instant) {
      const total = R.scheduleWriting(this.ctx, item.ops);
      // speed > 1 plays a very long reply faster so it stays under WRITE.maxMs.
      if (total > 0) item.write = { start: performance.now(), total, speed: Math.max(1, total / R.WRITE.maxMs) };
    }
    this.requestRender();
    this.onChange();
    return item;
  }

  isWriting(item) {
    return Boolean(item) && this.tutorItems.includes(item) && R.isRevealing(item, performance.now());
  }

  // Milliseconds until the reply is fully written.
  writingLeft(item) {
    return item ? R.writingLeft(item, performance.now()) : 0;
  }

  // Stop finishes the reply at once: a half-written letter looks broken, and a reloaded page shows the
  // whole reply anyway (saved replies have no playback), so the page now matches what was saved.
  stopWriting(item) {
    if (item && R.isRevealing(item, performance.now())) delete item.write;
    this.requestRender();
  }

  addUserNote(text, anchor, { column = false } = {}) {
    if (column) {
      const col = this.columnMetrics();
      const layout = R.layoutUserNote(this.ctx, text, col.w);
      const x = Math.max(col.x, col.x + col.w - layout.w);
      const startY = anchor ? Math.max(84, anchor.y + anchor.h + 14) : Math.max(84, this.contentBottom() ? this.contentBottom() + 18 : this.scroller.scrollTop + 84);
      const y = this.findFreeY(col.x, startY, col.w, layout.h, 14);
      const item = { id: this.nextId++, author: "tutor", kind: "note", x, y, w: layout.w, h: layout.h, ops: layout.ops, content: { text } };
      this.tutorItems.push(item);
      this.ensureHeight(y + layout.h);
      this.scrollIntoView(item);
      this.requestRender();
      this.onChange();
      return item;
    }
    const item = this.placeBlock([R.layoutUserNote(this.ctx, text, this.docWidth - 2 * MARGIN)], anchor, "note");
    item.content = { text };
    this.onChange();
    return item;
  }

  removeItem(item) {
    this.tutorItems = this.tutorItems.filter((it) => it !== item);
    this.requestRender();
    this.onChange();
  }

  // Default spot for new output when nothing anchors it: near the top of the visible area,
  // below the floating toolbar.
  defaultAnchor() {
    if (this.inputMode === "laptop") {
      const col = this.columnMetrics();
      return { x: col.x, y: Math.max(84, this.scroller.scrollTop + 84), w: 0, h: 0 };
    }
    return { x: 3 * MARGIN, y: this.scroller.scrollTop + 64, w: 0, h: 0 };
  }

  // Removes the lasso loop (undoable), so the circled region is no longer attached.
  dropSelection(only = null) {
    const sel = this.selection;
    if (!sel || (only && sel !== only)) return;
    const index = this.strokes.indexOf(sel.stroke);
    this.strokes = this.strokes.filter((s) => s !== sel.stroke);
    this.undoStack.push({ type: "erase", removed: [{ stroke: sel.stroke, index }], selectionWas: sel });
    this.selection = null;
    this.onSelectionChange(null);
    this.requestRender();
  }

  setWaiting(anchor) {
    if (anchor) {
      const x = this.inputMode === "laptop" ? this.columnMetrics().x : Math.max(MARGIN, anchor.x);
      this.waitingAt = { x, y: this.findFreeY(x, anchor.y + anchor.h + 16, 60, 26, 8) };
    } else {
      this.waitingAt = null;
    }
    this.requestRender();
  }

  scrollIntoView(r) {
    const top = this.scroller.scrollTop;
    const h = this.viewHeight;
    let target = null;
    // Only when the block does not fit in view, and only as far as needed (never hiding its top).
    // Leave room for the floating toolbar at the top and the composer at the bottom.
    if (r.y + r.h > top + h - VIEW_BOTTOM) target = Math.min(r.y - VIEW_TOP - 10, r.y + r.h - h + VIEW_BOTTOM + 16);
    else if (r.y < top + VIEW_TOP) target = r.y - VIEW_TOP - 10;
    if (target !== null) this.scroller.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }

  // ---------- data for the tutor ----------

  pendingInk() {
    return this.strokes.filter((s) => s.author === "user" && s.tool === "pen" && !s.sent);
  }

  inkCrop(strokes) {
    return R.renderInkCrop(strokes);
  }

  regionCrop(selection) {
    const pen = this.strokes.filter((s) => s.tool === "pen");
    // Tutor replies, notes, verified diagrams and annotations under the lasso are part of what the student circled.
    return R.renderRegionCrop(selection.polygon, this.images, pen, 1024, this.tutorItems);
  }
}

function inside(p, r) {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

// Even-odd ray casting; the polygon is treated as closed.
function pointInPolygon(p, poly) {
  let isIn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) isIn = !isIn;
  }
  return isIn;
}

// Moves a lasso: its drawn loop, the polygon used for the crop, and its bounds.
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
  delete sel.stroke._bounds; // strokeBounds caches by point count, which a move does not change
}
