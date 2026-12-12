// Flashcard review page: card mode (show answer, rate with the next interval) and train mode (spoken question, spoken answer).
import { api } from "./api.js";
import { ensureAccess } from "./access.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";

const root = document.getElementById("review");
const params = new URLSearchParams(location.hash.replace(/^#/, ""));
const courseId = params.get("c");
const train = params.get("mode") === "train";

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

const md = (src, cls = "md") => {
  const d = h("div", { class: cls });
  d.innerHTML = renderMarkdown(src);   // renderMarkdown escapes its input
  return d;
};

export function formatInterval(ms) {
  const min = ms / 60000;
  if (min < 60) return `${Math.max(1, Math.round(min))} min`;
  const hours = min / 60;
  if (hours < 24) return `${Math.round(hours)} h`;
  const days = hours / 24;
  return days < 30 ? `${Math.round(days)} d` : days < 365 ? `${Math.round(days / 30)} mo` : `${(days / 365).toFixed(1)} y`;
}

const RATINGS = [[1, "rateAgain"], [2, "rateHard"], [3, "rateGood"], [4, "rateEasy"]];

// ---------- speech helpers (browser only) ----------

const synth = window.speechSynthesis;
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

function voiceFor(language) {
  const lang = language === "fr" ? "fr" : "en";
  return (synth?.getVoices() || []).find((v) => v.lang.toLowerCase().startsWith(lang)) || null;
}

function speak(text, language) {
  return new Promise((resolve) => {
    if (!synth || !text) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = language === "fr" ? "fr-FR" : "en-US";
    const v = voiceFor(language);
    if (v) u.voice = v;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    synth.cancel();
    synth.speak(u);
  });
}

// Listens until speech ends, "Done" is pressed (stop()) or 20 s pass. Resolves with the transcript.
function listen(language, onText) {
  let rec;
  let text = "";
  let stopped = false;
  const done = new Promise((resolve) => {
    rec = new Recognition();
    rec.lang = language === "fr" ? "fr-FR" : "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    const finish = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      resolve(text.trim());
    };
    const timer = setTimeout(() => {
      try { rec.stop(); } catch { /* already stopped */ }
      setTimeout(finish, 600);
    }, 20000);
    rec.onresult = (e) => {
      text = [...e.results].map((r) => r[0].transcript).join(" ");
      onText(text);
    };
    rec.onspeechend = () => { try { rec.stop(); } catch { /* already stopped */ } };
    rec.onend = finish;
    rec.onerror = finish;
    try { rec.start(); } catch { finish(); }
  });
  return { done, stop: () => { try { rec.stop(); } catch { /* already stopped */ } } };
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
  const queue = [...q.cards];
  const counts = { due: q.due, fresh: q.newAvailable };
  const state = { reviewed: 0 };
  const header = h("header", { class: "review-head" },
    h("a", { class: "btn small", href: `index.html#/c/${courseId}/practice` }, "← ", S.backToCourse),
    h("strong", {}, q.course.title),
    h("span", { class: "review-count" }, S.dueLine(counts.due, counts.fresh)));
  const body = h("div", { class: "review-card" });
  root.replaceChildren(header, body);

  const updateCount = () => {
    header.querySelector(".review-count").textContent = S.dueLine(Math.max(0, counts.due), Math.max(0, counts.fresh));
  };

  const finishScreen = async () => {
    let nextLine = "";
    try {
      const all = await api(`/api/courses/${courseId}/cards`);
      const next = all.cards.filter((c) => !c.suspended && c.dueAt).sort((a, b) => a.dueAt - b.dueAt)[0];
      if (next) nextLine = S.nextDue(next.dueAt <= Date.now() ? "soon" : `in ${formatInterval(next.dueAt - Date.now())}`);
    } catch { /* optional line */ }
    body.replaceChildren(...[
      h("h2", {}, state.reviewed ? S.doneToday : S.nothingDue),
      state.reviewed ? h("p", {}, S.doneTodayDetail(state.reviewed)) : null,
      nextLine ? h("p", { class: "card-sub" }, nextLine) : null,
      h("a", { class: "btn primary", href: `index.html#/c/${courseId}/practice` }, S.backToCourse)
    ].filter(Boolean));
  };

  const advance = (card, wasNew) => {
    state.reviewed++;
    if (wasNew) counts.fresh--;
    else counts.due--;
    updateCount();
    queue.shift();
    next();
  };

  const rate = async (card, rating, extra = {}) => {
    try {
      await api(`/api/cards/${card.id}/review`, { method: "POST", body: { rating, mode: train ? "train" : "cards", ...extra } });
    } catch (e) {
      body.prepend(h("p", { class: "view-error" }, e.message));
      return false;
    }
    advance(card, card.state === "new");
    return true;
  };

  async function next() {
    if (!queue.length) return finishScreen();
    const card = queue[0];
    if (train && synth) return trainCard(card);
    return showCard(card);
  }

  // ----- card mode -----
  async function showCard(card, typed) {
    let outcomes = null;
    api(`/api/cards/${card.id}/review?preview=1`, { method: "POST", body: {} }).then((r) => { outcomes = r.outcomes; paintButtons(); }).catch(() => {});
    const buttons = h("div", { class: "rate-row", hidden: true });
    const paintButtons = () => {
      buttons.replaceChildren(...RATINGS.map(([r, key]) => h("button", { type: "button", class: `btn rate r${r}`, "data-rating": r, onclick: () => rate(card, r, typed ? { answer: typed } : {}) },
        h("span", { class: "rate-key", "aria-hidden": "true" }, String(r)),
        h("span", {}, S[key]), h("small", {}, outcomes ? formatInterval(outcomes[r - 1].intervalMs) : ""))));
    };
    paintButtons();
    const back = h("div", { class: "fc-back", hidden: true }, md(card.back, "md answer"));
    const reveal = () => {
      back.hidden = false;
      buttons.hidden = false;
      showBtn.hidden = true;
    };
    const showBtn = h("button", { type: "button", class: "btn primary show-answer", onclick: reveal }, S.showAnswer);
    body.replaceChildren(
      h("div", { class: "fc-topic" }, card.topicName || ""),
      h("div", { class: "fc-front", onclick: reveal }, md(card.front, "md question")), back, showBtn, buttons);
    window.__reviewKey = (e) => {
      if (e.code === "Space" && !showBtn.hidden) { e.preventDefault(); reveal(); }
      else if (!buttons.hidden && ["1", "2", "3", "4"].includes(e.key)) rate(card, Number(e.key));
    };
  }

  // ----- train mode -----
  async function trainCard(card) {
    const front = md(card.front, "md question");
    const transcript = h("p", { class: "train-transcript" });
    const status = h("p", { class: "view-note" }, "");
    const controls = h("div", { class: "rate-row" });
    body.replaceChildren(h("div", { class: "fc-topic" }, card.topicName || ""), h("div", { class: "fc-front" }, front), status, transcript, controls);
    window.__reviewKey = null;

    await speak(card.source?.spoken || card.front, card.language);
    let answer = "";
    let skipped = false;
    if (Recognition) {
      status.textContent = S.trainListening;
      const l = listen(card.language, (t) => { transcript.textContent = t; });
      controls.replaceChildren(
        h("button", { type: "button", class: "btn primary", onclick: () => l.stop() }, S.trainDone),
        h("button", { type: "button", class: "btn", onclick: () => { l.stop(); skipped = true; } }, S.trainSkip));
      answer = await l.done;
      if (skipped) answer = "";
    } else {
      status.textContent = "";
      answer = await typedAnswer(controls, status);
    }
    controls.replaceChildren();
    status.textContent = S.trainGrading;
    let graded;
    try {
      graded = await api("/api/train/grade", { method: "POST", body: { cardId: card.id, answer } });
    } catch {
      graded = { verdict: "wrong", rating: 1, feedback: card.back };
    }
    status.textContent = "";
    transcript.textContent = answer ? `${S.trainYouSaid}: ${answer}` : "";
    body.append(md(card.back, "md answer"), h("p", { class: `verdict ${graded.verdict}` }, graded.feedback));
    speak(graded.feedback, card.language);
    await overrideThenRate(card, graded.rating, answer);
  }

  function typedAnswer(controls, status) {
    return new Promise((resolve) => {
      status.textContent = S.trainNoSpeech;
      const input = h("input", { type: "text", class: "train-input", placeholder: S.trainTypePlaceholder });
      const go = () => resolve(input.value.trim());
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      controls.replaceChildren(input, h("button", { type: "button", class: "btn primary", onclick: go }, S.trainSubmit),
        h("button", { type: "button", class: "btn", onclick: () => resolve("") }, S.trainSkip));
      input.focus();
    });
  }

  // The graded rating is applied after 3 s unless the student taps another one.
  function overrideThenRate(card, rating, answer) {
    return new Promise((resolve) => {
      let chosen = rating;
      let timer = setTimeout(go, 3000);
      const row = h("div", { class: "rate-row" }, ...RATINGS.map(([r, key]) => h("button", {
        type: "button", class: `btn rate r${r}${r === rating ? " chosen" : ""}`, onclick: () => { chosen = r; clearTimeout(timer); go(); }
      }, S[key])));
      body.append(h("p", { class: "card-sub" }, S.trainRatingHint), row);
      async function go() {
        row.querySelectorAll("button").forEach((b) => (b.disabled = true));
        await rate(card, chosen, { answer });
        resolve();
      }
    });
  }

  if (train) {
    if (!synth) {
      root.prepend(h("p", { class: "view-note" }, S.trainNoSpeech));
    }
    // speech needs a user gesture before it may start
    const go = h("button", { type: "button", class: "btn primary big", onclick: () => { next(); } }, S.trainStart);
    if (queue.length) body.replaceChildren(go);
    else finishScreen();
  } else {
    next();
  }
}

document.addEventListener("keydown", (e) => window.__reviewKey?.(e));
window.addEventListener("hashchange", () => location.reload());
start();
