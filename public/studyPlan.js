// Exam-Readiness Study Plan view: SVG readiness ring, weekly heatmap, Today's Focus & interactive checklist.
import { api } from "./api.js";
import { explainError } from "./errors.js";
import { profHooSvg, defaultExamDateIso, openMoodleSyncModal } from "./brand.js";

const SVG_NS = "http://www.w3.org/2000/svg";

// Muted Swiss palette: sage / ochre for status, charcoal ink for weak (the legend dot carries the vermilion).
const STATUS_COLORS = {
  strong: "#2A7B5B",
  review: "#B36B12",
  weak: "#141413"
};

const STATUS_LABELS = {
  strong: "Strong",
  review: "Review",
  weak: "Weak"
};

const KIND_LABELS = {
  flashcards: "Flashcards",
  exercise: "Exercise",
  exam: "Mock Exam",
  explain: "Explain",
  reading: "Reading"
};

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function deriveStatus(pct, explicitStatus) {
  const s = String(explicitStatus || "").toLowerCase();
  if (s === "strong" || s === "green") return "strong";
  if (s === "review" || s === "amber" || s === "medium" || s === "needs_review") return "review";
  if (s === "weak" || s === "red" || s === "gap" || s === "priority") return "weak";
  if (pct >= 75) return "strong";
  if (pct >= 45) return "review";
  return "weak";
}

function coachNoteFor(pct) {
  if (pct >= 75) return "On pace for the exam. Keep it sharp with timed mock drills.";
  if (pct >= 45) return "Solid momentum. Clear today's focus to move into the strong range.";
  return "Start with your weakest weeks — one focused block at a time.";
}

function countdownMeta(isoDate) {
  if (!isoDate) return { label: "Set your exam date", tone: "normal" };
  const parts = String(isoDate).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return { label: "Exam date set", tone: "normal" };
  }
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((target - today) / 86400000);
  if (diff < 0) return { label: "Past exam date", tone: "past" };
  if (diff === 0) return { label: "Exam today", tone: "urgent" };
  if (diff === 1) return { label: "1 day until exam", tone: "urgent" };
  return {
    label: `${diff} days until exam`,
    tone: diff <= 7 ? "urgent" : "normal"
  };
}

function formatKindLabel(kind) {
  const k = String(kind || "").toLowerCase();
  if (KIND_LABELS[k]) return KIND_LABELS[k];
  if (!k) return "Study";
  return k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ");
}

function normalizePriorityTier(prio) {
  if (typeof prio === "number" && Number.isFinite(prio)) {
    if (prio >= 75) return "high";
    if (prio >= 50) return "medium";
    return "low";
  }
  const num = Number(prio);
  if (prio !== "" && prio !== null && prio !== undefined && Number.isFinite(num)) {
    if (num >= 75) return "high";
    if (num >= 50) return "medium";
    return "low";
  }
  const p = String(prio || "").toLowerCase();
  if (p === "high" || p === "medium" || p === "low") return p;
  return "";
}

function formatPriorityLabel(prio) {
  const tier = normalizePriorityTier(prio);
  if (tier === "high") return "High priority";
  if (tier === "medium") return "Medium";
  if (tier === "low") return "Low";
  return "";
}

function computeWeekCounts(week) {
  const items = Array.isArray(week?.items) ? week.items : [];
  const total = items.length;
  const done = items.filter((it) => Boolean(it.completed)).length;
  return { done, total };
}

function computePlanReadinessFallback(weeks) {
  const allItems = weeks.flatMap((w) => (Array.isArray(w.items) ? w.items : []));
  if (allItems.length) {
    const done = allItems.filter((it) => Boolean(it.completed)).length;
    return clampPct((done / allItems.length) * 100);
  }
  if (weeks.length) {
    const avg = weeks.reduce((acc, w) => acc + clampPct(w.readinessPct), 0) / weeks.length;
    return clampPct(avg);
  }
  return 0;
}

// Builds the animated circular SVG readiness ring with live update capability.
function buildReadinessRing(initialPct) {
  // Thin instrument-style dial: hairline track, 3px arc, square ends.
  const size = 104;
  const cx = size / 2;
  const cy = size / 2;
  const r = 49;
  const circumference = 2 * Math.PI * r;

  const track = svgEl("circle", {
    cx,
    cy,
    r,
    fill: "none",
    stroke: "#E4E1DA",
    "stroke-width": "1"
  });

  const progress = svgEl("circle", {
    cx,
    cy,
    r,
    fill: "none",
    stroke: STATUS_COLORS.weak,
    "stroke-width": "3",
    "stroke-linecap": "butt",
    "stroke-dasharray": circumference.toFixed(2),
    "stroke-dashoffset": circumference.toFixed(2),
    transform: `rotate(-90 ${cx} ${cy})`
  });
  progress.style.transition = "stroke-dashoffset 0.5s cubic-bezier(0.22, 1, 0.36, 1), stroke 0.35s ease";

  const svg = svgEl("svg", {
    width: size,
    height: size,
    viewBox: `0 0 ${size} ${size}`,
    class: "sp-ring-svg",
    "aria-hidden": "true"
  });
  svg.style.width = `${size}px`;
  svg.style.height = `${size}px`;
  svg.style.display = "block";
  svg.style.flex = "none";
  svg.append(track, progress);

  const pctText = h("span", { class: "sp-ring-pct" }, "0%");
  const labelText = h("span", { class: "sp-ring-label" }, "Ready");

  const ringEl = h(
    "div",
    { class: "sp-ring", role: "img", "aria-label": `Exam readiness ${clampPct(initialPct)}%` },
    svg,
    h("div", { class: "sp-ring-center" }, pctText, labelText)
  );

  function update(nextPct) {
    const pct = clampPct(nextPct);
    const status = deriveStatus(pct);
    const color = STATUS_COLORS[status];
    const offset = circumference * (1 - pct / 100);
    progress.setAttribute("stroke", color);
    progress.setAttribute("stroke-dashoffset", offset.toFixed(2));
    pctText.textContent = `${pct}%`;
    ringEl.dataset.status = status;
    ringEl.setAttribute("aria-label", `Exam readiness ${pct}%`);
    return { pct, status };
  }

  // Trigger initial transition smoothly after mount
  const initStatus = deriveStatus(clampPct(initialPct));
  progress.setAttribute("stroke", STATUS_COLORS[initStatus]);
  pctText.textContent = `${clampPct(initialPct)}%`;
  ringEl.dataset.status = initStatus;
  requestAnimationFrame(() => update(initialPct));

  return { el: ringEl, update };
}

function buildSkeleton() {
  return h(
    "div",
    { class: "sp-loading", "aria-busy": "true", "aria-live": "polite" },
    h(
      "div",
      { class: "sp-skel-banner" },
      h("div", { class: "sp-skel-circle" }),
      h(
        "div",
        { class: "sp-skel-lines" },
        h("div", { class: "sp-skel-line wide" }),
        h("div", { class: "sp-skel-line mid" }),
        h("div", { class: "sp-skel-line short" })
      )
    ),
    h(
      "div",
      { class: "sp-skel-grid" },
      [0, 1, 2, 3].map(() => h("div", { class: "sp-skel-card" }))
    ),
    h("p", { class: "sp-loading-note" }, "Loading your exam readiness & weekly study plan…")
  );
}

export function renderStudyPlan(
  courseId,
  { go, selectTab, firstPageId, openWhiteboard, openExplain, onSyncMoodle } = {}
) {
  const root = h("section", { class: "study-plan" });
  let loadToken = 0;

  function triggerMoodleSync(currentExamDate) {
    if (typeof onSyncMoodle === "function") {
      onSyncMoodle();
      return;
    }
    openMoodleSyncModal({
      defaultExamDate: currentExamDate || defaultExamDateIso(28),
      onSynced: (res) => {
        const importedCourseId = res?.course?.id || res?.courseId;
        if (importedCourseId && importedCourseId !== courseId && typeof go === "function") {
          go(`#/c/${importedCourseId}/study-plan`);
        } else {
          load();
        }
      }
    });
  }

  function makeDeepLinkAction(item) {
    const kind = String(item?.kind || "").toLowerCase();
    const actionTab = String(item?.actionTab || "").toLowerCase();

    if (kind === "flashcards" || actionTab === "flashcards") {
      return h(
        "a",
        {
          class: "btn small sp-action-btn",
          href: `review.html#c=${encodeURIComponent(courseId)}`
        },
        "Review Cards →"
      );
    }

    if (kind === "exam" || actionTab === "practice") {
      return h(
        "button",
        {
          type: "button",
          class: "btn small sp-action-btn",
          onclick: () => {
            if (typeof selectTab === "function") selectTab("practice");
            else if (typeof go === "function") go(`#/c/${courseId}/practice`);
          }
        },
        "Mock Exam →"
      );
    }

    if (kind === "explain") {
      return h(
        "button",
        {
          type: "button",
          class: "btn small sp-action-btn",
          onclick: () => {
            if (typeof openExplain === "function") openExplain();
            else if (typeof openWhiteboard === "function") openWhiteboard();
            else if (firstPageId && typeof go === "function") go(`#/p/${firstPageId}`);
            else if (typeof selectTab === "function") selectTab("notebooks");
          }
        },
        "Explain to Prof Hoo →"
      );
    }

    if (kind === "exercise" || actionTab === "notebooks") {
      return h(
        "button",
        {
          type: "button",
          class: "btn small sp-action-btn",
          onclick: () => {
            if (typeof openWhiteboard === "function") openWhiteboard();
            else if (firstPageId && typeof go === "function") go(`#/p/${firstPageId}`);
            else if (typeof selectTab === "function") selectTab("notebooks");
          }
        },
        "Open Whiteboard →"
      );
    }

    const targetTab = actionTab === "map" ? "map" : "materials";
    return h(
      "button",
      {
        type: "button",
        class: "btn small sp-action-btn",
        onclick: () => {
          if (typeof selectTab === "function") selectTab(targetTab);
          else if (typeof go === "function") go(`#/c/${courseId}/${targetTab}`);
        }
      },
      targetTab === "map" ? "Open Course Map →" : "Open Materials →"
    );
  }

  function renderEmptyState() {
    const errEl = h("p", { class: "view-error sp-empty-error", hidden: true });
    let generating = false;

    const genBtn = h(
      "button",
      {
        type: "button",
        class: "btn sp-generate-btn",
        onclick: async () => {
          if (generating) return;
          generating = true;
          errEl.hidden = true;
          genBtn.disabled = true;
          genBtn.textContent = "Generating study plan…";
          try {
            const res = await api(`/api/courses/${encodeURIComponent(courseId)}/study-plan/generate`, {
              method: "POST",
              body: { examDate: defaultExamDateIso(28) }
            });
            const plan = normalizePlan(res);
            if (plan && plan.weeks.length) renderPlan(plan);
            else await load();
          } catch (err) {
            generating = false;
            genBtn.disabled = false;
            genBtn.textContent = "Generate from Uploaded Materials";
            errEl.textContent = explainError(err);
            errEl.hidden = false;
          }
        }
      },
      "Generate from Uploaded Materials"
    );

    const syncBtn = h(
      "button",
      {
        type: "button",
        class: "btn primary sp-sync-empty-btn",
        onclick: () => triggerMoodleSync()
      },
      "Sync Demo EPFL Moodle"
    );

    root.replaceChildren(
      h(
        "div",
        { class: "sp-empty" },
        h("div", { class: "sp-empty-mascot" }, profHooSvg(56)),
        h("h2", { class: "sp-empty-title" }, "Build your exam-readiness plan"),
        h(
          "p",
          { class: "sp-empty-coach" },
          "Sync your weekly EPFL Moodle materials, or generate a week-by-week countdown from the slides and exercises you have uploaded."
        ),
        errEl,
        h("div", { class: "sp-empty-actions" }, syncBtn, genBtn),
        h(
          "a",
          { class: "sp-empty-link", href: "/moodle-demo.html" },
          "Preview Interactive EPFL Moodle Course Page →"
        )
      )
    );
  }

  function renderErrorState(err) {
    root.replaceChildren(
      h(
        "div",
        { class: "sp-error-card" },
        h("p", { class: "view-error" }, explainError(err)),
        h(
          "button",
          { type: "button", class: "btn primary", onclick: () => load() },
          "Retry"
        )
      )
    );
  }

  function normalizePlan(raw) {
    if (!raw || typeof raw !== "object") return null;
    const src = raw.plan && typeof raw.plan === "object" ? raw.plan : raw;
    const weeks = Array.isArray(src.weeks) ? src.weeks : [];
    const todayFocus = Array.isArray(src.todayFocus) ? src.todayFocus : [];
    if (!weeks.length && !todayFocus.length) return null;

    const normalizedWeeks = weeks.map((w, idx) => {
      const weekNum = w.weekNum ?? idx + 1;
      const items = (Array.isArray(w.items) ? w.items : []).map((it, j) => ({
        ...it,
        id: String(it.id ?? `w${weekNum}-item-${j}`),
        weekNum: it.weekNum ?? weekNum,
        completed: Boolean(it.completed)
      }));
      const basePct =
        w.readinessPct !== undefined && w.readinessPct !== null
          ? clampPct(w.readinessPct)
          : items.length
            ? clampPct((items.filter((i) => i.completed).length / items.length) * 100)
            : 0;
      return {
        ...w,
        weekNum,
        title: w.title || `Week ${weekNum}`,
        topics: Array.isArray(w.topics) ? w.topics : [],
        items,
        readinessPct: basePct,
        status: deriveStatus(basePct, w.status)
      };
    });

    const overallPct =
      src.readinessPct !== undefined && src.readinessPct !== null
        ? clampPct(src.readinessPct)
        : computePlanReadinessFallback(normalizedWeeks);

    return {
      ...src,
      examDate: src.examDate ? String(src.examDate).slice(0, 10) : defaultExamDateIso(28),
      readinessPct: overallPct,
      weeks: normalizedWeeks,
      todayFocus: todayFocus.map((it, idx) => ({
        ...it,
        id: String(it.id ?? `focus-${idx}`),
        completed: Boolean(it.completed)
      }))
    };
  }

  function renderPlan(plan) {
    let currentReadiness = clampPct(plan.readinessPct);
    let selectedWeekNum = null;
    let regenerating = false;

    // Inline feedback toast/banner for PATCH or regenerate errors
    const toastMsg = h("span", { class: "sp-toast-text" });
    const toastBar = h(
      "div",
      { class: "sp-toast", role: "alert", hidden: true },
      toastMsg,
      h(
        "button",
        {
          type: "button",
          class: "icon-btn small sp-toast-close",
          "aria-label": "Dismiss",
          onclick: () => {
            toastBar.hidden = true;
          }
        },
        "×"
      )
    );
    let toastTimer = null;
    function showToast(msg) {
      clearTimeout(toastTimer);
      toastMsg.textContent = msg;
      toastBar.hidden = false;
      toastTimer = setTimeout(() => {
        if (root.isConnected) toastBar.hidden = true;
      }, 6000);
    }

    // --- 1. Top Exam-Readiness Banner ---
    const ring = buildReadinessRing(currentReadiness);
    const coachNoteEl = h("p", { class: "sp-coach-note" }, coachNoteFor(currentReadiness));

    const countdownPill = h("span", { class: "sp-countdown-pill" });
    function syncCountdown(isoDate) {
      const meta = countdownMeta(isoDate);
      countdownPill.textContent = meta.label;
      countdownPill.className = `sp-countdown-pill tone-${meta.tone}`;
    }
    syncCountdown(plan.examDate);

    const dateInput = h("input", {
      type: "date",
      class: "sp-date-input",
      "aria-label": "Exam date",
      value: plan.examDate,
      oninput: () => {
        plan.examDate = dateInput.value || defaultExamDateIso(28);
        syncCountdown(plan.examDate);
      }
    });
    dateInput.value = plan.examDate;

    const regenBtn = h(
      "button",
      {
        type: "button",
        class: "btn primary sp-regen-btn",
        onclick: async () => {
          if (regenerating) return;
          regenerating = true;
          regenBtn.disabled = true;
          regenBtn.textContent = "Regenerating…";
          try {
            const res = await api(`/api/courses/${encodeURIComponent(courseId)}/study-plan/generate`, {
              method: "POST",
              body: { examDate: dateInput.value || defaultExamDateIso(28) }
            });
            const updated = normalizePlan(res);
            if (updated) renderPlan(updated);
            else await load();
          } catch (err) {
            regenerating = false;
            regenBtn.disabled = false;
            regenBtn.textContent = "Regenerate Plan";
            showToast(explainError(err));
          }
        }
      },
      "Regenerate Plan"
    );

    const syncMoodleBtn = h(
      "button",
      {
        type: "button",
        class: "btn sp-sync-btn",
        onclick: () => triggerMoodleSync(dateInput.value)
      },
      "Sync Moodle Weeks"
    );

    const banner = h(
      "header",
      { class: "sp-banner" },
      ring.el,
      h(
        "div",
        { class: "sp-banner-main" },
        h(
          "div",
          { class: "sp-banner-eyebrow" },
          h("span", {}, "Exam readiness · Prof Hoo")
        ),
        h("h2", { class: "sp-banner-title" }, plan.courseTitle || "Exam-readiness plan"),
        coachNoteEl,
        h(
          "div",
          { class: "sp-date-row" },
          h("label", { class: "sp-date-label" }, "Exam", dateInput),
          countdownPill
        )
      ),
      h("div", { class: "sp-banner-actions" }, syncMoodleBtn, regenBtn)
    );

    // Registries so toggling a task updates both Today's Focus, the Accordion, Heatmap cards, and Readiness Ring live.
    const itemMap = new Map(); // id -> { items: [obj...], weekNum, rows: [{ row, checkbox }] }
    const weekMap = new Map(); // weekNum -> { week, card, cardPct, cardCount, cardFill, cardStatusPill, detailsEl, sumCount, sumPct, sumStatusPill }

    function registerItemObj(item) {
      const id = String(item.id);
      if (!itemMap.has(id)) {
        itemMap.set(id, { items: [], weekNum: item.weekNum, rows: [], pending: false });
      }
      const entry = itemMap.get(id);
      if (!entry.items.includes(item)) entry.items.push(item);
      if (entry.weekNum === undefined && item.weekNum !== undefined) entry.weekNum = item.weekNum;
      return entry;
    }

    for (const w of plan.weeks) {
      for (const it of w.items) registerItemObj(it);
    }

    const focusItems = plan.todayFocus.length
      ? plan.todayFocus
      : plan.weeks
          .flatMap((w) => w.items.map((it) => ({ ...it, _weekReadiness: w.readinessPct })))
          .filter((it) => !it.completed)
          .sort((a, b) => {
            const pa = PRIORITY_RANK[String(a.priority || "medium").toLowerCase()] ?? 1;
            const pb = PRIORITY_RANK[String(b.priority || "medium").toLowerCase()] ?? 1;
            if (pa !== pb) return pa - pb;
            return (a._weekReadiness ?? 50) - (b._weekReadiness ?? 50);
          })
          .slice(0, 5);

    for (const it of focusItems) registerItemObj(it);

    const focusSummaryPill = h("span", { class: "sp-focus-summary" });
    function updateFocusSummary() {
      const remaining = focusItems.filter((it) => !it.completed);
      const mins = remaining.reduce((sum, it) => sum + (Number(it.estMinutes) || 0), 0);
      if (!focusItems.length) {
        focusSummaryPill.textContent = "All caught up";
      } else if (!remaining.length) {
        focusSummaryPill.textContent = `All ${focusItems.length} complete ✓`;
      } else {
        focusSummaryPill.textContent = `${remaining.length} left${mins ? ` · ${mins} min` : ""}`;
      }
    }

    function updateOverallUi(nextPct) {
      currentReadiness = clampPct(nextPct);
      ring.update(currentReadiness);
      coachNoteEl.textContent = coachNoteFor(currentReadiness);
    }

    function updateWeekUi(weekNum, explicitPct = null) {
      const ref = weekMap.get(weekNum);
      if (!ref) return;
      const { week } = ref;
      const { done, total } = computeWeekCounts(week);
      if (explicitPct !== null && explicitPct !== undefined) {
        week.readinessPct = clampPct(explicitPct);
      } else if (total > 0) {
        week.readinessPct = clampPct((done / total) * 100);
      }
      week.status = deriveStatus(week.readinessPct);
      const statusLabel = STATUS_LABELS[week.status];

      ref.card.className = `sp-week-card status-${week.status}${selectedWeekNum === week.weekNum ? " selected" : ""}`;
      ref.cardPct.textContent = `${week.readinessPct}%`;
      ref.cardCount.textContent = `${done}/${total} done`;
      ref.cardFill.style.width = `${week.readinessPct}%`;
      ref.cardStatusPill.className = `sp-status-pill status-${week.status}`;
      ref.cardStatusPill.textContent = statusLabel;

      ref.sumCount.textContent = `${done}/${total}`;
      ref.sumPct.textContent = `${week.readinessPct}%`;
      ref.sumStatusPill.className = `sp-status-pill status-${week.status}`;
      ref.sumStatusPill.textContent = statusLabel;
    }

    function applyItemCompletedUi(id, completed) {
      const entry = itemMap.get(id);
      if (!entry) return;
      for (const obj of entry.items) obj.completed = completed;
      for (const b of entry.rows) {
        b.checkbox.checked = completed;
        b.row.classList.toggle("completed", completed);
      }
    }

    async function handleToggleItem(item, nextCompleted) {
      const id = String(item.id);
      const entry = itemMap.get(id);
      if (!entry || entry.pending) return;

      const prevCompleted = Boolean(entry.items[0]?.completed);
      const prevReadiness = currentReadiness;
      const weekRef = weekMap.get(entry.weekNum);
      const prevWeekPct = weekRef ? weekRef.week.readinessPct : null;

      entry.pending = true;
      for (const b of entry.rows) {
        b.checkbox.disabled = true;
        b.row.setAttribute("aria-busy", "true");
      }

      // Optimistic update
      applyItemCompletedUi(id, nextCompleted);
      if (weekRef) updateWeekUi(entry.weekNum);
      updateOverallUi(computePlanReadinessFallback(plan.weeks));
      updateFocusSummary();

      try {
        const res = await api(
          `/api/courses/${encodeURIComponent(courseId)}/study-plan/${encodeURIComponent(id)}`,
          { method: "PATCH", body: { completed: nextCompleted } }
        );
        const confirmedCompleted =
          res?.item?.completed !== undefined ? Boolean(res.item.completed) : nextCompleted;
        applyItemCompletedUi(id, confirmedCompleted);

        const nextWeeks = res?.weeks || res?.studyPlan?.weeks;
        const nextOverall =
          typeof res?.readinessPct === "number"
            ? res.readinessPct
            : typeof res?.studyPlan?.readinessPct === "number"
              ? res.studyPlan.readinessPct
              : null;

        if (res?.week && weekMap.has(res.week.weekNum)) {
          updateWeekUi(res.week.weekNum, res.week.readinessPct);
        } else if (Array.isArray(nextWeeks)) {
          for (const uw of nextWeeks) {
            if (weekMap.has(uw.weekNum)) updateWeekUi(uw.weekNum, uw.readinessPct);
          }
        } else if (weekRef) {
          updateWeekUi(entry.weekNum);
        }

        if (nextOverall !== null) {
          updateOverallUi(nextOverall);
        } else {
          updateOverallUi(computePlanReadinessFallback(plan.weeks));
        }
        updateFocusSummary();
      } catch (err) {
        // Roll back cleanly
        applyItemCompletedUi(id, prevCompleted);
        if (weekRef && prevWeekPct !== null) updateWeekUi(entry.weekNum, prevWeekPct);
        updateOverallUi(prevReadiness);
        updateFocusSummary();
        showToast(`Could not save progress: ${explainError(err)}`);
      } finally {
        entry.pending = false;
        for (const b of entry.rows) {
          b.checkbox.disabled = false;
          b.row.removeAttribute("aria-busy");
        }
      }
    }

    function createTaskRow(item, { showWeekTag = true } = {}) {
      const id = String(item.id);
      const entry = registerItemObj(item);
      const completed = Boolean(entry.items[0]?.completed);
      const kind = String(item.kind || "reading").toLowerCase();
      const prio = normalizePriorityTier(item.priority);
      const prioLabel = formatPriorityLabel(item.priority);

      const checkbox = h("input", {
        type: "checkbox",
        class: "sp-checkbox",
        checked: completed,
        "aria-label": `Mark "${item.title || "study task"}" complete`,
        onchange: () => handleToggleItem(item, checkbox.checked)
      });
      checkbox.checked = completed;

      const metaBadges = h(
        "div",
        { class: "sp-task-meta" },
        showWeekTag && item.weekNum !== undefined
          ? h("span", { class: "sp-meta-tag week" }, `W${item.weekNum}`)
          : null,
        h("span", { class: `sp-meta-tag kind-${kind}` }, formatKindLabel(kind)),
        item.estMinutes
          ? h("span", { class: "sp-meta-tag mins" }, `${item.estMinutes} min`)
          : null,
        prioLabel
          ? h("span", { class: `sp-meta-tag prio-${prio}` }, prioLabel)
          : null
      );

      const row = h(
        "li",
        { class: completed ? "sp-task-row completed" : "sp-task-row" },
        h(
          "label",
          { class: "sp-task-check" },
          checkbox,
          h("span", { class: "sp-checkbox-box", "aria-hidden": "true" })
        ),
        h(
          "div",
          { class: "sp-task-body" },
          h("span", { class: "sp-task-title" }, item.title || "Study item"),
          metaBadges
        ),
        h("div", { class: "sp-task-action" }, makeDeepLinkAction(item))
      );

      entry.rows.push({ row, checkbox });
      return row;
    }

    // --- 2. Exam-Readiness Heatmap & 4. Full Weekly Checklist Accordion ---
    const filterIndicator = h("div", { class: "sp-filter-indicator", hidden: true });
    const weeksListEl = h("div", { class: "sp-weeks-list" });
    const heatmapGrid = h("div", { class: "sp-heatmap" });

    function applyWeekFilter(targetWeekNum, scrollToWeek = false) {
      selectedWeekNum = selectedWeekNum === targetWeekNum ? null : targetWeekNum;

      for (const [wNum, ref] of weekMap.entries()) {
        const isSel = selectedWeekNum === wNum;
        ref.card.classList.toggle("selected", isSel);
        ref.card.setAttribute("aria-pressed", String(isSel));
        ref.detailsEl.classList.toggle("highlighted", isSel);
        if (selectedWeekNum !== null) {
          ref.detailsEl.hidden = !isSel;
          if (isSel) ref.detailsEl.open = true;
        } else {
          ref.detailsEl.hidden = false;
        }
      }

      if (selectedWeekNum !== null) {
        const selRef = weekMap.get(selectedWeekNum);
        filterIndicator.replaceChildren(
          h("span", {}, `Filtered to Week ${selectedWeekNum}: ${selRef?.week.title || ""}`),
          h(
            "button",
            {
              type: "button",
              class: "btn small",
              onclick: () => applyWeekFilter(selectedWeekNum, false)
            },
            "Show all weeks"
          )
        );
        filterIndicator.hidden = false;
        if (scrollToWeek && selRef?.detailsEl) {
          selRef.detailsEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      } else {
        filterIndicator.hidden = true;
      }
    }

    // Pick weakest week to open by default in the accordion
    const weakestWeekNum = plan.weeks.length
      ? [...plan.weeks].sort((a, b) => a.readinessPct - b.readinessPct)[0].weekNum
      : null;

    for (const w of plan.weeks) {
      const { done, total } = computeWeekCounts(w);
      const status = deriveStatus(w.readinessPct, w.status);
      const statusLabel = STATUS_LABELS[status];

      const cardStatusPill = h("span", { class: `sp-status-pill status-${status}` }, statusLabel);
      const cardPct = h("span", { class: "sp-week-pct" }, `${w.readinessPct}%`);
      const cardCount = h("span", { class: "sp-week-count" }, `${done}/${total} done`);
      const cardFill = h("div", { class: "sp-progress-fill" });
      cardFill.style.width = `${w.readinessPct}%`;

      const card = h(
        "button",
        {
          type: "button",
          class: `sp-week-card status-${status}`,
          "aria-pressed": "false",
          onclick: () => applyWeekFilter(w.weekNum, true)
        },
        h(
          "div",
          { class: "sp-week-card-top" },
          h("span", { class: "sp-week-num" }, `Week ${w.weekNum}`),
          cardStatusPill
        ),
        h("div", { class: "sp-week-metrics" }, cardPct, cardCount),
        h("div", { class: "sp-progress-track" }, cardFill),
        h("div", { class: "sp-week-title" }, w.title),
        w.topics.length
          ? h(
              "div",
              { class: "sp-topics" },
              w.topics.slice(0, 4).map((t) => h("span", { class: "sp-topic-chip" }, t))
            )
          : null
      );
      heatmapGrid.append(card);

      // Accordion <details> for this week
      const sumStatusPill = h("span", { class: `sp-status-pill status-${status}` }, statusLabel);
      const sumCount = h("span", { class: "sp-acc-count" }, `${done}/${total}`);
      const sumPct = h("span", { class: "sp-acc-pct" }, `${w.readinessPct}%`);

      const itemList = w.items.length
        ? h(
            "ul",
            { class: "sp-task-list" },
            w.items.map((it) => createTaskRow(it, { showWeekTag: false }))
          )
        : h("p", { class: "sp-empty-week" }, "No study items scheduled for this week yet.");

      const detailsEl = h(
        "details",
        { class: "sp-week-details", open: w.weekNum === weakestWeekNum },
        h(
          "summary",
          { class: "sp-week-summary" },
          h("span", { class: "sp-acc-week-tag" }, `W${w.weekNum}`),
          h("span", { class: "sp-acc-title" }, w.title),
          h("span", { class: "sp-acc-right" }, sumStatusPill, sumCount, sumPct)
        ),
        h("div", { class: "sp-week-details-body" }, itemList)
      );
      weeksListEl.append(detailsEl);

      weekMap.set(w.weekNum, {
        week: w,
        card,
        cardPct,
        cardCount,
        cardFill,
        cardStatusPill,
        detailsEl,
        sumCount,
        sumPct,
        sumStatusPill
      });
    }

    const heatmapSection = h(
      "section",
      { class: "sp-heatmap-section" },
      h(
        "div",
        { class: "sp-section-head" },
        h("h3", { class: "sp-section-title" }, "Readiness by week"),
        h(
          "div",
          { class: "sp-legend", "aria-label": "Readiness color legend" },
          h("span", { class: "sp-legend-item strong" }, h("span", { class: "sp-legend-dot" }), "Strong ≥75%"),
          h("span", { class: "sp-legend-item review" }, h("span", { class: "sp-legend-dot" }), "Review 45–74%"),
          h("span", { class: "sp-legend-item weak" }, h("span", { class: "sp-legend-dot" }), "Weak <45%")
        )
      ),
      heatmapGrid
    );

    // --- 3. Today's Recommended Focus ---
    updateFocusSummary();
    const focusList = focusItems.length
      ? h(
          "ul",
          { class: "sp-task-list" },
          focusItems.map((it) => createTaskRow(it, { showWeekTag: true }))
        )
      : h(
          "div",
          { class: "sp-focus-done" },
          profHooSvg(30),
          h("p", {}, "All scheduled study items are complete! Try a timed mock exam to stay sharp.")
        );

    const focusSection = h(
      "section",
      { class: "sp-focus-section" },
      h(
        "div",
        { class: "sp-section-head" },
        h("h3", { class: "sp-section-title" }, "Today's focus"),
        focusSummaryPill
      ),
      focusList
    );

    // --- 4. Full Weekly Checklist Section ---
    const checklistSection = h(
      "section",
      { class: "sp-checklist-section" },
      h(
        "div",
        { class: "sp-section-head" },
        h("h3", { class: "sp-section-title" }, "Weekly checklist"),
        h("span", { class: "sp-section-sub" }, "Select a week above to focus on it")
      ),
      filterIndicator,
      weeksListEl
    );

    root.replaceChildren(toastBar, banner, heatmapSection, focusSection, checklistSection);
  }

  async function load() {
    const token = ++loadToken;
    root.replaceChildren(buildSkeleton());
    try {
      const data = await api(`/api/courses/${encodeURIComponent(courseId)}/study-plan`);
      if (token !== loadToken) return;
      const plan = normalizePlan(data);
      if (!plan) renderEmptyState();
      else renderPlan(plan);
    } catch (err) {
      if (token !== loadToken) return;
      if (err?.status === 404) renderEmptyState();
      else renderErrorState(err);
    }
  }

  load();
  return root;
}
