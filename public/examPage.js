// Exam page controller: lays out a mock exam directly on the infinite 2D canvas with generous
// 440px+ framed, ruled answer zones below each question, supports every answer modality
// (Apple Pencil / iPad Companion / Mouse Pen, Highlighter, draggable Rich Text canvas notes,
// and collapsible Markdown/LaTeX Typed + Photo drawers persisted in localStorage), provides a
// smooth Question-Jump HUD (Q1 · Q2 · Q3…) using board.panTo(), enforces closed-book locks on
// #slides-btn & #diagram-btn, submits combined ink+notes+typed+photos to /api/attempts/:id/submit,
// and shows graded results with links to the Exam Autopsy.
import { api } from "./api.js";
import { S } from "./strings.js";
import * as R from "./render.js";
import { h, led } from "./ui.js";
import { bus } from "./deskBus.js";

const X = 48;
const MIN_ZONE_H = 440;
const MAX_ZONE_H = 920;
const MORE_SPACE = 320;
const POLL_MS = 2000;
const SLICE_MAX = 1200;
const MAX_TOTAL_IMAGES = 8;
const MAX_DRAFT_PHOTOS = 5;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const draftKey = (attemptId) => `lt-exam-draft:${attemptId}`;

function readDrafts(attemptId) {
  try {
    const raw = localStorage.getItem(draftKey(attemptId));
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeDrafts(attemptId, drafts) {
  try {
    localStorage.setItem(draftKey(attemptId), JSON.stringify(drafts));
  } catch {
    try {
      const textOnly = Object.fromEntries(
        Object.entries(drafts).map(([qId, d]) => [qId, { typedText: d?.typedText || "", photos: [] }])
      );
      localStorage.setItem(draftKey(attemptId), JSON.stringify(textOnly));
    } catch {
      // Private mode or blocked storage; in-memory drafts still submit cleanly.
    }
  }
}

function clearDrafts(attemptId) {
  try {
    localStorage.removeItem(draftKey(attemptId));
  } catch {
    // ignore
  }
}

// board, overlayEl (#overlay), bannerEl; onLock(locked): the tutor composer is off while the attempt is in progress.
export function createExamPage({ board, overlayEl, bannerEl, markDirty, showMessage, onLock, onExamPage }) {
  let st = null;                 // { attemptId, examId, laidOut, zones, attempt, answers }
  let drafts = {};               // { [questionId]: { typedText: string, photos: [{ name, dataUrl }] } }
  let openDrawers = new Set();   // questionIds with the inline Typed/Photo drawer expanded
  let nodes = [];                // overlay elements owned by the exam page
  let statusBadges = new Map();  // questionId -> status badge element for live non-destructive updates
  let timer = 0;
  let poll = 0;
  let confirmEmpty = false;
  let submitting = false;
  let marksVisible = true;
  let offBoardChange = null;
  let offBoardRemote = null;

  const zoneWidth = () => Math.min(Math.max(560, (board.docWidth || 960) - 2 * X), 900);

  function setClosedBookLocks(locked) {
    const slidesBtn = document.getElementById("slides-btn");
    const diagramBtn = document.getElementById("diagram-btn");
    if (slidesBtn) {
      slidesBtn.disabled = locked;
      if (locked) slidesBtn.setAttribute("title", S.lt.board.examLocked);
      else slidesBtn.removeAttribute("title");
    }
    if (diagramBtn) {
      diagramBtn.disabled = locked;
      diagramBtn.hidden = locked;
      if (locked) diagramBtn.setAttribute("title", S.lt.board.examLocked);
      else diagramBtn.removeAttribute("title");
    }
  }

  function reset() {
    clearInterval(timer);
    clearTimeout(poll);
    offBoardChange?.();
    offBoardChange = null;
    offBoardRemote?.();
    offBoardRemote = null;
    for (const n of nodes) n.remove();
    nodes = [];
    statusBadges.clear();
    bannerEl.hidden = true;
    bannerEl.replaceChildren();
    board.zones = [];
    board.locked = false;
    st = null;
    drafts = {};
    openDrawers = new Set();
    confirmEmpty = false;
    submitting = false;
    marksVisible = true;
    board.setExamMarksVisible?.(true);
    setClosedBookLocks(false);
    onLock(false);
    onExamPage(false);
  }

  const place = (el, left, top, width = null, { passThrough = false } = {}) => {
    el.style.position = "absolute";
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    if (width != null) el.style.width = `${width}px`;
    el.style.pointerEvents = passThrough ? "none" : "auto";
    overlayEl.append(el);
    nodes.push(el);
    return el;
  };

  function getDraft(questionId) {
    if (!drafts[questionId]) drafts[questionId] = { typedText: "", photos: [] };
    if (!Array.isArray(drafts[questionId].photos)) drafts[questionId].photos = [];
    return drafts[questionId];
  }

  function notesTextInZone(zone) {
    if (typeof board.notesInBand !== "function") return "";
    const notes = [...board.notesInBand(zone.y0, zone.y1)].sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const parts = notes.map((n) => R.extractNotePlainText(n.html)).filter(Boolean);
    return parts.join("\n\n");
  }

  function hasAnswer(zone) {
    const d = drafts[zone.questionId];
    if (d?.typedText?.trim()) return true;
    if (d?.photos?.length) return true;
    if (board.strokesInBand(zone.y0, zone.y1).length > 0) return true;
    if (notesTextInZone(zone).length > 0) return true;
    return false;
  }

  function answeredCount() {
    if (!st?.zones?.length) return 0;
    return st.zones.filter(hasAnswer).length;
  }

  function syncBoardZones() {
    if (!st) {
      board.zones = [];
      return;
    }
    const w = zoneWidth();
    board.zones = st.zones.map((z, idx) => ({
      questionId: z.questionId,
      y0: z.y0,
      y1: z.y1,
      x: X,
      w,
      headerText: `Your answer — Question ${idx + 1} (write, highlight, add text, or attach photo)`
    }));
    board.requestRender();
  }

  function refreshLiveStatus() {
    if (!st || st.attempt?.status !== "in_progress") return;
    for (const z of st.zones) {
      const badge = statusBadges.get(z.questionId);
      if (!badge) continue;
      const ans = hasAnswer(z);
      badge.className = `exam-drawer-status mono${ans ? " answered" : ""}`;
      badge.replaceChildren(led(ans ? "emerald" : "slate"), ans ? "Answered" : "No answer yet");
    }
    renderInProgressBanner(currentTimeText, currentUrgency);
  }

  async function layout() {
    const { exam } = await api(`/api/exams/${st.examId}`);
    const w = zoneWidth();
    let y = 136;
    const head = R.layoutPrinted(board.ctx, [
      { text: exam.title, weight: 700 },
      exam.instructions ? { text: exam.instructions } : { text: "" },
      { text: `${exam.totalPoints} points · ${exam.minutes} min` }
    ].filter((b) => b.text), w);
    board.addFixedItem({ kind: "question", x: X, y, w, h: head.h, ops: head.ops, content: { header: true } });
    y += head.h + 30;
    const zones = [];
    for (const q of exam.questions) {
      const lay = R.layoutQuestion(board.ctx, { label: q.slot.label, points: q.points, statementMd: q.statementMd, subparts: q.subparts }, w);
      board.addFixedItem({ kind: "question", x: X, y, w, h: lay.h, ops: lay.ops, content: { questionId: q.id, label: q.slot.label, points: q.points } });
      y += lay.h + 14;
      const zoneH = clamp(Math.max(MIN_ZONE_H, (q.minutes || 15) * 24), MIN_ZONE_H, MAX_ZONE_H);
      const y1 = y + zoneH;
      zones.push({ questionId: q.id, y0: y, y1 });
      y = y1 + 48;
    }
    st.zones = zones;
    st.laidOut = true;
    syncBoardZones();
    board.ensureHeight(y + 140);
    markDirty();
  }

  // Smoothly pan the infinite 2D canvas to bring the question + its answer zone into view.
  function panToZone(z) {
    const qItem = board.tutorItems.find((it) => it.kind === "question" && it.content?.questionId === z.questionId);
    const topY = qItem ? qItem.y : (z.y0 - 120);
    const cam = board.getCamera?.() || { x: 0, y: 0, zoom: 1 };
    const zoom = cam.zoom || 1;
    const w = zoneWidth();
    const viewW = (board.viewWidth || 960) / zoom;
    const targetX = viewW > w + 96 ? Math.round(X - (viewW - w) / 2) : X - 24;
    const targetY = Math.round(topY - 104 / zoom);
    if (typeof board.panTo === "function") {
      board.panTo(targetX, targetY, { smooth: true });
    } else {
      const scroller = document.getElementById("scroller");
      if (scroller) scroller.scrollTo({ top: Math.max(0, topY - 120), behavior: "smooth" });
    }
  }

  // Updates the sticky exam HUD banner while in_progress (question-jump pills + timer + Submit button).
  function renderInProgressBanner(timeLabel = null, urgency = "") {
    if (!st || st.attempt?.status !== "in_progress") return;
    const total = st.zones.length;
    const done = answeredCount();
    const empties = total - done;
    const submitLabel = submitting
      ? "Submitting…"
      : (confirmEmpty && empties ? S.submitAnyway(empties) : `${S.submitExam} (${done}/${total})`);

    const pills = st.zones.map((z, idx) => {
      const answered = hasAnswer(z);
      return h("button", {
        type: "button",
        class: `exam-q-pill${answered ? " answered" : ""}`,
        onclick: () => panToZone(z),
        title: `Jump to Q${idx + 1}`
      }, `Q${idx + 1}`, answered ? " ✓" : "");
    });

    banner(
      h("div", { class: "exam-hud" },
        h("div", { class: "exam-hud-steps" }, pills),
        timeLabel
          ? h("span", { class: `exam-hud-timer mono${urgency ? ` ${urgency}` : ""}` }, led(urgency === "urgent" ? "vermilion" : urgency === "warn" ? "ochre" : "cobalt", Boolean(urgency)), " ", timeLabel)
          : h("span", { class: "exam-hud-timer mono" }, S.untimed),
        h("button", {
          type: "button",
          class: `btn small primary exam-hud-submit${confirmEmpty ? " confirm" : ""}`,
          disabled: submitting,
          onclick: () => submit()
        }, submitLabel)));
  }

  function expandZoneSpace(z, idx) {
    board.shiftBelow(z.y1, MORE_SPACE);
    z.y1 += MORE_SPACE;
    for (const later of st.zones.slice(idx + 1)) {
      later.y0 += MORE_SPACE;
      later.y1 += MORE_SPACE;
    }
    syncBoardZones();
    markDirty();
    drawOverlay();
  }

  function attachPhotoFile(z, file) {
    const d = getDraft(z.questionId);
    if (!file) return;
    if (d.photos.length >= MAX_DRAFT_PHOTOS) {
      showMessage(`At most ${MAX_DRAFT_PHOTOS} photos can be attached per question.`, "error");
      return;
    }
    R.renderPhotoDataUrl(file, 1400)
      .then(({ dataUrl }) => {
        d.photos.push({ name: file.name || `Photo ${d.photos.length + 1}`, dataUrl });
        writeDrafts(st.attemptId, drafts);
        confirmEmpty = false;
        drawOverlay();
        renderInProgressBanner(currentTimeText, currentUrgency);
      })
      .catch(() => showMessage(S.photoReadFailed, "error"));
  }

  function renderPhotoStrip(d) {
    if (!d.photos.length) return null;
    return h("div", { class: "exam-photo-strip" }, d.photos.map((p, pi) => h("span", { class: "exam-photo-thumb-chip" },
      h("img", { src: p.dataUrl, alt: p.name || "Attached answer photo", class: "exam-photo-thumb" }),
      h("span", { class: "exam-photo-name" }, (p.name || `Photo ${pi + 1}`).slice(0, 18)),
      h("button", {
        type: "button",
        class: "chip-x",
        "aria-label": "Remove photo",
        onclick: () => {
          d.photos.splice(pi, 1);
          writeDrafts(st.attemptId, drafts);
          drawOverlay();
          renderInProgressBanner(currentTimeText, currentUrgency);
        }
      }, "×"))));
  }

  // Places compact top-right zone action controls (keeping the full 440px ruled canvas unobstructed!),
  // collapsible inline Typed/Photo drawers, and bottom submit button aligned with each question zone.
  function drawOverlay() {
    for (const n of nodes) n.remove();
    nodes = [];
    statusBadges.clear();
    if (!st) return;
    syncBoardZones();
    const w = zoneWidth();

    st.zones.forEach((z, idx) => {
      if (st.attempt?.status !== "in_progress") return;
      const d = getDraft(z.questionId);
      const answered = hasAnswer(z);
      const expanded = openDrawers.has(z.questionId);

      const statusBadge = h("span", { class: `exam-drawer-status mono${answered ? " answered" : ""}` },
        led(answered ? "emerald" : "slate"), answered ? "Answered" : "No answer yet");
      statusBadges.set(z.questionId, statusBadge);

      const fileInput = h("input", {
        type: "file",
        accept: "image/*",
        hidden: true,
        onchange: () => {
          const file = fileInput.files?.[0];
          fileInput.value = "";
          if (file) attachPhotoFile(z, file);
        }
      });

      const addRichTextBtn = h("button", {
        type: "button",
        class: "btn small ghost exam-zone-text-btn",
        title: "Add a draggable rich-text block inside this answer zone",
        onclick: (e) => {
          e.stopPropagation();
          const existing = board.notesInBand?.(z.y0, z.y1) || [];
          const ny = clamp(z.y0 + 54 + existing.length * 46, z.y0 + 48, z.y1 - 80);
          board.addRichNote?.({ x: X + 36, y: ny, w: Math.min(460, w - 72), bg: "cream", focus: true });
        }
      }, "+ Text");

      const addPhotoBtn = h("button", {
        type: "button",
        class: "btn small ghost exam-photo-add",
        onclick: (e) => {
          e.stopPropagation();
          fileInput.click();
        }
      }, "+ Photo");

      const toggleDrawerBtn = h("button", {
        type: "button",
        class: `btn small${expanded ? " primary" : ""}`,
        onclick: (e) => {
          e.stopPropagation();
          if (expanded) openDrawers.delete(z.questionId);
          else openDrawers.add(z.questionId);
          drawOverlay();
        }
      }, expanded ? "Hide Typed" : (d.typedText?.trim() ? "Typed ✓" : "Type Answer"));

      const expandBtn = h("button", {
        type: "button",
        class: "btn small ghost exam-zone-expand-btn",
        title: `Expand Question ${idx + 1} answer space by +${MORE_SPACE}px`,
        onclick: (e) => {
          e.stopPropagation();
          expandZoneSpace(z, idx);
        }
      }, "+ Expand answer space");

      // Compact action bar sitting cleanly at the top-right of the 38px zone header band (pointer-events pass through empty space)
      const controlsBar = h("div", { class: "exam-zone-controls" },
        fileInput,
        statusBadge,
        addRichTextBtn,
        addPhotoBtn,
        toggleDrawerBtn,
        expandBtn);
      controlsBar.addEventListener("pointerdown", (e) => {
        if (e.target.closest("button, input")) e.stopPropagation();
      });
      place(controlsBar, X + 8, z.y0 + 4, Math.max(260, w - 16), { passThrough: true });

      // Collapsible inline Markdown/LaTeX Typed + Photo Answer Drawer (only overlays canvas when explicitly opened)
      if (expanded) {
        const textarea = h("textarea", {
          class: "exam-typed-input",
          rows: "5",
          placeholder: "Type your answer here (Markdown & LaTeX supported, e.g. $\\int_0^1 x^2\\,dx = \\frac{1}{3}$) — or write directly on the ruled canvas behind this drawer.",
          "aria-label": `Answer for question ${idx + 1}`
        });
        textarea.value = d.typedText || "";
        textarea.addEventListener("input", () => {
          d.typedText = textarea.value;
          writeDrafts(st.attemptId, drafts);
          confirmEmpty = false;
          refreshLiveStatus();
        });
        textarea.addEventListener("keydown", (e) => e.stopPropagation());

        const drawer = h("div", { class: "exam-answer-drawer" },
          h("div", { class: "exam-drawer-head" },
            h("span", { class: "exam-drawer-label mono" }, `Q${idx + 1} TYPED / PHOTO ANSWER`),
            h("div", { class: "exam-drawer-actions" },
              h("button", {
                type: "button",
                class: "btn small",
                onclick: () => fileInput.click()
              }, "+ Attach Photo"),
              h("button", {
                type: "button",
                class: "btn small ghost",
                onclick: () => { openDrawers.delete(z.questionId); drawOverlay(); }
              }, "Hide"))),
          textarea,
          renderPhotoStrip(d));
        drawer.addEventListener("pointerdown", (e) => e.stopPropagation());
        place(drawer, X + 12, z.y0 + 44, Math.max(260, w - 24));
      } else if (d.photos.length) {
        // Keep attached photos visible and removable even while the typed drawer is collapsed
        const stripWrap = h("div", { class: "exam-zone-photos-inline" }, renderPhotoStrip(d));
        stripWrap.addEventListener("pointerdown", (e) => e.stopPropagation());
        place(stripWrap, X + 14, Math.max(z.y0 + 46, z.y1 - 46), Math.max(220, w - 28));
      }
    });

    const last = st.zones.at(-1);
    if (st.attempt?.status === "in_progress" && last) {
      const empties = st.zones.filter((z) => !hasAnswer(z)).length;
      const label = submitting
        ? "Submitting…"
        : (confirmEmpty && empties ? S.submitAnyway(empties) : S.submitExam);
      place(h("button", {
        type: "button",
        class: "btn primary exam-bottom-submit",
        disabled: submitting,
        onclick: () => submit()
      }, label), X, last.y1 + 20);
      board.ensureHeight(last.y1 + 140);
    }
    if (st.attempt?.status === "graded") showCards();
  }

  // Captures pen strokes, highlighter strokes behind pen, rich-text notes, and user images inside the zone
  // (sliced at SLICE_MAX px for expanded tall zones), returning PNG images, exact slice crop boxes, and rich-text notes.
  function captureZoneWork(zone) {
    const inkImages = [];
    const imageBoxes = [];
    const totalH = Math.max(1, zone.y1 - zone.y0);

    const captureSlice = (y0, y1) => {
      if (typeof board.renderBandWithMeta === "function") {
        return board.renderBandWithMeta(y0, y1, { maxSide: 1400 });
      }
      if (typeof board.renderBandToDataUrl === "function") {
        return board.renderBandToDataUrl(y0, y1, { maxSide: 1400 });
      }
      const strokes = board.strokesInBand(y0, y1, { includeHighlighter: true });
      const notes = typeof board.notesInBand === "function" ? board.notesInBand(y0, y1) : [];
      const images = (board.images || []).filter((im) => !im.source && (im.y + im.h / 2) >= y0 && (im.y + im.h / 2) < y1);
      return R.renderBandWithMeta(strokes, notes, { images, maxSide: 1400 });
    };

    const pushSlice = (res) => {
      if (!res?.dataUrl || inkImages.length >= MAX_TOTAL_IMAGES) return;
      inkImages.push(res.dataUrl);
      const b = res.box || res.bounds;
      if (b) {
        imageBoxes.push({
          x: Math.round(b.x),
          y: Math.round(b.y),
          w: Math.round(b.w),
          h: Math.round(b.h),
          pad: Number.isFinite(res.pad) ? res.pad : 18,
          cropW: Number(res.cropW) || 0,
          cropH: Number(res.cropH) || 0
        });
      }
    };

    if (totalH <= SLICE_MAX) {
      pushSlice(captureSlice(zone.y0, zone.y1));
    } else {
      for (let sy = zone.y0; sy < zone.y1; sy += SLICE_MAX) {
        pushSlice(captureSlice(sy, Math.min(zone.y1, sy + SLICE_MAX)));
      }
    }

    const photoUrls = (drafts[zone.questionId]?.photos || []).map((p) => p.dataUrl).filter(Boolean);
    for (const url of photoUrls) {
      if (inkImages.length >= MAX_TOTAL_IMAGES) break;
      inkImages.push(url);
    }

    const rawNotes = typeof board.notesInBand === "function" ? board.notesInBand(zone.y0, zone.y1) : [];
    const notes = rawNotes
      .map((n) => {
        const b = R.noteBounds(board.ctx, n);
        return {
          id: String(n.id),
          text: R.extractNotePlainText(n.html).slice(0, 800),
          x: Math.round(n.x),
          y: Math.round(n.y),
          w: Math.round(n.w || b.w),
          h: Math.round(n._h || b.h || 64)
        };
      })
      .filter((n) => n.text);

    return { inkImages, imageBoxes, notes };
  }

  async function submit() {
    if (submitting || !st) return;
    const empties = st.zones.filter((z) => !hasAnswer(z)).length;
    if (empties && !confirmEmpty) {
      confirmEmpty = true;
      drawOverlay();
      renderInProgressBanner(currentTimeText, currentUrgency);
      return;
    }
    confirmEmpty = false;
    submitting = true;
    drawOverlay();
    renderInProgressBanner(currentTimeText, currentUrgency);

    try {
      const submittedTyped = {};
      const payload = st.zones.map((z) => {
        const d = drafts[z.questionId];
        const drawerText = typeof d?.typedText === "string" ? d.typedText.trim() : "";
        if (drawerText) submittedTyped[z.questionId] = drawerText;
        const canvasNotesText = notesTextInZone(z);
        const typedText = [drawerText, canvasNotesText].filter(Boolean).join("\n\n").trim();
        const { inkImages, imageBoxes, notes: zoneNotes } = captureZoneWork(z);
        return {
          questionId: z.questionId,
          inkImages,
          ...(typedText ? { typedText } : {}),
          imageBoxes,
          notes: zoneNotes
        };
      });
      await api(`/api/attempts/${st.attemptId}/submit`, { method: "POST", body: { answers: payload } });
      st.submittedTyped = submittedTyped;
      clearDrafts(st.attemptId);
      drafts = {};
      st.attempt.status = "grading";
      clearInterval(timer);
      submitting = false;
      drawOverlay();
      watch();
    } catch (e) {
      submitting = false;
      showMessage(e.message, "error");
      drawOverlay();
      renderInProgressBanner(currentTimeText, currentUrgency);
    }
  }

  function hasGradingMarks() {
    if (!st) return false;
    return board.tutorItems.some(
      (it) => it.kind === "annotation" && it.content?.examGrading && String(it.content?.attemptId) === String(st.attemptId)
    );
  }

  function resolveGradedTypedText(z, a) {
    const direct = typeof a?.typedText === "string" && a.typedText.trim()
      ? a.typedText.trim()
      : (typeof a?.layoutMeta?.typedText === "string" && a.layoutMeta.typedText.trim() ? a.layoutMeta.typedText.trim() : "");
    if (direct) return direct;
    const fromMem = st?.submittedTyped?.[z.questionId];
    if (fromMem) return fromMem;
    const fromDraft = drafts[z.questionId]?.typedText?.trim();
    if (fromDraft) return fromDraft;
    const hasStrokes = board.strokesInBand(z.y0, z.y1).length > 0;
    const hasNotes = notesTextInZone(z).length > 0;
    if (!hasStrokes && !hasNotes && typeof a?.reading === "string" && a.reading.trim()) {
      return a.reading.trim();
    }
    return "";
  }

  function applyGradingAnnotations() {
    if (!st || st.attempt?.status !== "graded" || !Array.isArray(st.answers)) return;
    if (typeof board.applyTutorAnnotations !== "function") return;
    if (hasGradingMarks()) {
      board.setExamMarksVisible?.(marksVisible);
      return;
    }

    let addedAny = false;
    const w = zoneWidth();
    for (const a of st.answers) {
      const anns = Array.isArray(a.annotations) ? a.annotations : [];
      if (!anns.length) continue;
      const z = st.zones.find((zn) => zn.questionId === a.questionId);
      if (!z) continue;

      const typedText = resolveGradedTypedText(z, a);
      const canvasAnns = anns.filter((ann) => {
        const t = String(ann?.target || "").toLowerCase();
        if (t === "typed" && typedText && (ann?.phrase || ann?.label || ann?.text)) return false;
        return true;
      });
      if (!canvasAnns.length) continue;

      let imageBoxes = Array.isArray(a.layoutMeta?.imageBoxes) && a.layoutMeta.imageBoxes.length
        ? a.layoutMeta.imageBoxes
        : (Array.isArray(a.imageBoxes) && a.imageBoxes.length ? a.imageBoxes : null);

      if (!imageBoxes) {
        const live = captureZoneWork(z);
        if (live.imageBoxes.length) imageBoxes = live.imageBoxes;
      }

      const zoneBox = {
        x: X + 16,
        y: z.y0 + 48,
        w: Math.max(240, w - 32),
        h: Math.max(120, z.y1 - z.y0 - 64)
      };

      const created = board.applyTutorAnnotations(canvasAnns, {
        imageBoxes,
        zoneBox,
        tag: { examGrading: true, attemptId: st.attemptId, questionId: a.questionId }
      });
      if (created.length) addedAny = true;
    }

    if (addedAny) {
      board.setExamMarksVisible?.(marksVisible);
      markDirty();
    }
  }

  function renderGradedBanner() {
    if (!st || st.attempt?.status !== "graded") return;
    const anyMarks = hasGradingMarks()
      || (st.answers || []).some((a) => Array.isArray(a.annotations) && a.annotations.length > 0);
    banner(
      led("emerald"), " ",
      S.scoreBanner(st.attempt.score, st.attempt.maxScore), " ",
      anyMarks
        ? h("button", {
          type: "button",
          class: `exam-marks-toggle${marksVisible ? " active" : ""}`,
          "aria-pressed": String(marksVisible),
          onclick: () => {
            marksVisible = !marksVisible;
            board.setExamMarksVisible?.(marksVisible);
            drawOverlay();
            renderGradedBanner();
          }
        }, marksVisible ? "Hide marks" : "Show marks")
        : null,
      " ",
      h("a", { class: "btn small primary", href: `#/a/${st.attemptId}` }, S.seeResults));
  }

  function banner(...children) {
    bannerEl.hidden = false;
    bannerEl.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  }

  async function watch() {
    clearTimeout(poll);
    if (!st) return;
    let data;
    try {
      data = await api(`/api/attempts/${st.attemptId}`);
    } catch {
      poll = setTimeout(watch, POLL_MS * 2);
      return;
    }
    if (!st) return;
    st.attempt = data.attempt;
    st.answers = data.answers;
    if (data.attempt.status === "grading") {
      banner(led("cobalt", true), " ", S.grading(data.job?.done ?? 0, data.job?.total ?? 0));
      poll = setTimeout(watch, POLL_MS);
    } else if (data.attempt.status === "failed") {
      banner(led("vermilion"), " ", S.gradingFailed, " ", h("button", {
        type: "button",
        class: "btn small",
        onclick: async () => {
          await api(`/api/attempts/${st.attemptId}/retry`, { method: "POST" }).catch((e) => showMessage(e.message, "error"));
          watch();
        }
      }, S.retry));
    } else if (data.attempt.status === "graded") {
      setClosedBookLocks(false);
      applyGradingAnnotations();
      renderGradedBanner();
      onLock(false);
      drawOverlay();
    }
  }

  const normalizeMarkColor = (raw) => {
    const c = String(raw || "").trim().toLowerCase();
    if (c === "red" || c === "crimson" || c === "vermilion") return "red";
    if (c === "green" || c === "emerald") return "green";
    if (c === "blue" || c === "cobalt") return "blue";
    return "yellow";
  };

  function buildGradedTypedCard(typedText, typedAnns, idx) {
    const lower = typedText.toLowerCase();
    const matchedSpans = [];
    const unmatchedNotes = [];

    for (const ann of typedAnns) {
      const phrase = String(ann?.phrase || "").trim();
      const color = normalizeMarkColor(ann?.color);
      const label = String(ann?.label ?? ann?.text ?? "").trim();
      if (!phrase) {
        if (label) unmatchedNotes.push({ color, label });
        continue;
      }
      const pos = lower.indexOf(phrase.toLowerCase());
      if (pos >= 0) {
        matchedSpans.push({ start: pos, end: pos + phrase.length, color, label });
      } else if (label) {
        unmatchedNotes.push({ color, label });
      }
    }

    matchedSpans.sort((a, b) => (a.start - b.start) || (b.end - a.end));
    const accepted = [];
    let cursor = 0;
    for (const sp of matchedSpans) {
      if (sp.start < cursor) continue;
      accepted.push(sp);
      cursor = sp.end;
    }

    const body = h("div", { class: "exam-typed-graded-body" });
    let pos = 0;
    for (const sp of accepted) {
      if (sp.start > pos) body.append(document.createTextNode(typedText.slice(pos, sp.start)));
      const mark = h("mark", {
        class: `exam-mark exam-mark-${sp.color}`,
        ...(sp.label ? { title: sp.label } : {})
      }, typedText.slice(sp.start, sp.end));
      body.append(mark);
      if (sp.label) {
        body.append(h("span", { class: `exam-mark-badge exam-mark-badge-${sp.color}` }, sp.label));
      }
      pos = sp.end;
    }
    if (pos < typedText.length) body.append(document.createTextNode(typedText.slice(pos)));

    const card = h("div", { class: `exam-typed-graded${marksVisible ? "" : " marks-hidden"}` },
      h("div", { class: "exam-typed-graded-head mono" },
        h("span", {}, `Q${idx + 1} GRADED TYPED ANSWER`),
        h("span", {}, `${typedAnns.length} mark${typedAnns.length === 1 ? "" : "s"}`)),
      body,
      unmatchedNotes.length
        ? h("div", { class: "exam-typed-graded-notes" }, unmatchedNotes.map((n) => h("span", {
          class: `exam-mark-badge exam-mark-badge-${n.color}`
        }, n.label)))
        : null);
    card.addEventListener("pointerdown", (e) => e.stopPropagation());
    return card;
  }

  function showCards() {
    const w = zoneWidth();
    st.zones.forEach((z, idx) => {
      const a = st.answers?.find((x) => x.questionId === z.questionId);
      if (!a) return;

      const typedAnns = (Array.isArray(a.annotations) ? a.annotations : [])
        .filter((ann) => String(ann?.target || "").toLowerCase() === "typed" && (ann?.phrase || ann?.label || ann?.text));
      const typedText = typedAnns.length ? resolveGradedTypedText(z, a) : "";
      if (typedText && typedAnns.length) {
        const typedCard = buildGradedTypedCard(typedText, typedAnns, idx);
        place(typedCard, X + 16, z.y0 + 46, Math.max(240, w - 352));
      }

      const card = h("div", { class: "result-card" },
        h("strong", { class: "mono" }, `${a.awarded ?? 0} / ${a.points}`),
        a.feedback ? h("p", {}, a.feedback) : null,
        a.reading ? h("details", {}, h("summary", {}, S.readAs), h("pre", {}, a.reading)) : null,
        a.criteria?.length ? h("details", {}, h("summary", {}, S.criteria), h("ul", {}, a.criteria.map((c) => h("li", {}, `${c.part} ${c.criterion}: ${c.awarded}/${c.max}${c.comment ? ` — ${c.comment}` : ""}`)))) : null);
      card.addEventListener("pointerdown", (e) => e.stopPropagation());
      place(card, X + w - 320, z.y0 + 44, 310);
    });
  }

  let currentTimeText = null;
  let currentUrgency = "";

  function startTimer() {
    const end = st.attempt.startedAt + st.attempt.minutes * 60_000;
    const tick = () => {
      const left = end - Date.now();
      if (left <= 0) {
        currentTimeText = S.timeUp;
        currentUrgency = "urgent";
        renderInProgressBanner(currentTimeText, currentUrgency);
        clearInterval(timer);
      } else {
        const m = Math.floor(left / 60_000);
        const s = Math.floor((left % 60_000) / 1000);
        currentTimeText = S.timeLeft(`${m}:${String(s).padStart(2, "0")}`);
        currentUrgency = left <= 60_000 ? "urgent" : left <= 5 * 60_000 ? "warn" : "";
        renderInProgressBanner(currentTimeText, currentUrgency);
      }
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  return {
    // Called for every loaded page. Returns true when the page is an exam page.
    async open(doc, page) {
      reset();
      if (page?.kind !== "exam" || !doc?.exam) return false;
      // Ensure Spatial Desk surfaces (Practice/Atlas/Reader) reveal the live infinite canvas exam sheet.
      bus.emit("surface", { name: "canvas", source: "exam" });
      onExamPage(true);
      board.locked = true;
      st = {
        attemptId: doc.exam.attemptId,
        examId: doc.exam.examId,
        laidOut: doc.exam.laidOut,
        zones: (doc.exam.zones || []).map((z) => ({ questionId: z.questionId, y0: z.y0, y1: z.y1 })),
        attempt: null,
        answers: []
      };
      drafts = readDrafts(st.attemptId);
      // Pre-open any drawer that already has saved typed text so students never miss prior typed drafts.
      for (const [qId, d] of Object.entries(drafts)) {
        if (d?.typedText?.trim()) openDrawers.add(qId);
      }
      currentTimeText = null;
      currentUrgency = "";

      // Keep Q1..QN answer badges updated live as students write ink or rich-text notes on the canvas (or via iPad SSE!).
      offBoardChange = board.addChangeListener?.(() => refreshLiveStatus()) || null;
      offBoardRemote = board.addRemoteListener?.((remoteDoc) => {
        if (!st) return;
        if (Array.isArray(remoteDoc?.exam?.zones) && remoteDoc.exam.zones.length) {
          const prevKey = JSON.stringify(st.zones);
          const nextZones = remoteDoc.exam.zones.map((z) => ({ questionId: z.questionId, y0: z.y0, y1: z.y1 }));
          if (JSON.stringify(nextZones) !== prevKey) {
            st.zones = nextZones;
            drawOverlay();
          }
        }
        refreshLiveStatus();
      }) || null;

      try {
        const data = await api(`/api/attempts/${st.attemptId}`);
        if (!st) return false;
        st.attempt = data.attempt;
        st.answers = data.answers;
        if (!st.laidOut) await layout();
        if (st.attempt.status === "graded") applyGradingAnnotations();
        drawOverlay();
        if (st.attempt.status === "in_progress") {
          onLock(true);
          setClosedBookLocks(true);
          if (st.attempt.timed) startTimer();
          else renderInProgressBanner(null, "");
        } else {
          setClosedBookLocks(false);
          watch();
        }
      } catch (e) {
        showMessage(e.message, "error");
      }
      return true;
    },
    leave: reset,
    // Extra top-level keys saved with the page document — strictly matches validatePageDoc schema!
    getExtra() {
      return st
        ? {
          exam: {
            attemptId: st.attemptId,
            examId: st.examId,
            laidOut: st.laidOut,
            zones: st.zones.map((z) => ({ questionId: z.questionId, y0: z.y0, y1: z.y1 }))
          }
        }
        : {};
    }
  };
}
