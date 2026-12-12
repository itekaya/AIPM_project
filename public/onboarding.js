// First-run welcome (no courses yet) and the Smart Onboarding horizontal step-pill strip inside a course.
// Uses GET /api/courses/:id/progress?extended=1 so Steps 1 -> 2 -> 3 stay visible until ALL 3 steps are
// complete (or the student explicitly dismisses the strip) — never vanishing prematurely after Step 1.
import { api } from "./api.js";
import { S } from "./strings.js";
import { profHooSvg } from "./brand.js";
import { h, led, eyebrow } from "./ui.js";

// Shown in place of an empty course list. onSyncMoodle launches 1-click Moodle sync; onCreate opens the new-course form.
export function renderWelcome(onCreate, onSyncMoodle = null) {
  return h(
    "section",
    { class: "welcome lt-card" },
    h(
      "div",
      { class: "welcome-hero" },
      profHooSvg(44),
      h(
        "div",
        { class: "welcome-hero-copy" },
        eyebrow("EPFL AI STUDY STUDIO"),
        h("h2", {}, S.onboarding.welcomeTitle(S.appName)),
        h("p", { class: "welcome-coach-line" }, "Turn your EPFL Moodle weeks into a calm, exam-ready plan."),
        h("p", { class: "welcome-pitch" }, S.onboarding.pitch)
      )
    ),
    h("ol", { class: "welcome-steps" }, S.onboarding.steps.map((s) => h("li", {}, s))),
    h(
      "div",
      { class: "welcome-actions" },
      onSyncMoodle
        ? h("button", { type: "button", class: "btn primary instrument", onclick: onSyncMoodle }, S.onboarding.syncFirst)
        : null,
      h("button", { type: "button", class: onSyncMoodle ? "btn" : "btn primary instrument", onclick: onCreate }, S.onboarding.createFirst),
      h("a", { class: "btn ghost", href: "/moodle-demo.html" }, S.openMoodleDemo)
    )
  );
}

const dismissedKey = (courseId) => `tutor-setup-dismissed-${courseId}`;
const isDismissed = (courseId) => {
  try {
    return localStorage.getItem(dismissedKey(courseId)) === "1";
  } catch {
    return false;
  }
};

const ACTIVE_POLL_MS = 4000;
const IDLE_POLL_MS = 15000;

// Compact horizontal step pills:
// 1. Upload or sync syllabus -> 2. Review Course Map -> 3. Try Prof Hoo Whiteboard.
// Stays visible through Steps 1, 2 and 3; hides only once all 3 steps are done or when dismissed.
export function renderSetup(courseId, { goTab, openWhiteboard }) {
  const root = h("section", { class: "setup setup-strip lt-card", hidden: true, "aria-label": S.setup.title });
  if (isDismissed(courseId)) return root;
  let timer = null;
  let lastFp = null;

  function dismiss() {
    try {
      localStorage.setItem(dismissedKey(courseId), "1");
    } catch {
      // Storage blocked: collapses for this session.
    }
    root.hidden = true;
    clearTimeout(timer);
  }

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    let p;
    try {
      p = await api(`/api/courses/${encodeURIComponent(courseId)}/progress?extended=1`);
    } catch {
      return;
    }
    if (!root.isConnected) return;

    const hasMaterial = (p.documents ?? 0) >= 1 || (p.moodleWeeks ?? 0) >= 1;
    const hasMap = Boolean(p.hasMap);
    const hasTriedWhiteboard = (p.turns ?? 0) >= 1 || (p.explainSessions ?? 0) >= 1;
    const activeJobs = Number(p.activeJobs || 0);

    // Collapse ONLY when all 3 steps are done (never prematurely after Step 1!).
    if (hasMaterial && hasMap && hasTriedWhiteboard) {
      root.hidden = true;
      return;
    }

    const fp = `${hasMaterial ? 1 : 0}:${hasMap ? 1 : 0}:${hasTriedWhiteboard ? 1 : 0}:${activeJobs > 0 ? 1 : 0}`;
    if (fp !== lastFp) {
      lastFp = fp;
      const steps = [
        {
          num: 1,
          done: hasMaterial,
          label: "Upload or sync syllabus",
          cta: S.setup.materialCta,
          busy: false,
          run: () => goTab?.("materials")
        },
        {
          num: 2,
          done: hasMap,
          label: hasMaterial && !hasMap && activeJobs > 0 ? "Building Course Map…" : "Review Course Map",
          cta: S.setup.mapCta,
          busy: hasMaterial && !hasMap && activeJobs > 0,
          run: () => goTab?.("map")
        },
        {
          num: 3,
          done: hasTriedWhiteboard,
          label: "Try Prof Hoo Whiteboard",
          cta: S.setup.writeCta,
          busy: false,
          run: () => openWhiteboard?.()
        }
      ];

      const currentIdx = steps.findIndex((x) => !x.done);
      const activeStep = steps[currentIdx >= 0 ? currentIdx : 0];
      const doneCount = steps.filter((x) => x.done).length;

      const pills = [];
      steps.forEach((step, idx) => {
        const stateClass = step.done ? "done" : idx === currentIdx ? "current" : "pending";
        pills.push(
          h(
            "li",
            { class: `setup-pill-item ${stateClass}` },
            h(
              "button",
              {
                type: "button",
                class: `setup-pill ${stateClass}`,
                "aria-current": idx === currentIdx ? "step" : null,
                onclick: step.run
              },
              h("span", { class: "setup-num num", "aria-hidden": "true" }, step.done ? "✓" : String(step.num)),
              step.busy ? led("cobalt", true) : null,
              h("span", { class: "setup-pill-label" }, `${step.num}. ${step.label}`)
            )
          )
        );
        if (idx < steps.length - 1) {
          pills.push(h("li", { class: "setup-arrow", "aria-hidden": "true" }, "→"));
        }
      });

      root.hidden = false;
      root.replaceChildren(
        h(
          "div",
          { class: "setup-strip-inner" },
          h(
            "div",
            { class: "setup-strip-meta" },
            eyebrow("COURSE SETUP"),
            h("span", { class: "setup-progress-count num" }, `${doneCount}/3`)
          ),
          h("ol", { class: "setup-pills" }, pills),
          h(
            "div",
            { class: "setup-strip-actions" },
            activeStep
              ? h("button", { type: "button", class: "btn small primary instrument setup-cta", onclick: activeStep.run }, activeStep.cta)
              : null,
            h("button", {
              type: "button",
              class: "icon-btn small setup-dismiss",
              title: S.setup.hide,
              "aria-label": S.setup.hide,
              onclick: dismiss
            }, "×")
          )
        )
      );
    }

    timer = setTimeout(refresh, activeJobs > 0 ? ACTIVE_POLL_MS : IDLE_POLL_MS);
  }

  setTimeout(refresh, 0); // after caller attaches section
  return root;
}
