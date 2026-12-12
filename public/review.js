// Flashcard review studio (review.html#c=<courseId>[&mode=train][&topicId=..][&origin=mistake][&from=study-plan]).
// Cards mode: a 3D flip card with FSRS telemetry (recall R, stability S), keycap ratings showing the next interval,
// and "Again" re-queues the card later in the same session.
// Audio Train: an obsidian "acoustic" studio with four states (speaking, listening, grading, verdict). The spoken
// feedback is AWAITED before the auto-advance countdown starts, listening tolerates thinking pauses (continuous
// recognition, 2.4 s silence) and has an explicit "Done speaking" (Space). Network errors are never graded "wrong".
import { api } from "./api.js";
import { ensureAccess } from "./access.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";
import { h, kbd, led, retrievability, segmented } from "./ui.js";

const root = document.getElementById("review");
const params = new URLSearchParams(location.hash.replace(/^#/, ""));
const courseId = params.get("c");
const train = params.get("mode") === "train";
const topicFilter = params.get("topicId");
const originFilter = params.get("origin");
const from = params.get("from");
const R = () => S.lt.review;

const md = (src, cls = "md") => h("div", { class: cls, html: renderMarkdown(src) });   // renderMarkdown escapes its input

export function formatInterval(ms) {
  const min = ms / 60000;
  if (min < 60) return `${Math.max(1, Math.round(min))} min`;
  const hours = min / 60;
  if (hours < 24) return `${Math.round(hours)} h`;
  const days = hours / 24;
  return days < 30 ? `${Math.round(days)} d` : days < 365 ? `${Math.round(days / 30)} mo` : `${(days / 365).toFixed(1)} y`;
}

const RATINGS = [[1, "rateAgain"], [2, "rateHard"], [3, "rateGood"], [4, "rateEasy"]];
const plain = (s) => String(s || "").replace(/\$\$?([^$]+)\$\$?/g, "$1").replace(/[\\{}]/g, " ").replace(/\s+/g, " ").trim();

// ---------- speech helpers (browser only) ----------

const synth = window.speechSynthesis;
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let speechRate = 1;

// Voices load asynchronously in Chrome; wait for them once (max 1.5 s).
const voicesReady = new Promise((resolve) => {
  if (!synth) return resolve();
  if (synth.getVoices().length) return resolve();
  const t = setTimeout(resolve, 1500);
  synth.addEventListener?.("voiceschanged", () => { clearTimeout(t); resolve(); }, { once: true });
});

function voiceFor(language) {
  const lang = language === "fr" ? "fr" : "en";
  return (synth?.getVoices() || []).find((v) => v.lang.toLowerCase().startsWith(lang)) || null;
}

// Resolves when the utterance has finished (or failed). A safety timeout scales with the text length so a
// browser that never fires "end" cannot hang the session, but a long feedback is never cut short.
async function speak(text, language) {
  await voicesReady;
  return new Promise((resolve) => {
    if (!synth || !text) return resolve();
    const u = new SpeechSynthesisUtterance(plain(text));
    u.lang = language === "fr" ? "fr-FR" : "en-US";
    u.rate = speechRate;
    const v = voiceFor(language);
    if (v) u.voice = v;
    const safety = setTimeout(resolve, 4000 + plain(text).length * 90 / speechRate);
    const done = () => { clearTimeout(safety); resolve(); };
    u.onend = done;
    u.onerror = done;
    synth.cancel();
    synth.speak(u);
  });
}

// Continuous listening: stops after 2.4 s of silence once something was said, on stop() ("Done speaking"),
// or after 45 s. Resolves with the transcript.
function listen(language, onText) {
  let rec;
  let finalText = "";
  let interim = "";
  let stopped = false;
  let silence = 0;
  const done = new Promise((resolve) => {
    rec = new Recognition();
    rec.lang = language === "fr" ? "fr-FR" : "en-US";
    rec.interimResults = true;
    rec.continuous = true;
    const finish = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(hardStop);
      clearTimeout(silence);
      resolve(`${finalText} ${interim}`.trim());
    };
    const stopRec = () => {
      try { rec.stop(); } catch { /* already stopped */ }
      setTimeout(finish, 700);
    };
    const hardStop = setTimeout(stopRec, 45000);
    rec.onresult = (e) => {
      interim = "";
      finalText = "";
      for (const r of e.results) {
        if (r.isFinal) finalText += ` ${r[0].transcript}`;
        else interim += ` ${r[0].transcript}`;
      }
      onText(`${finalText} ${interim}`.trim());
      clearTimeout(silence);
      silence = setTimeout(stopRec, 2400);
    };
    rec.onend = finish;
    rec.onerror = finish;
    try { rec.start(); } catch { finish(); }
  });
  return { done, stop: () => { try { rec.stop(); } catch { /* already stopped */ } setTimeout(() => !stopped && rec.onend?.(), 700); } };
}

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g).connect(ctx.destination);
    o.frequency.setValueAtTime(440, ctx.currentTime);
    o.frequency.setValueAtTime(660, ctx.currentTime + 0.09);
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.22);
    o.start();
    o.stop(ctx.currentTime + 0.24);
    setTimeout(() => ctx.close?.(), 400);
  } catch {
    // no audio context: silent
  }
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) wakeLock = await navigator.wakeLock.request("screen");
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {
    wakeLock = null;
  }
}

// ---------- session ----------

async function start() {
  if (!courseId) {
    root.replaceChildren(h("p", { class: "view-error" }, S.cardLoadFailed), h("a", { class: "btn", href: "index.html" }, S.backToCourse));
    return;
  }
  await ensureAccess();
  let q;
  try {
    q = await api(`/api/courses/${courseId}/cards/due`);
  } catch (e) {
    root.replaceChildren(h("p", { class: "view-error" }, e.message), h("a", { class: "btn", href: `index.html#/c/${courseId}/practice` }, S.backToCourse));
    return;
  }
  const backHref = from === "study-plan" ? `index.html#/c/${courseId}/study-plan` : `index.html#/c/${courseId}/practice`;
  const queue = q.cards.filter((c) => (!topicFilter || c.topicId === topicFilter) && (!originFilter || c.origin === originFilter));
  const total = queue.length;
  const state = { reviewed: 0, correct: 0, busy: false };

  const modeHash = (m) => {
    const p = new URLSearchParams(params);
    if (m === "train") p.set("mode", "train");
    else p.delete("mode");
    return `#${p.toString()}`;
  };
  const switcher = segmented(
    [{ value: "cards", label: R().cards }, { value: "train", label: R().train }],
    train ? "train" : "cards",
    (v) => { location.hash = modeHash(v); },
    { label: R().modeLabel, className: train ? "on-dark" : "" });

  const progressBar = h("span", { class: "rv-progress-fill" });
  const countEl = h("span", { class: "num rv-count" });
  const accEl = h("span", { class: "num rv-acc" });
  const header = h("header", { class: `review-head${train ? " dark" : ""}` },
    h("a", { class: "btn small ghost", href: backHref }, "← ", from === "study-plan" ? S.lt.backToStudyPlan : S.backToCourse),
    h("div", { class: "rv-title" }, h("strong", {}, q.course.title), topicFilter || originFilter ? h("span", { class: "chip" }, originFilter === "mistake" ? R().mistakesOnly : R().topicOnly) : null),
    switcher,
    h("div", { class: "rv-meta" }, countEl, accEl));
  const progress = h("div", { class: "rv-progress" }, progressBar);
  const body = h("div", { class: `review-stage${train ? " train" : ""}` });
  root.replaceChildren(header, progress, body);
  document.body.classList.toggle("train-mode", train);

  const updateCount = () => {
    const pos = Math.min(total, state.reviewed + 1);
    countEl.textContent = total ? R().position(pos, total) : "";
    accEl.textContent = state.reviewed ? R().accuracy(Math.round((state.correct / state.reviewed) * 100)) : "";
    progressBar.style.width = `${total ? Math.round((state.reviewed / Math.max(total, queue.length + state.reviewed)) * 100) : 0}%`;
  };
  updateCount();

  const finishScreen = async () => {
    keepAwake(false);
    let nextLine = "";
    try {
      const all = await api(`/api/courses/${courseId}/cards`);
      const next = all.cards.filter((c) => !c.suspended && c.dueAt).sort((a, b) => a.dueAt - b.dueAt)[0];
      if (next) nextLine = S.nextDue(next.dueAt <= Date.now() ? "soon" : `in ${formatInterval(next.dueAt - Date.now())}`);
    } catch { /* optional line */ }
    window.__reviewKey = null;
    body.replaceChildren(h("div", { class: "rv-done lt-card" },
      h("h2", {}, state.reviewed ? S.doneToday : S.nothingDue),
      state.reviewed ? h("p", {}, S.doneTodayDetail(state.reviewed)) : null,
      nextLine ? h("p", { class: "muted" }, nextLine) : null,
      h("a", { class: "btn primary instrument", href: backHref }, from === "study-plan" ? S.lt.backToStudyPlan : S.backToCourse)));
  };

  const rate = async (card, rating, extra = {}) => {
    if (state.busy) return false;
    state.busy = true;
    let updated = null;
    try {
      ({ card: updated } = await api(`/api/cards/${card.id}/review`, { method: "POST", body: { rating, mode: train ? "train" : "cards", ...extra } }));
    } catch (e) {
      state.busy = false;
      body.prepend(h("p", { class: "view-error" }, e.message));
      return false;
    }
    state.busy = false;
    state.reviewed++;
    if (rating >= 3) state.correct++;
    queue.shift();
    // "Again" comes back a few cards later in this session.
    if (rating === 1 && updated) queue.splice(Math.min(3, queue.length), 0, updated);
    if (updated && card.stability > 0 && updated.stability > 0) growthToast(card.stability, updated.stability);
    updateCount();
    next();
    return true;
  };

  function growthToast(before, after) {
    const t = h("div", { class: "growth-toast" }, R().stability(before.toFixed(1), after.toFixed(1)));
    document.body.append(t);
    setTimeout(() => t.remove(), 2400);
  }

  async function next() {
    if (!queue.length) return finishScreen();
    const card = queue[0];
    if (train && synth) return trainCard(card);
    return showCard(card);
  }

  // ----- card mode: 3D flip -----
  function memoryPill(card) {
    if (!(card.stability > 0) || !card.lastReviewAt) return h("span", { class: "mem-pill new" }, R().newCard);
    const r = retrievability(card.stability, (Date.now() - card.lastReviewAt) / 86400000);
    return h("span", { class: "mem-pill" }, h("span", { class: "num" }, `R ${Math.round(r * 100)}%`), h("span", { class: "num" }, `S ${card.stability.toFixed(1)}d`));
  }
  function cardMeta(card) {
    return h("div", { class: "fc-meta" },
      card.topicName ? h("span", { class: "chip" }, card.topicName) : null,
      card.origin === "mistake" ? h("span", { class: "chip warn" }, R().mistake) : null,
      card.lapses >= 3 ? h("span", { class: "chip danger" }, R().leech) : null,
      memoryPill(card));
  }

  function showCard(card) {
    let outcomes = null;
    const buttons = h("div", { class: "rate-row keys" });
    const paintButtons = () => {
      buttons.replaceChildren(...RATINGS.map(([r, key]) => h("button", {
        type: "button", class: `rate-key-btn r${r}`, "data-rating": r, disabled: flipped ? null : true,
        onclick: () => rate(card, r)
      }, h("kbd", {}, String(r)), h("span", { class: "rk-label" }, S[key]), h("small", { class: "num" }, outcomes ? formatInterval(outcomes[r - 1].intervalMs) : "·"))));
    };
    api(`/api/cards/${card.id}/review?preview=1`, { method: "POST", body: {} }).then((r) => { outcomes = r.outcomes; paintButtons(); }).catch(() => {});
    let flipped = false;
    const inner = h("div", { class: "fc-inner" },
      h("div", { class: "fc-face fc-front-face" }, cardMeta(card), md(card.front, "md question"), h("div", { class: "fc-hint" }, kbd("Space"), " ", S.showAnswer)),
      h("div", { class: "fc-face fc-back-face" }, cardMeta(card), md(card.back, "md answer")));
    const flip = () => {
      if (flipped) return;
      flipped = true;
      scene.classList.add("flipped");
      paintButtons();
    };
    const scene = h("div", { class: "fc-scene", onclick: flip, role: "button", tabindex: "0", "aria-label": S.showAnswer }, inner);
    paintButtons();
    body.replaceChildren(scene, buttons);
    window.__reviewKey = (e) => {
      if (e.code === "Space" && !flipped) { e.preventDefault(); flip(); }
      else if (flipped && ["1", "2", "3", "4"].includes(e.key)) rate(card, Number(e.key));
    };
  }

  // ----- Audio Train: obsidian acoustic studio -----
  function orb() {
    return h("div", { class: "orb", "data-state": "idle" },
      h("span", { class: "orb-ring r1" }), h("span", { class: "orb-ring r2" }), h("span", { class: "orb-ring r3" }),
      h("span", { class: "orb-core" }));
  }

  async function trainCard(card) {
    keepAwake(true);
    window.__reviewKey = null;
    const o = orb();
    const phase = h("p", { class: "orb-phase num" });
    const transcript = h("p", { class: "train-transcript" });
    const controls = h("div", { class: "train-controls" });
    const verdictBox = h("div", { class: "train-verdict" });
    const speedSel = h("div", { class: "speed" }, [0.9, 1, 1.25].map((r) => h("button", {
      type: "button", class: `chip${r === speechRate ? " on" : ""}`,
      onclick: (e) => { speechRate = r; for (const b of e.target.parentElement.children) b.classList.toggle("on", b === e.target); }
    }, `${r}×`)));
    body.replaceChildren(h("div", { class: "train-studio" },
      h("div", { class: "train-top" }, card.topicName ? h("span", { class: "chip on-dark" }, card.topicName) : null, speedSel),
      o, phase, md(card.front, "md question train-q"), transcript, verdictBox, controls));
    const setState = (s, text) => { o.dataset.state = s; phase.textContent = text; };

    const ask = async () => {
      setState("speaking", R().speaking);
      controls.replaceChildren();
      await speak(card.spoken || card.front, card.language);
    };
    await ask();

    let answer = "";
    if (Recognition) {
      chime();
      setState("listening", R().listening);
      const l = listen(card.language, (t) => { transcript.textContent = t; });
      let skipped = false;
      const doneBtn = h("button", { type: "button", class: "btn primary instrument", onclick: () => l.stop() }, R().doneSpeaking, " ", kbd("Space"));
      controls.replaceChildren(doneBtn,
        h("button", { type: "button", class: "btn ghost on-dark", onclick: () => { skipped = true; l.stop(); } }, S.trainSkip));
      window.__reviewKey = (e) => { if (e.code === "Space") { e.preventDefault(); l.stop(); } };
      answer = await l.done;
      window.__reviewKey = null;
      if (skipped) answer = "";
    } else {
      setState("listening", S.trainNoSpeech);
      answer = await typedAnswer(controls);
    }
    controls.replaceChildren();
    transcript.textContent = answer ? `${S.trainYouSaid}: ${answer}` : "";

    // Grading: a network error offers Retry / rate yourself, never a silent "wrong".
    let graded = null;
    while (!graded) {
      setState("grading", S.trainGrading);
      try {
        graded = await api("/api/train/grade", { method: "POST", body: { cardId: card.id, answer } });
      } catch (e) {
        setState("idle", e.message);
        const choice = await new Promise((resolve) => controls.replaceChildren(
          h("button", { type: "button", class: "btn primary instrument", onclick: () => resolve("retry") }, S.retry),
          h("button", { type: "button", class: "btn ghost on-dark", onclick: () => resolve("self") }, R().rateMyself)));
        controls.replaceChildren();
        if (choice === "self") graded = { verdict: "self", rating: 0, feedback: "" };
      }
    }

    const tone = graded.verdict === "correct" ? "emerald" : graded.verdict === "partial" ? "ochre" : graded.verdict === "self" ? "slate" : "vermilion";
    setState(`verdict-${tone}`, R().verdict[graded.verdict] || graded.verdict);
    verdictBox.replaceChildren(md(card.back, "md answer"), graded.feedback ? h("p", { class: `verdict ${graded.verdict}` }, led(tone), " ", graded.feedback) : null);
    // Prof Hoo finishes speaking BEFORE the countdown starts.
    if (graded.feedback) await speak(graded.feedback, card.language);
    await overrideThenRate(card, graded.rating, answer, controls);
  }

  function typedAnswer(controls) {
    return new Promise((resolve) => {
      const input = h("input", { type: "text", class: "train-input", placeholder: S.trainTypePlaceholder });
      const go = () => resolve(input.value.trim());
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      controls.replaceChildren(input, h("button", { type: "button", class: "btn primary instrument", onclick: go }, S.trainSubmit),
        h("button", { type: "button", class: "btn ghost on-dark", onclick: () => resolve("") }, S.trainSkip));
      input.focus();
    });
  }

  // The graded rating is applied after a visible 3 s countdown unless the student pauses or picks another one.
  function overrideThenRate(card, rating, answer, controls) {
    return new Promise((resolve) => {
      let timer = 0;
      let paused = rating === 0;   // "rate myself" waits for a tap
      const fill = h("span", { class: "countdown-fill" });
      const bar = h("div", { class: "countdown" }, fill);
      const goWith = async (r) => {
        clearTimeout(timer);
        row.querySelectorAll("button").forEach((b) => (b.disabled = true));
        await rate(card, r, { answer });
        resolve();
      };
      const row = h("div", { class: "rate-row keys on-dark" }, ...RATINGS.map(([r, key]) => h("button", {
        type: "button", class: `rate-key-btn r${r}${r === rating ? " chosen" : ""}`, onclick: () => goWith(r)
      }, h("kbd", {}, String(r)), h("span", { class: "rk-label" }, S[key]))));
      const pauseBtn = h("button", { type: "button", class: "btn small ghost on-dark", onclick: () => togglePause() }, R().pause);
      const replayBtn = h("button", { type: "button", class: "btn small ghost on-dark", onclick: async () => { togglePause(true); await speak(card.back, card.language); } }, R().replay);
      const startCountdown = () => {
        fill.style.transition = "none";
        fill.style.width = "0%";
        void fill.offsetWidth;
        fill.style.transition = "width 3s linear";
        fill.style.width = "100%";
        timer = setTimeout(() => goWith(rating), 3000);
      };
      function togglePause(force) {
        paused = force ?? !paused;
        pauseBtn.textContent = paused ? R().resume : R().pause;
        if (paused) {
          clearTimeout(timer);
          fill.style.transition = "none";
          fill.style.width = "0%";
        } else if (rating > 0) startCountdown();
      }
      controls.replaceChildren(h("p", { class: "muted small" }, S.trainRatingHint), row, h("div", { class: "countdown-row" }, bar, pauseBtn, replayBtn));
      window.__reviewKey = (e) => {
        if (["1", "2", "3", "4"].includes(e.key)) goWith(Number(e.key));
        else if (e.code === "Space") { e.preventDefault(); togglePause(); }
      };
      if (!paused) startCountdown();
      else pauseBtn.hidden = true;
    });
  }

  if (train) {
    if (!synth) body.prepend(h("p", { class: "view-note" }, S.trainNoSpeech));
    // speech needs a user gesture before it may start
    const goBtn = h("button", { type: "button", class: "btn primary instrument big", onclick: () => { next(); } }, S.trainStart);
    if (queue.length) body.replaceChildren(h("div", { class: "train-studio intro" }, orb(), h("p", { class: "orb-phase" }, R().trainIntro), goBtn));
    else finishScreen();
  } else {
    next();
  }
}

document.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  window.__reviewKey?.(e);
});
document.addEventListener("visibilitychange", () => { if (document.hidden) keepAwake(false); });
window.addEventListener("hashchange", () => location.reload());
start();
