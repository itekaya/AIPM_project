// Exam Autopsy (#/a/<attemptId>): the results of a graded attempt. Hero score with an estimated EPFL 1-6 grade,
// per-topic bars, and one accordion per question with the submitted handwriting/photos next to the rubric
// criteria and the extracted mistakes (each one can become flashcards or be reworked with Prof Hoo).
// While grading it polls; when grading failed it offers Retry.
import { setError } from "./errors.js";
import { api, blobUrl } from "./api.js";
import { S } from "./strings.js";
import { h, ring, led, eyebrow, masteryTone, launchWhiteboard } from "./ui.js";
import { renderMarkdown } from "./markdown.js";

const L = () => S.lt.autopsy;

// Swiss grading scale estimate: 1 + 5 * share, rounded to the nearest quarter (clearly labelled as an estimate).
export function epflGrade(score, max) {
  if (!(max > 0)) return null;
  const g = 1 + 5 * Math.max(0, Math.min(1, score / max));
  return Math.round(g * 4) / 4;
}

export async function renderAttempt(root, attemptId, go) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let data;
  try {
    data = await api(`/api/attempts/${attemptId}`);
  } catch (e) {
    root.replaceChildren(h("div", { class: "view-inner" },
      h("p", { class: "view-error" }, e.message),
      h("a", { class: "btn", href: "#/" }, S.courses)));
    return;
  }
  // Ignore stale renders when the student navigated away while we were loading.
  if (!root.isConnected || location.hash !== `#/a/${attemptId}`) return;

  const { attempt, answers, byTopic } = data;
  const errorEl = h("p", { class: "view-error", hidden: true });
  const courseId = attempt.courseId;

  // ---- grading / failed states ----
  if (attempt.status === "grading" || attempt.status === "in_progress") {
    const done = answers.filter((a) => a.status === "graded" || a.status === "blank").length;
    root.replaceChildren(h("div", { class: "view-inner autopsy" },
      h("header", { class: "autopsy-head" },
        h("a", { class: "btn ghost small", href: `#/c/${courseId}/practice` }, "← ", S.lt.backToPractice),
        h("h1", {}, data.exam.title)),
      h("section", { class: "lt-card autopsy-grading" },
        led("cobalt", true),
        h("div", {},
          h("strong", {}, L().grading),
          h("p", { class: "muted" }, L().gradingDetail(done, answers.length))),
        h("div", { class: "progress-track" }, h("span", { style: `width:${answers.length ? Math.round((done / answers.length) * 100) : 5}%` })))));
    setTimeout(() => {
      if (location.hash === `#/a/${attemptId}`) renderAttempt(root, attemptId, go);
    }, 2000);
    return;
  }

  const retry = async (btn) => {
    btn.disabled = true;
    try {
      await api(`/api/attempts/${attemptId}/retry`, { method: "POST" });
      renderAttempt(root, attemptId, go);
    } catch (e) {
      btn.disabled = false;
      setError(errorEl, e);
    }
  };

  if (attempt.status === "failed") {
    const btn = h("button", { type: "button", class: "btn primary", onclick: () => retry(btn) }, S.retry);
    root.replaceChildren(h("div", { class: "view-inner autopsy" },
      h("header", { class: "autopsy-head" },
        h("a", { class: "btn ghost small", href: `#/c/${courseId}/practice` }, "← ", S.lt.backToPractice),
        h("h1", {}, data.exam.title)),
      h("section", { class: "lt-card autopsy-grading failed" }, led("vermilion"), h("div", {}, h("strong", {}, S.gradingFailed)), btn),
      errorEl));
    return;
  }

  // ---- graded ----
  const mastery = await api(`/api/courses/${courseId}/mastery`).catch(() => ({ topics: [] }));
  const weak = (mastery.topics || []).filter((t) => t.score < 0.6).slice(0, 5);

  const makeCards = async (btn) => {
    btn.disabled = true;
    try {
      await api(`/api/courses/${courseId}/cards/generate`, { method: "POST", body: { fromMistakes: true } });
      btn.textContent = S.cardsQueued;
    } catch (e) {
      btn.disabled = false;
      setError(errorEl, e);
    }
  };
  const practice = async (btn, topicId) => {
    btn.disabled = true;
    try {
      await api(`/api/courses/${courseId}/exams`, { method: "POST", body: { preset: "topic", topicId } });
      go(`#/c/${courseId}/practice`);
    } catch (e) {
      btn.disabled = false;
      setError(errorEl, e);
    }
  };
  const rework = (a, mistake) => launchWhiteboard({
    courseId,
    prompt: L().reworkPrompt(a.label, a.topicName, mistake?.description || a.feedback || ""),
    from: "autopsy",
    go: () => go(`#/c/${courseId}/notebooks`)
  });

  const score = attempt.score ?? 0;
  const max = attempt.maxScore ?? answers.reduce((s, a) => s + (a.points || 0), 0);
  const pct = max ? Math.round((score / max) * 100) : 0;
  const grade = epflGrade(score, max);
  const totalMistakes = answers.reduce((s, a) => s + (a.mistakes?.length || 0), 0);
  const cardsBtn = h("button", { type: "button", class: "btn primary instrument", onclick: () => makeCards(cardsBtn) },
    totalMistakes ? L().mistakesToCards(totalMistakes) : S.makeCardsMistakesFromAttempt);

  const hero = h("section", { class: "lt-card autopsy-hero" },
    ring({ pct, size: 128, stroke: 10, tone: masteryTone(pct / 100), label: `${pct}%`, sub: L().score }),
    h("div", { class: "autopsy-hero-body" },
      eyebrow(L().eyebrow),
      h("h1", {}, data.exam.title),
      h("div", { class: "autopsy-kpis" },
        h("div", { class: "kpi" }, h("span", { class: "kpi-num num" }, `${score}`, h("small", {}, ` / ${max}`)), h("span", { class: "kpi-label" }, L().points)),
        grade != null ? h("div", { class: `kpi grade-chip ${grade >= 4 ? "pass" : "fail"}` },
          h("span", { class: "kpi-num num" }, grade.toFixed(2)), h("span", { class: "kpi-label" }, L().gradeEstimate)) : null,
        h("div", { class: "kpi" }, h("span", { class: "kpi-num num" }, String(totalMistakes)), h("span", { class: "kpi-label" }, L().mistakes))),
      h("p", { class: "muted small" }, L().gradeNote),
      h("div", { class: "row-actions" },
        cardsBtn,
        attempt.pageId ? h("a", { class: "btn", href: `#/p/${attempt.pageId}` }, S.openExamPage) : null)));

  const topicBars = h("section", { class: "lt-card" },
    h("div", { class: "card-head" }, eyebrow(S.byTopic)),
    byTopic.length
      ? h("ul", { class: "bar-list" }, byTopic.map((t) => {
        const p = t.points ? Math.round((t.awarded / t.points) * 100) : 0;
        return h("li", {},
          h("span", { class: "bar-label" }, t.topicName),
          h("span", { class: `bar-track tone-${masteryTone(p / 100)}` }, h("span", { style: `width:${p}%` })),
          h("span", { class: "bar-num num" }, `${t.awarded}/${t.points}`));
      }))
      : h("p", { class: "muted" }, "—"));

  const questionCards = answers.map((a, i) => {
    const p = a.points ? Math.round(((a.awarded ?? 0) / a.points) * 100) : 0;
    const tone = a.status === "blank" ? "unassessed" : masteryTone(p / 100);
    const shots = (a.inkShas || []).map((sha) => h("a", { href: blobUrl(sha), target: "_blank", rel: "noopener" },
      h("img", { src: blobUrl(sha), alt: L().answerImage, loading: "lazy" })));
    const criteria = (a.criteria || []).map((c) => h("li", { class: `crit ${c.awarded >= c.max ? "full" : c.awarded > 0 ? "part" : "zero"}` },
      h("span", { class: "crit-part num" }, c.part || ""),
      h("span", { class: "crit-text" }, c.criterion, c.comment ? h("em", {}, c.comment) : null),
      h("span", { class: "crit-pts num" }, `${c.awarded}/${c.max}`)));
    const mistakes = (a.mistakes || []).map((m) => h("li", { class: "mistake" },
      h("span", {}, m.description, m.topic ? h("small", {}, ` · ${m.topic}`) : null),
      h("button", { type: "button", class: "btn small", onclick: () => rework(a, m) }, L().rework)));
    return h("details", { class: `lt-card autopsy-q tone-${tone}`, open: i === 0 || (a.mistakes?.length && i < 3) ? true : null },
      h("summary", {},
        h("span", { class: "q-label num" }, a.label || `Q${i + 1}`),
        h("span", { class: "q-topic" }, a.topicName),
        h("span", { class: `q-score num tone-${tone}` }, `${a.awarded ?? "–"} / ${a.points}`)),
      h("div", { class: "autopsy-split" },
        h("div", { class: "autopsy-left" },
          eyebrow(L().yourAnswer),
          shots.length ? h("div", { class: "ink-gallery" }, shots) : null,
          a.reading ? h("details", { class: "reading" }, h("summary", {}, S.readAs), h("div", { class: "md", html: renderMarkdown(a.reading) })) : null,
          !shots.length && !a.reading ? h("p", { class: "muted" }, L().noAnswer) : null),
        h("div", { class: "autopsy-right" },
          eyebrow(L().rubric),
          criteria.length ? h("ul", { class: "crit-list" }, criteria) : null,
          a.feedback ? h("div", { class: "feedback md", html: renderMarkdown(a.feedback) }) : null,
          mistakes.length ? h("div", {}, eyebrow(L().mistakes), h("ul", { class: "mistake-list" }, mistakes)) : null)));
  });

  root.replaceChildren(h("div", { class: "view-inner autopsy" },
    h("header", { class: "autopsy-head" },
      h("a", { class: "btn ghost small", href: `#/c/${courseId}/practice` }, "← ", S.lt.backToPractice)),
    hero,
    errorEl,
    h("div", { class: "autopsy-grid" },
      h("div", { class: "autopsy-main" }, eyebrow(S.byQuestion), questionCards),
      h("aside", { class: "autopsy-side" },
        topicBars,
        weak.length ? h("section", { class: "lt-card" },
          h("div", { class: "card-head" }, eyebrow(S.weakTopics)),
          h("ul", { class: "weak-list" }, weak.map((t) => {
            const b = h("button", { type: "button", class: "btn small", onclick: () => practice(b, t.topicId) }, S.practiceTopic);
            return h("li", {}, h("span", {}, t.topicName, h("small", { class: "num" }, ` ${Math.round(t.score * 100)}%`)), b);
          }))) : null))));
}
