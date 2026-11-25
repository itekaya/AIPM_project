// Results view of a graded exam attempt (#/a/<attemptId>).
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";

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

export async function renderAttempt(root, attemptId, go) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let data;
  try {
    data = await api(`/api/attempts/${attemptId}`);
  } catch (e) {
    const makeCards = async (btn) => {
    try {
      btn.disabled = true;
      await api(`/api/courses/${attempt.courseId}/cards/generate`, { method: "POST", body: { fromMistakes: true } });
      btn.textContent = S.cardsQueued;
    } catch (e) {
      btn.disabled = false;
      setError(errorEl, e);
    }
  };
  const cardsBtn = h("button", { type: "button", class: "btn", onclick: () => makeCards(cardsBtn) }, S.makeCardsMistakesFromAttempt);

  root.replaceChildren(h("div", { class: "view-inner" }, h("p", { class: "view-error" }, e.message), h("a", { class: "btn", href: "#/" }, S.courses)));
    return;
  }
  const { attempt, answers, byTopic } = data;
  const mastery = await api(`/api/courses/${attempt.courseId}/mastery`).catch(() => ({ topics: [] }));
  const weak = mastery.topics.filter((t) => t.score < 0.6).slice(0, 5);
  const errorEl = h("p", { class: "view-error", hidden: true });

  const practice = async (topicId) => {
    try {
      await api(`/api/courses/${attempt.courseId}/exams`, { method: "POST", body: { preset: "topic", topicId } });
      go(`#/c/${attempt.courseId}/practice`);
    } catch (e) {
      setError(errorEl, e);
    }
  };

  root.replaceChildren(h("div", { class: "view-inner" },
    h("header", { class: "view-head" },
      h("a", { class: "btn", href: `#/c/${attempt.courseId}/practice` }, "← ", S.course),
      h("h1", {}, data.exam.title),
      attempt.pageId ? h("a", { class: "btn", href: `#/p/${attempt.pageId}` }, S.openExamPage) : null),
    attempt.status === "graded"
      ? h("p", { class: "score-line" }, S.scoreBanner(attempt.score, attempt.maxScore))
      : h("p", { class: "view-note" }, attempt.status === "failed" ? S.gradingFailed : S.grading(0, 0)),
    errorEl,
    attempt.status === "graded" ? cardsBtn : null,
    h("h2", {}, S.byQuestion),
    h("ul", { class: "result-list" }, answers.map((a) => h("li", {},
      h("strong", {}, `${a.label} · ${a.topicName}: `), `${a.awarded ?? "–"} / ${a.points}`,
      a.feedback ? h("p", { class: "card-sub" }, a.feedback) : null))),
    h("h2", {}, S.byTopic),
    h("ul", { class: "topic-bars" }, byTopic.map((t) => h("li", {},
      h("span", {}, t.topicName),
      h("span", { class: "weight" }, h("span", { class: "weight-bar", style: `width:${t.points ? Math.round((t.awarded / t.points) * 100) : 0}%` })),
      h("span", { class: "weight-pct" }, `${t.awarded}/${t.points}`)))),
    weak.length ? h("h2", {}, S.weakTopics) : null,
    weak.length ? h("ul", { class: "result-list" }, weak.map((t) => h("li", {},
      `${t.topicName} (${Math.round(t.score * 100)}%) `,
      h("button", { type: "button", class: "btn small", onclick: () => practice(t.topicId) }, S.practiceTopic)))) : null));
}
