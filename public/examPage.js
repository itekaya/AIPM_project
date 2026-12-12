// Exam page controller: lays out a mock exam on the canvas (printed questions with handwriting zones),
// provides full Mode A (Laptop + Photo) parity via per-question Typed Markdown/LaTeX + Photo Answer
// Drawers persisted in localStorage (never mutating doc.exam!), enforces closed-book locks on
// #slides-btn & #diagram-btn, runs the countdown HUD, submits answers to /api/attempts/:id/submit,
// and shows graded results with links to the Exam Autopsy.
import { api } from "./api.js";
import { S } from "./strings.js";
import * as R from "./render.js";
import { h, led } from "./ui.js";

const X = 48;
const POLL_MS = 2000;
const SLICE_MAX = 1200;
const MORE_SPACE = 300;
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
    // Storage quota exceeded (e.g. multiple photos): persist typed text alone so text is never lost.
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
  let st = null;           // { attemptId, examId, laidOut, zones, attempt, answers }
  let drafts = {};         // { [questionId]: { typedText: string, photos: [{ name, dataUrl }] } }
  let openDrawers = new Set(); // questionIds expanded explicitly in Stylus mode
  let nodes = [];          // overlay elements owned by the exam page
  let timer = 0;
  let poll = 0;
  let confirmEmpty = false;
  let submitting = false;
  let bodyObserver = null;
  let lastLaptopMode = document.body.classList.contains("mode-laptop");

  const isLaptopMode = () => document.body.classList.contains("mode-laptop");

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
    bodyObserver?.disconnect();
    bodyObserver = null;
    for (const n of nodes) n.remove();
    nodes = [];
    bannerEl.hidden = true;
    bannerEl.replaceChildren();
    board.zones = [];
    board.locked = false;
    st = null;
    drafts = {};
    openDrawers = new Set();
    confirmEmpty = false;
    submitting = false;
    setClosedBookLocks(false);
    onLock(false);
    onExamPage(false);
  }

  const place = (el, left, top, width = null) => {
    el.style.position = "absolute";
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    if (width != null) el.style.width = `${width}px`;
    el.style.pointerEvents = "auto";
    overlayEl.append(el);
    nodes.push(el);
    return el;
  };

  function getDraft(questionId) {
    if (!drafts[questionId]) drafts[questionId] = { typedText: "", photos: [] };
    if (!Array.isArray(drafts[questionId].photos)) drafts[questionId].photos = [];
    return drafts[questionId];
  }

  function hasAnswer(zone) {
    const d = drafts[zone.questionId];
    if (d?.typedText?.trim()) return true;
    if (d?.photos?.length) return true;
    return board.strokesInBand(zone.y0, zone.y1).length > 0;
  }

  function answeredCount() {
    if (!st?.zones?.length) return 0;
    return st.zones.filter(hasAnswer).length;
  }

  async function layout() {
    const { exam } = await api(`/api/exams/${st.examId}`);
    const w = Math.min(board.docWidth - 2 * X, 900);
    let y = 90;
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
      y += lay.h + 12;
      const y1 = y + clamp(q.minutes * 22, 280, 900);
      zones.push({ questionId: q.id, y0: y, y1 });
      y = y1 + 44;
    }
    st.zones = zones;
    st.laidOut = true;
    board.ensureHeight(y + 140);
    markDirty();
  }

  function scrollToZone(z) {
    const scroller = document.getElementById("scroller");
    if (scroller) scroller.scrollTo({ top: Math.max(0, z.y0 - 140), behavior: "smooth" });
  }

  // Updates the sticky exam HUD banner while in_progress (question stepper + timer + Submit button).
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
        onclick: () => scrollToZone(z),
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

  // Builds the Mode A / Mode B Answer Drawer inside a question zone.
  function buildAnswerDrawer(z, idx, zoneWidth) {
    const d = getDraft(z.questionId);
    const laptop = isLaptopMode();
    const expanded = laptop || openDrawers.has(z.questionId);
    const answered = hasAnswer(z);

    const statusBadge = h("span", { class: `exam-drawer-status mono${answered ? " answered" : ""}` },
      led(answered ? "emerald" : "slate"), answered ? "Answered" : "No answer yet");

    const fileInput = h("input", {
      type: "file",
      accept: "image/*",
      hidden: true,
      onchange: async () => {
        const file = fileInput.files?.[0];
        fileInput.value = "";
        if (!file) return;
        if (d.photos.length >= MAX_DRAFT_PHOTOS) {
          showMessage(`At most ${MAX_DRAFT_PHOTOS} photos can be attached per question.`, "error");
          return;
        }
        try {
          const { dataUrl } = await R.renderPhotoDataUrl(file, 1400);
          d.photos.push({ name: file.name || `Photo ${d.photos.length + 1}`, dataUrl });
          writeDrafts(st.attemptId, drafts);
          confirmEmpty = false;
          drawOverlay();
          renderInProgressBanner(currentTimeText, currentUrgency);
        } catch {
          showMessage(S.photoReadFailed, "error");
        }
      }
    });

    const addPhotoBtn = h("button", {
      type: "button",
      class: "btn small exam-photo-add",
      onclick: () => fileInput.click()
    }, "+ Attach Photo");

    const moreSpaceBtn = h("button", {
      type: "button",
      class: "btn small ghost",
      onclick: () => {
        board.shiftBelow(z.y1, MORE_SPACE);
        z.y1 += MORE_SPACE;
        for (const later of st.zones.slice(idx + 1)) {
          later.y0 += MORE_SPACE;
          later.y1 += MORE_SPACE;
        }
        markDirty();
        drawOverlay();
      }
    }, S.moreSpace);

    if (!expanded) {
      return h("div", { class: "exam-answer-drawer collapsed" },
        h("div", { class: "exam-drawer-head" },
          h("span", { class: "exam-drawer-label mono" }, `Q${idx + 1} ANSWER`),
          statusBadge,
          h("div", { class: "exam-drawer-actions" },
            h("button", {
              type: "button",
              class: "btn small",
              onclick: () => { openDrawers.add(z.questionId); drawOverlay(); }
            }, "Type / Photo Answer"),
            moreSpaceBtn)));
    }

    const textarea = h("textarea", {
      class: "exam-typed-input",
      rows: laptop ? "6" : "4",
      placeholder: "Type your answer here (Markdown & LaTeX supported, e.g. $\\int_0^1 x^2\\,dx = \\frac{1}{3}$) — or attach a photo of your handwritten solution.",
      "aria-label": `Answer for question ${idx + 1}`
    });
    textarea.value = d.typedText || "";
    textarea.addEventListener("input", () => {
      d.typedText = textarea.value;
      writeDrafts(st.attemptId, drafts);
      confirmEmpty = false;
      const nowAns = hasAnswer(z);
      statusBadge.className = `exam-drawer-status mono${nowAns ? " answered" : ""}`;
      statusBadge.replaceChildren(led(nowAns ? "emerald" : "slate"), nowAns ? "Answered" : "No answer yet");
      renderInProgressBanner(currentTimeText, currentUrgency);
    });

    const photoStrip = d.photos.length
      ? h("div", { class: "exam-photo-strip" }, d.photos.map((p, pi) => h("span", { class: "exam-photo-thumb-chip" },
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
        }, "×"))))
      : null;

    const collapseBtn = !laptop
      ? h("button", {
        type: "button",
        class: "btn small ghost",
        onclick: () => { openDrawers.delete(z.questionId); drawOverlay(); }
      }, "Hide")
      : null;

    return h("div", { class: `exam-answer-drawer${laptop ? " mode-laptop" : ""}` },
      h("div", { class: "exam-drawer-head" },
        h("span", { class: "exam-drawer-label mono" }, `Q${idx + 1} ANSWER`),
        statusBadge,
        h("div", { class: "exam-drawer-actions" }, fileInput, addPhotoBtn, collapseBtn, moreSpaceBtn)),
      textarea,
      photoStrip);
  }

  // Places answer drawers, "More space", and submit controls aligned with each question zone.
  function drawOverlay() {
    for (const n of nodes) n.remove();
    nodes = [];
    if (!st) return;
    board.zones = st.zones;
    const w = Math.min(board.docWidth - 2 * X, 900);

    st.zones.forEach((z, i) => {
      if (st.attempt?.status !== "in_progress") return;
      const drawer = buildAnswerDrawer(z, i, w);
      place(drawer, X + 8, z.y0 + 8, Math.max(260, w - 16));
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
      }, label), X, last.y1 + 16);
      board.ensureHeight(last.y1 + 140);
    }
    if (st.attempt?.status === "graded") showCards();
  }

  // Slices of at most SLICE_MAX px of stylus ink height, each rendered as one PNG data URL.
  function answerImages(zone) {
    const strokes = board.strokesInBand(zone.y0, zone.y1);
    const inkUrls = [];
    if (strokes.length) {
      const centers = strokes.map((s) => ({ s, c: R.strokeBounds(s).y + R.strokeBounds(s).h / 2 })).sort((a, b) => a.c - b.c);
      const slices = [];
      let cur = [];
      let top = 0;
      for (const { s, c } of centers) {
        if (cur.length && c - top > SLICE_MAX) {
          slices.push(cur);
          cur = [];
        }
        if (!cur.length) top = c;
        cur.push(s);
      }
      slices.push(cur);
      for (const sl of slices) inkUrls.push(R.renderInkCrop(sl, 1400).dataUrl);
    }
    const photoUrls = (drafts[zone.questionId]?.photos || []).map((p) => p.dataUrl).filter(Boolean);
    return [...inkUrls, ...photoUrls].slice(0, MAX_TOTAL_IMAGES);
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
      const payload = st.zones.map((z) => {
        const d = drafts[z.questionId];
        const typedText = typeof d?.typedText === "string" ? d.typedText.trim() : "";
        const inkImages = answerImages(z);
        return {
          questionId: z.questionId,
          inkImages,
          ...(typedText ? { typedText } : {})
        };
      });
      // Backend submission route (/api/attempts/:id/submit) stores ink/photos + typedText and runs exam_grade!
      await api(`/api/attempts/${st.attemptId}/submit`, { method: "POST", body: { answers: payload } });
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
      banner(
        led("emerald"), " ",
        S.scoreBanner(data.attempt.score, data.attempt.maxScore), " ",
        h("a", { class: "btn small primary", href: `#/a/${st.attemptId}` }, S.seeResults));
      onLock(false);
      drawOverlay();
    }
  }

  function showCards() {
    const w = Math.min(board.docWidth - 2 * X, 900);
    for (const z of st.zones) {
      const a = st.answers?.find((x) => x.questionId === z.questionId);
      if (!a) continue;
      const card = h("div", { class: "result-card" },
        h("strong", { class: "mono" }, `${a.awarded ?? 0} / ${a.points}`),
        a.feedback ? h("p", {}, a.feedback) : null,
        a.reading ? h("details", {}, h("summary", {}, S.readAs), h("pre", {}, a.reading)) : null,
        a.criteria?.length ? h("details", {}, h("summary", {}, S.criteria), h("ul", {}, a.criteria.map((c) => h("li", {}, `${c.part} ${c.criterion}: ${c.awarded}/${c.max}${c.comment ? ` — ${c.comment}` : ""}`)))) : null);
      place(card, X + w - 320, z.y0 + 8);
    }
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
      onExamPage(true);
      board.locked = true;
      st = {
        attemptId: doc.exam.attemptId,
        examId: doc.exam.examId,
        laidOut: doc.exam.laidOut,
        zones: doc.exam.zones || [],
        attempt: null,
        answers: []
      };
      drafts = readDrafts(st.attemptId);
      currentTimeText = null;
      currentUrgency = "";

      // Watch input mode switches (Laptop + Photo <-> Stylus Canvas) during the exam
      lastLaptopMode = isLaptopMode();
      if (typeof MutationObserver === "function") {
        bodyObserver = new MutationObserver(() => {
          const next = isLaptopMode();
          if (next !== lastLaptopMode) {
            lastLaptopMode = next;
            if (st?.attempt?.status === "in_progress") drawOverlay();
          }
        });
        bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      }

      try {
        const data = await api(`/api/attempts/${st.attemptId}`);
        if (!st) return false;
        st.attempt = data.attempt;
        st.answers = data.answers;
        if (!st.laidOut) await layout();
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
      return st ? { exam: { attemptId: st.attemptId, examId: st.examId, laidOut: st.laidOut, zones: st.zones } } : {};
    }
  };
}
