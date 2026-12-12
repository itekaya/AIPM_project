// Unified Practice Studio — Mock Exams panel (EPFL Exam DNA card, 3-Solver Verification Proof badge,
// warm-neutral generator drawer, Resume In-Progress Exam banner) and Exam Preview view (#/e/<id>).
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";
import { h, eyebrow, led, flash } from "./ui.js";
import { bus } from "./deskBus.js";

function openExamCanvas(pageId) {
  bus.emit("surface", { name: "canvas", source: "exam" });
  location.hash = `#/p/${pageId}`;
}

const POLL_MS = 2000;

const TYPE_META = {
  computation: { label: "Computation", color: "#2546a6" },
  proof: { label: "Proof", color: "#5b4bb7" },
  conceptual: { label: "Conceptual", color: "#2a7b5b" },
  application: { label: "Application", color: "#b36b12" },
  multiple_choice: { label: "MCQ", color: "#0d9488" },
  other: { label: "Other", color: "#8c8a84" }
};

const BASIS_LABEL = {
  past_exams: "Calibrated from past exams",
  exercises: "Calibrated from exercises",
  default: "Standard EPFL blueprint"
};

const md = (src) => h("div", { class: "md", html: renderMarkdown(src) });

function renderExamDna(rawProfile, onRefresh) {
  if (!rawProfile?.profile) {
    return h("div", { class: "exam-dna empty" },
      h("div", { class: "exam-dna-head" },
        eyebrow("EPFL EXAM DNA"),
        h("button", { type: "button", class: "btn small", onclick: onRefresh }, S.refreshProfile)),
      h("p", { class: "card-sub" }, S.noProfile));
  }
  const p = rawProfile.profile;
  const basis = rawProfile.basis || p.basis || "default";
  const mixEntries = Object.entries(p.typeMix || {})
    .map(([k, v]) => [k, Math.max(0, Number(v) || 0)])
    .filter(([, v]) => v > 0.01)
    .sort((a, b) => b[1] - a[1]);
  const mixTotal = mixEntries.reduce((s, [, v]) => s + v, 0) || 1;
  const structure = Array.isArray(p.structure) ? p.structure : [];

  return h("div", { class: "exam-dna lt-card" },
    h("div", { class: "exam-dna-head" },
      h("div", { class: "exam-dna-title" },
        eyebrow("EPFL EXAM DNA"),
        h("span", { class: "exam-dna-basis" }, BASIS_LABEL[basis] || BASIS_LABEL.default)),
      h("button", { type: "button", class: "btn small ghost", onclick: onRefresh }, S.refreshProfile)),

    // Key DNA telemetry pills (duration, points, question range, allowed material)
    h("div", { class: "exam-dna-pills" },
      h("span", { class: "exam-dna-pill mono" }, `${p.durationMinutes} min`),
      h("span", { class: "exam-dna-pill mono" }, `${p.totalPoints} pts`),
      p.questionCount ? h("span", { class: "exam-dna-pill mono" }, `${p.questionCount.min}–${p.questionCount.max} exercises`) : null,
      h("span", { class: "exam-dna-pill mono" }, String(p.language || "fr").toUpperCase()),
      h("span", { class: `exam-dna-pill material${p.allowedMaterial ? "" : " closed"}` },
        led(p.allowedMaterial ? "cobalt" : "slate"),
        p.allowedMaterial ? `Allowed: ${p.allowedMaterial}` : "Closed book")),

    // Stacked proportional typeMix bar + pills
    mixEntries.length ? h("div", { class: "exam-dna-mix" },
      h("div", { class: "exam-mix-bar", "aria-label": "Question type mix" },
        mixEntries.map(([k, v]) => h("span", {
          class: `exam-mix-seg type-${k}`,
          style: `width:${Math.max(4, Math.round((v / mixTotal) * 100))}%;background:${TYPE_META[k]?.color || TYPE_META.other.color}`,
          title: `${TYPE_META[k]?.label || k}: ${Math.round((v / mixTotal) * 100)}%`
        }))),
      h("div", { class: "exam-mix-pills" },
        mixEntries.map(([k, v]) => h("span", { class: "exam-mix-pill" },
          h("i", { class: "exam-mix-dot", style: `background:${TYPE_META[k]?.color || TYPE_META.other.color}` }),
          `${TYPE_META[k]?.label || k} `,
          h("strong", { class: "mono" }, `${Math.round((v / mixTotal) * 100)}%`))))) : null,

    // Ordered structure blueprint chips (when available)
    structure.length ? h("div", { class: "exam-dna-structure" },
      eyebrow("TYPICAL STRUCTURE"),
      h("div", { class: "exam-struct-pills" },
        structure.slice(0, 6).map((s) => h("span", { class: "exam-struct-pill" },
          h("strong", {}, s.label),
          h("span", { class: "mono" }, ` ${s.points}pt · ${s.minutes}m`),
          s.type ? h("span", { class: "exam-struct-type" }, ` · ${TYPE_META[s.type]?.label || s.type}`) : null)))) : null);
}

export function renderExamsPanel(courseId) {
  const root = h("section", { class: "exams-panel lt-card" });
  const dnaSlot = h("div", { class: "exam-dna-slot" });
  const resumeSlot = h("div", { class: "exam-resume-slot", hidden: true });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const list = h("ul", { class: "exam-list" });
  let timer = null;
  let topics = [];
  let generatingReq = false;

  const showError = (e) => setError(errorEl, e);

  async function triggerRefreshProfile(ev) {
    const btn = ev?.currentTarget;
    if (btn) btn.disabled = true;
    try {
      await api(`/api/courses/${courseId}/exam-profile`, { method: "POST" });
      flash("Refreshing EPFL Exam DNA profile…");
      setTimeout(refresh, 1500);
    } catch (e) {
      showError(e);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    try {
      const rawProfile = await api(`/api/courses/${courseId}/exam-profile?optional=1`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      dnaSlot.replaceChildren(renderExamDna(rawProfile?.profile ? rawProfile : null, triggerRefreshProfile));

      if (!topics.length) {
        topics = (await api(`/api/courses/${courseId}/map`).catch(() => ({ map: { topics: [] } }))).map.topics || [];
        topicSelect.replaceChildren(...topics.map((t) => h("option", { value: t.id }, t.name)));
      }
      const { exams } = await api(`/api/courses/${courseId}/exams`);
      const withAttempts = await Promise.all((exams || []).map(async (e) => {
        if (e.status !== "ready") return { ...e, last: null, inProgress: null };
        const { attempts } = await api(`/api/exams/${e.id}/attempts`).catch(() => ({ attempts: [] }));
        const last = (attempts || []).find((a) => a.status === "graded") || null;
        const inProgress = (attempts || []).find((a) => a.status === "in_progress") || null;
        return { ...e, last, inProgress };
      }));

      // Top resume banner if any mock exam attempt is currently in progress
      const activeAttempt = withAttempts.find((e) => e.inProgress?.pageId);
      resumeSlot.hidden = !activeAttempt;
      if (activeAttempt) {
        resumeSlot.replaceChildren(
          h("div", { class: "exam-resume-banner" },
            h("span", { class: "exam-resume-copy" }, led("cobalt", true), h("strong", {}, activeAttempt.title), " — attempt in progress"),
            h("a", {
              class: "btn small primary",
              href: `#/p/${activeAttempt.inProgress.pageId}`,
              onclick: (ev) => {
                ev.preventDefault();
                openExamCanvas(activeAttempt.inProgress.pageId);
              }
            }, "Resume exam →")));
      }

      if (!withAttempts.length) {
        list.replaceChildren(h("li", { class: "exam-empty card-sub" }, "No mock exams yet. Click New mock exam to generate a 3× solver-verified paper."));
      } else {
        list.replaceChildren(...withAttempts.map(row));
      }

      if ((exams || []).some((e) => e.status === "generating")) timer = setTimeout(refresh, POLL_MS);
    } catch (e) {
      showError(e);
    }
  }

  function row(e) {
    const delWrap = h("span", { class: "exam-del-wrap" });
    const renderDel = () => {
      delWrap.replaceChildren(h("button", {
        type: "button",
        class: "icon-btn small",
        "aria-label": S.delete,
        onclick: () => {
          delWrap.replaceChildren(
            h("span", { class: "confirm" },
              h("button", {
                type: "button", class: "btn small danger", onclick: async () => {
                  try {
                    await api(`/api/exams/${e.id}`, { method: "DELETE" });
                    refresh();
                  } catch (err) {
                    showError(err);
                  }
                }
              }, S.delete),
              h("button", { type: "button", class: "btn small", onclick: renderDel }, S.cancel)));
        }
      }, "×"));
    };
    renderDel();

    const status = e.status === "generating"
      ? S.examGenerating(e.job?.done ?? 0, e.job?.total ?? 0)
      : e.status === "failed" ? S.examFailed : S.examSummary(e.questionCount, e.totalPoints, e.minutes);

    const takeWrap = h("span", { class: "exam-take-inline" });
    if (e.status === "ready" && !e.inProgress) {
      const startRowAttempt = async (timed) => {
        try {
          const { pageId } = await api(`/api/exams/${e.id}/attempts`, { method: "POST", body: { timed } });
          openExamCanvas(pageId);
        } catch (err) {
          showError(err);
        }
      };
      const showTake = () => {
        takeWrap.replaceChildren(
          h("button", {
            type: "button",
            class: "btn small primary",
            onclick: () => takeWrap.replaceChildren(
              h("span", { class: "exam-timed-prompt" }, S.timedQuestion),
              " ",
              h("button", { type: "button", class: "btn small primary", onclick: () => startRowAttempt(true) }, S.timed),
              " ",
              h("button", { type: "button", class: "btn small", onclick: () => startRowAttempt(false) }, S.untimed),
              " ",
              h("button", { type: "button", class: "btn small ghost", onclick: showTake }, S.cancel))
          }, "Take exam"));
      };
      showTake();
    }

    return h("li", { class: `exam-row ${e.status}` },
      h("div", { class: "exam-row-main" },
        e.status === "ready"
          ? h("a", { href: `#/e/${e.id}`, class: "exam-title exam-ink-link" }, e.title)
          : h("span", { class: "exam-title" }, e.title),
        h("div", { class: "exam-row-meta" },
          e.status === "ready"
            ? h("span", { class: "exam-verified-badge", title: "Independently solved & cross-verified by 3 solver passes" }, led("emerald"), "3× Verified")
            : null,
          h("span", { class: "doc-status" }, status))),
      h("div", { class: "exam-row-actions" },
        e.inProgress?.pageId
          ? h("a", {
            href: `#/p/${e.inProgress.pageId}`,
            class: "btn small primary",
            onclick: (ev) => {
              ev.preventDefault();
              openExamCanvas(e.inProgress.pageId);
            }
          }, "Resume exam →")
          : null,
        e.last ? h("a", { href: `#/a/${e.last.id}`, class: "exam-score-link mono" }, S.attemptScore(e.last.score, e.last.maxScore)) : null,
        e.status === "ready" && !e.inProgress ? takeWrap : null,
        e.status === "ready" ? h("a", { href: `#/e/${e.id}`, class: "btn small ghost" }, "Preview") : null,
        delWrap));
  }

  const preset = h("select", { "aria-label": S.examPreset, onchange: () => { topicSelect.hidden = preset.value !== "topic"; } },
    h("option", { value: "full" }, S.presets.full),
    h("option", { value: "topic" }, S.presets.topic),
    h("option", { value: "quiz" }, S.presets.quiz));
  const topicSelect = h("select", { "aria-label": S.examTopic, hidden: true });
  const difficulty = h("select", { "aria-label": S.examDifficulty },
    h("option", { value: "easier" }, S.difficulties.easier),
    h("option", { value: "exam", selected: true }, S.difficulties.exam),
    h("option", { value: "harder" }, S.difficulties.harder));
  const language = h("select", { class: "exam-lang-select", "aria-label": "Exam language" },
    h("option", { value: "auto", selected: true }, "Auto (Course)"),
    h("option", { value: "en" }, "English"),
    h("option", { value: "fr" }, "Français"));
  const minutes = h("input", { type: "number", min: "5", max: "300", placeholder: S.examMinutes, "aria-label": S.examMinutes });

  const generate = h("button", {
    type: "button",
    class: "btn primary",
    onclick: async () => {
      if (generatingReq) return;
      errorEl.hidden = true;
      generatingReq = true;
      generate.disabled = true;
      try {
        await api(`/api/courses/${courseId}/exams`, {
          method: "POST",
          body: {
            preset: preset.value,
            topicId: preset.value === "topic" ? topicSelect.value : null,
            difficulty: difficulty.value,
            language: language.value,
            minutes: minutes.value ? Number(minutes.value) : null
          }
        });
        generator.hidden = true;
        flash("Generating 3× solver-verified mock exam…");
        refresh();
      } catch (e) {
        showError(e);
      } finally {
        generatingReq = false;
        generate.disabled = false;
      }
    }
  }, S.generateExam);

  // Warm-neutral generator drawer: expands cleanly on demand.
  const generator = h("div", { class: "generator exam-generator", hidden: true },
    eyebrow("CONFIGURE MOCK EXAM"),
    h("div", { class: "exam-form" }, preset, topicSelect, difficulty, language, minutes, generate));

  const toggleGenerator = h("button", {
    type: "button",
    class: "btn primary",
    onclick: () => { generator.hidden = !generator.hidden; }
  }, S.newExamBtn);

  root.append(
    h("div", { class: "panel-head" },
      h("div", {}, eyebrow("MOCK EXAM SIMULATOR"), h("h2", {}, S.exams)),
      toggleGenerator),
    dnaSlot,
    resumeSlot,
    generator,
    errorEl,
    list);

  setTimeout(refresh, 0);
  return root;
}

// "Take this exam": asks Timed vs Untimed, then opens the exam page.
function takeButton(exam) {
  const slot = h("span", { class: "exam-take-slot" });
  const start = async (timed) => {
    try {
      const { pageId } = await api(`/api/exams/${exam.id}/attempts`, { method: "POST", body: { timed } });
      openExamCanvas(pageId);
    } catch (e) {
      slot.replaceChildren(h("span", { class: "view-error" }, e.message));
    }
  };
  const ask = () => slot.replaceChildren(
    h("span", { class: "exam-timed-prompt" }, S.timedQuestion),
    " ",
    h("button", { type: "button", class: "btn primary small", onclick: () => start(true) }, S.timed),
    " ",
    h("button", { type: "button", class: "btn small", onclick: () => start(false) }, S.untimed));
  if (exam.status !== "ready") return slot;
  slot.append(h("button", { type: "button", class: "btn primary", onclick: ask }, S.takeExam));
  return slot;
}

// Exam preview view (#/e/<id>) with 3× Verified proof badges and per-question solution toggles.
export async function renderExam(root, examId) {
  root.replaceChildren(h("p", { class: "view-note" }, "…"));
  let allSolutions = false;
  let examWithSol = null;
  let examPlain = null;
  const openQuestions = new Set();

  async function ensureData() {
    if (!examPlain) {
      examPlain = (await api(`/api/exams/${examId}`)).exam;
    }
    if ((allSolutions || openQuestions.size > 0) && !examWithSol) {
      examWithSol = (await api(`/api/exams/${examId}?solutions=1`)).exam;
    }
  }

  async function draw() {
    try {
      await ensureData();
    } catch (e) {
      root.replaceChildren(h("div", { class: "view-inner" }, h("p", { class: "view-error" }, e.message), h("a", { class: "btn", href: "#/" }, S.courses)));
      return;
    }
    const exam = examWithSol || examPlain;
    const toggleAll = h("button", {
      type: "button",
      class: "btn",
      onclick: async () => {
        allSolutions = !allSolutions;
        if (!allSolutions) openQuestions.clear();
        await draw();
      }
    }, allSolutions ? S.hideSolutions : S.showSolutions);

    const questions = exam.questions.map((q) => {
      const showSol = allSolutions || openQuestions.has(q.id);
      const qToggle = h("button", {
        type: "button",
        class: "btn small ghost",
        onclick: async () => {
          if (openQuestions.has(q.id)) openQuestions.delete(q.id);
          else openQuestions.add(q.id);
          await draw();
        }
      }, showSol ? S.hideSolutions : S.showSolutions);

      return h("section", { class: "exam-question lt-card" },
        h("div", { class: "exam-q-head" },
          h("h2", {}, q.slot.label || `#${q.position}`, h("span", { class: "card-sub mono" }, ` · ${S.points(q.points)} · ${q.topicName}`)),
          qToggle),
        md(q.statementMd),
        h("ol", { class: "subparts" }, (q.subparts || []).map((p) => h("li", {},
          h("strong", {}, p.label), " ", h("span", { class: "card-sub mono" }, `(${S.points(p.points)})`), md(p.statementMd)))),
        showSol ? h("div", { class: "solution" },
          h("span", { class: "exam-verified-badge" }, led("emerald"), q.verification?.repaired ? `3× ${S.repaired}` : `3× ${S.verified}`),
          h("h3", {}, S.solution), md(q.solutionMd || ""),
          (q.finalAnswers || []).length ? [h("h3", {}, S.finalAnswers), h("ul", {}, q.finalAnswers.map((a) => h("li", {}, `${a.part} ${a.answer}`)))] : null,
          (q.markingScheme || []).length ? [h("h3", {}, S.markingScheme), h("ul", {}, q.markingScheme.map((m) => h("li", {}, `${m.part} ${m.criterion} (${S.points(m.points)})`)))] : null) : null);
    });

    root.replaceChildren(h("div", { class: "view-inner exam-view" },
      h("header", { class: "view-head" },
        h("a", { class: "btn ghost small", href: `#/c/${exam.courseId}/practice` }, "← ", S.lt.backToPractice),
        h("h1", {}, exam.title),
        h("span", { class: "exam-verified-badge" }, led("emerald"), "3× Verified"),
        toggleAll,
        takeButton(exam)),
      h("p", { class: "card-sub mono" }, S.examSummary(exam.questions.length, exam.totalPoints, exam.minutes)),
      exam.instructions ? h("p", { class: "exam-instructions" }, exam.instructions) : null,
      exam.notes?.length ? h("p", { class: "view-note" }, S.droppedNote(exam.notes.length)) : null,
      questions));
  }

  await draw();
}
