// Course view "Exams" panel (profile, generator form, exam list) and the exam preview view (#/e/<id>).
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";

const POLL_MS = 2000;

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

const md = (src) => {
  const d = document.createElement("div");
  d.className = "md";
  d.innerHTML = renderMarkdown(src);   // renderMarkdown escapes its input
  return d;
};

export function renderExamsPanel(courseId) {
  const root = h("section", { class: "exams-panel" });
  const profileLine = h("p", { class: "view-note" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const list = h("ul", { class: "exam-list" });
  let timer = null;
  let topics = [];

  const showError = (e) => {
    setError(errorEl, e);
  };

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    try {
      const rawProfile = await api(`/api/courses/${courseId}/exam-profile?optional=1`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      const p = rawProfile?.profile ? rawProfile : null;
      profileLine.textContent = p ? S.profileLine(p.basis, p.profile) : S.noProfile;
      if (!topics.length) {
        topics = (await api(`/api/courses/${courseId}/map`).catch(() => ({ map: { topics: [] } }))).map.topics;
        topicSelect.replaceChildren(...topics.map((t) => h("option", { value: t.id }, t.name)));
      }
      const { exams } = await api(`/api/courses/${courseId}/exams`);
      const withAttempts = await Promise.all(exams.map(async (e) => ({ ...e, last: e.status === "ready" ? (await api(`/api/exams/${e.id}/attempts`).catch(() => ({ attempts: [] }))).attempts.find((a) => a.status === "graded") : null })));
      list.replaceChildren(...withAttempts.map(row));
      if (exams.some((e) => e.status === "generating")) timer = setTimeout(refresh, POLL_MS);
    } catch (e) {
      showError(e);
    }
  }

  function row(e) {
    const del = h("button", { type: "button", class: "icon-btn small", "aria-label": S.delete, onclick: async () => {
      if (!confirm(S.confirmDeleteExam(e.title))) return;
      try {
        await api(`/api/exams/${e.id}`, { method: "DELETE" });
        refresh();
      } catch (err) {
        showError(err);
      }
    } }, "×");
    const status = e.status === "generating"
      ? S.examGenerating(e.job?.done ?? 0, e.job?.total ?? 0)
      : e.status === "failed" ? S.examFailed : S.examSummary(e.questionCount, e.totalPoints, e.minutes);
    return h("li", { class: `exam-row ${e.status}` },
      e.status === "ready" ? h("a", { href: `#/e/${e.id}`, class: "exam-title" }, e.title) : h("span", { class: "exam-title" }, e.title),
      h("span", { class: "doc-status" }, status),
      e.last ? h("a", { href: `#/a/${e.last.id}`, class: "doc-status" }, S.attemptScore(e.last.score, e.last.maxScore)) : null, del);
  }

  const preset = h("select", { "aria-label": S.examPreset, onchange: () => { topicSelect.hidden = preset.value !== "topic"; } },
    h("option", { value: "full" }, S.presets.full), h("option", { value: "topic" }, S.presets.topic), h("option", { value: "quiz" }, S.presets.quiz));
  const topicSelect = h("select", { "aria-label": S.examTopic, hidden: true });
  const difficulty = h("select", { "aria-label": S.examDifficulty },
    h("option", { value: "easier" }, S.difficulties.easier), h("option", { value: "exam", selected: true }, S.difficulties.exam), h("option", { value: "harder" }, S.difficulties.harder));
  const minutes = h("input", { type: "number", min: "5", max: "300", placeholder: S.examMinutes, "aria-label": S.examMinutes });
  const generate = h("button", { type: "button", class: "btn primary", onclick: async () => {
    errorEl.hidden = true;
    try {
      await api(`/api/courses/${courseId}/exams`, { method: "POST", body: {
        preset: preset.value, topicId: preset.value === "topic" ? topicSelect.value : null, difficulty: difficulty.value, minutes: minutes.value ? Number(minutes.value) : null
      } });
      generator.hidden = true;
      refresh();
    } catch (e) {
      showError(e);
    }
  } }, S.generateExam);
  const refreshProfile = h("button", { type: "button", class: "btn small", onclick: async () => {
    try {
      await api(`/api/courses/${courseId}/exam-profile`, { method: "POST" });
      setTimeout(refresh, 1500);
    } catch (e) {
      showError(e);
    }
  } }, S.refreshProfile);

  // The generator is on demand: hidden until "New mock exam…" is pressed.
  const generator = h("div", { class: "generator", hidden: true },
    profileLine,
    h("div", { class: "exam-form" }, preset, topicSelect, difficulty, minutes, generate, refreshProfile));
  const toggleGenerator = h("button", { type: "button", class: "btn primary", onclick: () => { generator.hidden = !generator.hidden; } }, S.newExamBtn);

  root.append(
    h("div", { class: "panel-head" }, h("h2", {}, S.exams), toggleGenerator),
    generator,
    errorEl, list);
  setTimeout(refresh, 0);
  return root;
}

// "Take this exam": asks whether it is timed, then opens the exam page.
function takeButton(exam) {
  const slot = h("span", {});
  const start = async (timed) => {
    try {
      const { pageId } = await api(`/api/exams/${exam.id}/attempts`, { method: "POST", body: { timed } });
      location.hash = `#/p/${pageId}`;
    } catch (e) {
      slot.replaceChildren(h("span", { class: "view-error" }, e.message));
    }
  };
  const ask = () => slot.replaceChildren(S.timedQuestion, " ", h("button", { type: "button", class: "btn", onclick: () => start(true) }, S.timed), h("button", { type: "button", class: "btn", onclick: () => start(false) }, S.untimed));
  if (exam.status !== "ready") return slot;
  slot.append(h("button", { type: "button", class: "btn primary", onclick: ask }, S.takeExam));
  return slot;
}

// The exam preview view.
export async function renderExam(root, examId) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let withSolutions = false;
  async function draw() {
    let exam;
    try {
      ({ exam } = await api(`/api/exams/${examId}${withSolutions ? "?solutions=1" : ""}`));
    } catch (e) {
      root.replaceChildren(h("div", { class: "view-inner" }, h("p", { class: "view-error" }, e.message), h("a", { class: "btn", href: "#/" }, S.courses)));
      return;
    }
    const toggle = h("button", { type: "button", class: "btn", onclick: () => { withSolutions = !withSolutions; draw(); } }, withSolutions ? S.hideSolutions : S.showSolutions);
    const questions = exam.questions.map((q) => h("section", { class: "exam-question" },
      h("h2", {}, q.slot.label || `#${q.position}`, h("span", { class: "card-sub" }, ` ${S.points(q.points)} · ${q.topicName}`)),
      md(q.statementMd),
      h("ol", { class: "subparts" }, q.subparts.map((p) => h("li", {}, h("strong", {}, p.label), " ", h("span", { class: "card-sub" }, `(${S.points(p.points)})`), md(p.statementMd)))),
      withSolutions ? h("div", { class: "solution" },
        h("span", { class: `badge ${q.verification?.repaired ? "exercise" : "lecture"}` }, q.verification?.repaired ? S.repaired : S.verified),
        h("h3", {}, S.solution), md(q.solutionMd),
        h("h3", {}, S.finalAnswers), h("ul", {}, (q.finalAnswers || []).map((a) => h("li", {}, `${a.part} ${a.answer}`))),
        h("h3", {}, S.markingScheme), h("ul", {}, (q.markingScheme || []).map((m) => h("li", {}, `${m.part} ${m.criterion} (${S.points(m.points)})`)))) : null));
    root.replaceChildren(h("div", { class: "view-inner exam-view" },
      h("header", { class: "view-head" }, h("a", { class: "btn", href: `#/c/${exam.courseId}/practice` }, "← ", S.course), h("h1", {}, exam.title), toggle, takeButton(exam)),
      h("p", { class: "card-sub" }, S.examSummary(exam.questions.length, exam.totalPoints, exam.minutes)),
      exam.instructions ? h("p", { class: "exam-instructions" }, exam.instructions) : null,
      exam.notes?.length ? h("p", { class: "view-note" }, S.droppedNote(exam.notes.length)) : null,
      questions));
  }
  await draw();
}
