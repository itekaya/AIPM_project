// Exam page controller: lays out a mock exam on the canvas (printed questions with handwriting zones), runs the timer,
// submits the handwritten answers and shows the grading results. The generic page view (app.js) calls open() for every page.
import { api } from "./api.js";
import { S } from "./strings.js";
import * as R from "./render.js";

const X = 48;
const POLL_MS = 2000;
const SLICE_MAX = 1200;
const MORE_SPACE = 300;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;   // conditional children: cond ? el : null
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// board, overlayEl (#overlay), bannerEl; onLock(locked): the tutor composer is off while the attempt is in progress.
export function createExamPage({ board, overlayEl, bannerEl, markDirty, showMessage, onLock, onExamPage }) {
  let st = null;          // { attemptId, examId, laidOut, zones, attempt, answers }
  let nodes = [];         // overlay elements owned by the exam page
  let timer = 0;
  let poll = 0;
  let confirmEmpty = false;

  function reset() {
    clearInterval(timer);
    clearTimeout(poll);
    for (const n of nodes) n.remove();
    nodes = [];
    bannerEl.hidden = true;
    bannerEl.replaceChildren();
    board.zones = [];
    board.locked = false;
    st = null;
    confirmEmpty = false;
    onLock(false);
    onExamPage(false);
  }

  const place = (el, left, top) => {
    el.style.position = "absolute";
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.pointerEvents = "auto";
    overlayEl.append(el);
    nodes.push(el);
    return el;
  };

  async function layout() {
    const { exam } = await api(`/api/exams/${st.examId}`);
    const w = Math.min(board.docWidth - 2 * X, 900);
    let y = 90;
    const head = R.layoutPrinted(board.ctx, [
      { text: exam.title, weight: 700 }, exam.instructions ? { text: exam.instructions } : { text: "" },
      { text: `${exam.totalPoints} points · ${exam.minutes} min` }
    ].filter((b) => b.text), w);
    board.addFixedItem({ kind: "question", x: X, y, w, h: head.h, ops: head.ops, content: { header: true } });
    y += head.h + 30;
    const zones = [];
    for (const q of exam.questions) {
      const lay = R.layoutQuestion(board.ctx, { label: q.slot.label, points: q.points, statementMd: q.statementMd, subparts: q.subparts }, w);
      board.addFixedItem({ kind: "question", x: X, y, w, h: lay.h, ops: lay.ops, content: { questionId: q.id, label: q.slot.label, points: q.points } });
      y += lay.h + 12;
      const y1 = y + clamp(q.minutes * 22, 260, 900);
      zones.push({ questionId: q.id, y0: y, y1 });
      y = y1 + 40;
    }
    st.zones = zones;
    st.laidOut = true;
    board.ensureHeight(y + 120);
    markDirty();
  }

  // The answer zones, "More space" buttons and the submit button follow the zones' positions.
  function drawOverlay() {
    for (const n of nodes) n.remove();
    nodes = [];
    board.zones = st.zones;
    const w = Math.min(board.docWidth - 2 * X, 900);
    st.zones.forEach((z, i) => {
      if (st.attempt.status !== "in_progress") return;
      place(h("button", { type: "button", class: "btn small", onclick: () => {
        board.shiftBelow(z.y1, MORE_SPACE);
        z.y1 += MORE_SPACE;
        for (const later of st.zones.slice(i + 1)) {
          later.y0 += MORE_SPACE;
          later.y1 += MORE_SPACE;
        }
        markDirty();
        drawOverlay();
      } }, S.moreSpace), X + w - 110, z.y1 - 34);
    });
    const last = st.zones.at(-1);
    if (st.attempt.status === "in_progress" && last) {
      const empties = st.zones.filter((z) => !board.strokesInBand(z.y0, z.y1).length).length;
      const label = confirmEmpty && empties ? S.submitAnyway(empties) : S.submitExam;
      place(h("button", { type: "button", class: "btn primary", onclick: () => submit() }, label), X, last.y1 + 12);
      board.ensureHeight(last.y1 + 120);
    }
    if (st.attempt.status === "graded") showCards();
  }

  // Slices of at most SLICE_MAX px of height, each rendered as one image.
  function answerImages(zone) {
    const strokes = board.strokesInBand(zone.y0, zone.y1);
    if (!strokes.length) return [];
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
    return slices.map((sl) => R.renderInkCrop(sl, 1400).dataUrl);
  }

  async function submit() {
    const empties = st.zones.filter((z) => !board.strokesInBand(z.y0, z.y1).length).length;
    if (empties && !confirmEmpty) {
      confirmEmpty = true;
      drawOverlay();
      return;
    }
    confirmEmpty = false;
    try {
      await api(`/api/attempts/${st.attemptId}/submit`, { method: "POST", body: { answers: st.zones.map((z) => ({ questionId: z.questionId, inkImages: answerImages(z) })) } });
      st.attempt.status = "grading";
      clearInterval(timer);
      drawOverlay();
      watch();
    } catch (e) {
      showMessage(e.message, "error");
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
    st.attempt = data.attempt;
    st.answers = data.answers;
    if (data.attempt.status === "grading") {
      banner(S.grading(data.job?.done ?? 0, data.job?.total ?? 0));
      poll = setTimeout(watch, POLL_MS);
    } else if (data.attempt.status === "failed") {
      banner(S.gradingFailed, h("button", { type: "button", class: "btn small", onclick: async () => {
        await api(`/api/attempts/${st.attemptId}/retry`, { method: "POST" }).catch((e) => showMessage(e.message, "error"));
        watch();
      } }, S.retry));
    } else if (data.attempt.status === "graded") {
      banner(S.scoreBanner(data.attempt.score, data.attempt.maxScore), " ", h("a", { href: `#/a/${st.attemptId}` }, S.seeResults));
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
        h("strong", {}, `${a.awarded ?? 0} / ${a.points}`),
        a.feedback ? h("p", {}, a.feedback) : null,
        a.reading ? h("details", {}, h("summary", {}, S.readAs), h("pre", {}, a.reading)) : null,
        a.criteria?.length ? h("details", {}, h("summary", {}, S.criteria), h("ul", {}, a.criteria.map((c) => h("li", {}, `${c.part} ${c.criterion}: ${c.awarded}/${c.max}${c.comment ? ` — ${c.comment}` : ""}`)))) : null);
      place(card, X + w - 320, z.y0 + 8);
    }
  }

  function startTimer() {
    const end = st.attempt.startedAt + st.attempt.minutes * 60_000;
    const tick = () => {
      const left = end - Date.now();
      if (left <= 0) {
        banner(S.timeUp);
        clearInterval(timer);
      } else {
        const m = Math.floor(left / 60_000);
        const s = Math.floor((left % 60_000) / 1000);
        banner(S.timeLeft(`${m}:${String(s).padStart(2, "0")}`));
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
      st = { attemptId: doc.exam.attemptId, examId: doc.exam.examId, laidOut: doc.exam.laidOut, zones: doc.exam.zones || [], attempt: null, answers: [] };
      try {
        const data = await api(`/api/attempts/${st.attemptId}`);
        st.attempt = data.attempt;
        st.answers = data.answers;
        if (!st.laidOut) await layout();
        drawOverlay();
        if (st.attempt.status === "in_progress") {
          onLock(true);
          if (st.attempt.timed) startTimer();
        } else {
          watch();
        }
      } catch (e) {
        showMessage(e.message, "error");
      }
      return true;
    },
    leave: reset,
    // Extra top-level keys saved with the page document.
    getExtra() {
      return st ? { exam: { attemptId: st.attemptId, examId: st.examId, laidOut: st.laidOut, zones: st.zones } } : {};
    }
  };
}
