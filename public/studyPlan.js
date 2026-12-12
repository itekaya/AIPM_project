// Exam-Readiness Study Plan Launchpad ("Luminous Swiss Instrument"):
// 1. Elevated Prof Hoo Launchpad Hero with dual-concentric Readiness + FSRS exam-day recall forecast gauge,
//    calm Day-1 "Not yet assessed" state, auto-persisting exam date (PATCH /study-plan), and 1 Cobalt primary CTA.
// 2. Above-the-fold Today's Focus queue with AI rationale pills, optimistic-safe toggles, and zero-drop handoffs.
// 3. Master-detail Weekly Matrix with standalone elevated cards and an inline Week Command Drawer listing
//    all Moodle items/resources, 1-click Whiteboard / Read Notes / Explain actions, and an embedded Course Reader.
import { api } from "./api.js";
import { explainError } from "./errors.js";
import { profHooSvg, defaultExamDateIso, openMoodleSyncModal } from "./brand.js";
import { S } from "./strings.js";
import {
  h,
  ring,
  led,
  eyebrow,
  masteryTone,
  recallForecast,
  daysUntil,
  fmtDate,
  savedBadge,
  flash,
  launchWhiteboard
} from "./ui.js";
import { createCourseReader, courseDocuments } from "./courseReader.js";

const TONE_LABELS = {
  strong: "Strong",
  review: "Review",
  weak: "Weak",
  unassessed: "Not assessed"
};

const TONE_LED = {
  strong: "emerald",
  review: "ochre",
  weak: "vermilion",
  unassessed: "slate"
};

const KIND_LABELS = {
  flashcards: "Flashcards",
  exercise: "Exercise",
  exam: "Mock Exam",
  explain: "Explain",
  reading: "Reading"
};

const RESOURCE_LABELS = {
  slides: "Slides",
  exercises: "Exercises",
  notes: "Notes"
};

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

function overlapScore(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setB = new Set(tokensB);
  let hits = 0;
  for (const t of tokensA) if (setB.has(t)) hits++;
  return hits;
}

function normalizePriorityTier(prio) {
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

function formatKindLabel(kind) {
  const k = String(kind || "").toLowerCase();
  if (KIND_LABELS[k]) return KIND_LABELS[k];
  if (!k) return "Study";
  return k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ");
}

function isPastLocalDate(isoDate) {
  if (!isoDate) return false;
  const parts = String(isoDate).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return false;
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return target < today;
}

function countdownMeta(isoDate) {
  if (!isoDate) return { label: S.lt.home.noExam, tone: "slate", ledTone: "slate", pulse: false, days: null };
  if (isPastLocalDate(isoDate)) {
    return { label: `Past exam · ${fmtDate(isoDate, { day: "numeric", month: "short" })}`, tone: "past", ledTone: "slate", pulse: false, days: 0 };
  }
  const days = daysUntil(isoDate);
  if (days === null) return { label: S.lt.home.noExam, tone: "slate", ledTone: "slate", pulse: false, days: null };
  const dateShort = fmtDate(isoDate, { day: "numeric", month: "short" });
  if (days === 0) return { label: `Exam today · ${dateShort}`, tone: "urgent", ledTone: "vermilion", pulse: true, days: 0 };
  if (days === 1) return { label: `1d left · ${dateShort}`, tone: "urgent", ledTone: "vermilion", pulse: true, days: 1 };
  if (days <= 7) return { label: `${days}d left · ${dateShort}`, tone: "urgent", ledTone: "vermilion", pulse: false, days };
  return { label: `${days}d until exam · ${dateShort}`, tone: "cobalt", ledTone: "cobalt", pulse: false, days };
}

function weekHasEvidence(week) {
  if (!week) return false;
  return Boolean(week.hasMastery || week.items.some((it) => it.completed) || week.readinessPct > 0);
}

function weekTone(week) {
  return masteryTone(week?.readinessPct, { assessed: weekHasEvidence(week) });
}

function planHasEvidence(plan, currentPct) {
  if (!plan) return false;
  return Boolean(
    plan.assessed
    || currentPct > 0
    || plan.weeks.some((w) => weekHasEvidence(w))
  );
}

function computeWeekCounts(week) {
  const items = Array.isArray(week?.items) ? week.items : [];
  const total = items.length;
  const done = items.filter((it) => Boolean(it.completed)).length;
  return { done, total };
}

function coachBriefFor({ assessed, pct, forecastPct, examDate, topFocus, weeks }) {
  if (!assessed) {
    if (topFocus) {
      return `Clean Day-1 baseline — no red scores before you begin. Start "${topFocus.title}" below to log your first readiness signal.`;
    }
    return "Clean Day-1 baseline — complete your first study block, explain session, or flashcard review to calibrate live readiness.";
  }
  const forecastBit = forecastPct != null
    ? `Projected ${forecastPct}% exam-day recall${examDate ? ` on ${fmtDate(examDate, { day: "numeric", month: "short" })}` : ""}. `
    : "";
  if (pct >= 75) {
    return `${forecastBit}Strong exam trajectory — keep recall sharp with timed mock drills and spaced reviews.`;
  }
  const weakest = [...(weeks || [])]
    .filter((w) => weekHasEvidence(w))
    .sort((a, b) => a.readinessPct - b.readinessPct)[0];
  if (pct >= 45) {
    return `${forecastBit}Steady momentum.${weakest ? ` Clearing Week ${weakest.weekNum} (${weakest.title}) gives the fastest gain.` : " Clear today's focus to push into the strong band."}`;
  }
  return `${forecastBit}Focus on one high-impact block at a time${weakest ? ` — Week ${weakest.weekNum} has the biggest upside right now.` : "."}`;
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
      courseId,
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
        hasMastery: Boolean(w.hasMastery),
        items,
        readinessPct: basePct
      };
    });

    const overallPct =
      src.readinessPct !== undefined && src.readinessPct !== null
        ? clampPct(src.readinessPct)
        : normalizedWeeks.length
          ? clampPct(normalizedWeeks.reduce((s, w) => s + w.readinessPct, 0) / normalizedWeeks.length)
          : 0;

    return {
      ...src,
      examDate: src.examDate ? String(src.examDate).slice(0, 10) : null,
      assessed: Boolean(src.assessed || normalizedWeeks.some((w) => w.hasMastery)),
      readinessPct: overallPct,
      weeks: normalizedWeeks,
      todayFocus: todayFocus.map((it, idx) => ({
        ...it,
        id: String(it.id ?? `focus-${idx}`),
        completed: Boolean(it.completed)
      }))
    };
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
            if (plan && plan.weeks.length) await load();
            else {
              generating = false;
              genBtn.disabled = false;
              genBtn.textContent = "Generate from Uploaded Materials";
              errEl.textContent = "Upload course files or sync Moodle weeks first to generate a study plan.";
              errEl.hidden = false;
            }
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
        class: "btn primary instrument sp-sync-empty-btn",
        onclick: () => triggerMoodleSync()
      },
      "Sync Demo EPFL Moodle"
    );

    root.replaceChildren(
      h(
        "div",
        { class: "sp-empty lt-card" },
        h("div", { class: "sp-empty-mascot" }, profHooSvg(52)),
        eyebrow("EXAM-READINESS LAUNCHPAD"),
        h("h2", { class: "sp-empty-title" }, "Build your exam-readiness plan"),
        h(
          "p",
          { class: "sp-empty-coach" },
          "Sync your weekly EPFL Moodle syllabus, or generate a personalized focus queue from your uploaded slides and exercises."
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
        { class: "sp-error-card lt-card" },
        h("p", { class: "view-error" }, explainError(err)),
        h("button", { type: "button", class: "btn primary instrument", onclick: () => load() }, "Retry")
      )
    );
  }

  function renderPlan(plan, { cards = [], moodleWeeks = [], mapTopics = [], docs = [] } = {}) {
    let currentReadiness = clampPct(plan.readinessPct);
    let selectedWeekNum = null;
    let regenerating = false;
    let savingDate = false;

    const moodleByWeek = new Map(moodleWeeks.map((mw) => [mw.weekNum, mw]));
    const weekByNum = new Map(plan.weeks.map((w) => [w.weekNum, w]));

    // Precompute course-map topic weights & prerequisite dependents for grounded AI rationale pills.
    const dependentsByTopic = new Map();
    for (const t of mapTopics) {
      for (const pre of t.prerequisites || []) {
        dependentsByTopic.set(pre, (dependentsByTopic.get(pre) || 0) + 1);
      }
    }
    const avgWeight = mapTopics.length
      ? mapTopics.reduce((s, t) => s + (Number(t.weight) || 0), 0) / mapTopics.length
      : 0;

    function matchTopic(text, fallbackTopics = []) {
      if (!mapTopics.length) return null;
      const needle = `${text || ""} ${fallbackTopics.join(" ")}`.toLowerCase();
      const exact = mapTopics.find((t) => needle.includes(String(t.name || "").toLowerCase()));
      if (exact) return exact;
      const tokens = tokenize(needle);
      let best = null;
      let bestScore = 0;
      for (const t of mapTopics) {
        const sc = overlapScore(tokens, tokenize(`${t.name} ${t.summary || ""}`));
        if (sc > bestScore) {
          bestScore = sc;
          best = t;
        }
      }
      return bestScore > 0 ? best : null;
    }

    function findWeekDocument(weekNum) {
      const w = weekByNum.get(weekNum);
      if (!w || !docs.length) return null;
      const titleLower = String(w.title || "").toLowerCase();
      // 1. Direct Moodle document match by week title or "Week N" filename prefix
      const exactMoodle = docs.find((d) =>
        d.source === "moodle" && (
          String(d.title || "").toLowerCase() === titleLower
          || new RegExp(`^week\\s+${weekNum}\\b`, "i").test(String(d.filename || ""))
        ));
      if (exactMoodle) return exactMoodle;
      // 2. Match via course-map topic linked docs
      const topic = matchTopic(w.title, w.topics);
      if (topic?.docs?.length) {
        const linked = docs.find((d) => topic.docs.includes(d.id));
        if (linked) return linked;
      }
      // 3. Token overlap across ready documents
      const wTokens = tokenize(`${w.title} ${(w.topics || []).join(" ")}`);
      let best = null;
      let bestScore = 0;
      for (const d of docs) {
        const sc = overlapScore(wTokens, tokenize(`${d.title || ""} ${d.filename || ""}`));
        if (sc > bestScore) {
          bestScore = sc;
          best = d;
        }
      }
      return bestScore > 0 ? best : docs[0] || null;
    }

    function countDueCardsForWeek(week) {
      if (!cards.length || !week) return 0;
      const now = Date.now();
      const wTokens = tokenize(`${week.title} ${(week.topics || []).join(" ")}`);
      if (!wTokens.length) return 0;
      return cards.filter((c) => {
        if (c.suspended) return false;
        const isDue = !c.dueAt || c.dueAt <= now;
        if (!isDue) return false;
        return overlapScore(wTokens, tokenize(`${c.topicName || ""} ${c.front || ""}`)) > 0;
      }).length;
    }

    // Grounded AI rationale pills for Today's Focus cards (max 2 crisp tags per card).
    function rationalesFor(item) {
      const pills = [];
      const w = weekByNum.get(item.weekNum);
      const topic = matchTopic(item.title, w?.topics || []);
      const kind = String(item.kind || "").toLowerCase();
      const prioTier = normalizePriorityTier(item.priority);
      const days = plan.examDate && !isPastLocalDate(plan.examDate) ? daysUntil(plan.examDate) : null;

      if (kind === "flashcards" || (w && countDueCardsForWeek(w) > 0)) {
        pills.push({ label: "Due for recall", tone: "cobalt" });
      }
      if (kind === "exam" || (topic && Number(topic.weight) >= Math.max(0.12, avgWeight * 1.15)) || (prioTier === "high" && days != null && days <= 21)) {
        pills.push({ label: "High exam weight", tone: "vermilion" });
      }
      if (
        (topic && (dependentsByTopic.get(topic.id) || 0) > 0 && (!w?.hasMastery || w.readinessPct < 70))
        || (w?.hasMastery && w.readinessPct < 55)
        || kind === "explain"
      ) {
        pills.push({ label: "Prerequisite gap", tone: "ochre" });
      }
      if (!pills.length) {
        if (days != null && days <= 14) pills.push({ label: `Exam in ${days}d`, tone: "vermilion" });
        else if (kind === "reading") pills.push({ label: "Core concept", tone: "slate" });
        else pills.push({ label: "Recommended next", tone: "cobalt" });
      }
      return pills.slice(0, 2);
    }

    // Embedded Course Reader for opening week notes / Moodle resources inline without 404s.
    const drawerReaderSlot = h("div", { class: "sp-drawer-reader", hidden: true });
    const studyReader = createCourseReader({
      getCourseId: () => courseId,
      onAsk: (ref) => launchWhiteboard({
        courseId,
        prompt: ref.kind === "slide"
          ? `Help me understand "${ref.documentTitle || "this slide"}" (p. ${ref.page}${ref.title ? `: ${ref.title}` : ""}) step by step.`
          : `Help me understand the key ideas from "${ref.documentTitle || ref.title || "these notes"}" step by step.`,
        mode: "ask",
        from: "study-plan",
        openWhiteboard,
        go
      }),
      onClose: () => {
        drawerReaderSlot.hidden = true;
      }
    });
    drawerReaderSlot.append(studyReader.el);

    function openWeekNotes(weekNum, { resource = null } = {}) {
      if (selectedWeekNum !== weekNum) selectWeek(weekNum, { scroll: true });
      const doc = findWeekDocument(weekNum);
      drawerReaderSlot.hidden = false;
      if (resource?.contentText) {
        const md = [
          resource.url ? `[Open on Moodle](${resource.url})` : "",
          resource.contentText
        ].filter(Boolean).join("\n\n");
        studyReader.openText({ title: resource.title, text: md, documentId: doc?.id || null });
      } else if (doc) {
        studyReader.open({ documentId: doc.id, page: 1, documentTitle: doc.title || doc.filename });
      } else {
        const w = weekByNum.get(weekNum);
        const mw = moodleByWeek.get(weekNum);
        const lines = (mw?.items || []).map((it) => `### ${it.title}\n${it.contentText || ""}`).join("\n\n");
        if (lines.trim()) {
          studyReader.openText({ title: w?.title || `Week ${weekNum}`, text: lines });
        } else {
          drawerReaderSlot.hidden = true;
          if (typeof selectTab === "function") selectTab("materials");
          else if (typeof go === "function") go(`#/c/${courseId}/materials`);
          return;
        }
      }
      drawerReaderSlot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function launchTask(item) {
      if (!item) {
        if (typeof selectTab === "function") selectTab("practice");
        else if (typeof go === "function") go(`#/c/${courseId}/practice`);
        return;
      }
      const kind = String(item.kind || "").toLowerCase();
      const actionTab = String(item.actionTab || "").toLowerCase();
      const w = weekByNum.get(item.weekNum);
      const topic = matchTopic(item.title, w?.topics || []);
      const topicId = topic?.id || null;
      const topicName = topic?.name || w?.topics?.[0] || w?.title || item.title;

      if (kind === "flashcards" || actionTab === "flashcards") {
        const hash = `#c=${encodeURIComponent(courseId)}${topicId ? `&topicId=${encodeURIComponent(topicId)}` : ""}&from=study-plan`;
        location.href = `review.html${hash}`;
        return;
      }
      if (kind === "exam" || actionTab === "practice") {
        if (typeof selectTab === "function") selectTab("practice");
        else if (typeof go === "function") go(`#/c/${courseId}/practice`);
        return;
      }
      if (kind === "explain") {
        launchWhiteboard({
          courseId,
          prompt: "",
          mode: "explain",
          topicId,
          topicName,
          from: "study-plan",
          taskId: item.id,
          openWhiteboard: openExplain || openWhiteboard,
          go
        });
        return;
      }
      if (kind === "exercise" || actionTab === "notebooks") {
        const weekCtx = w ? `Week ${w.weekNum} (${w.title})` : `Week ${item.weekNum}`;
        launchWhiteboard({
          courseId,
          prompt: `Let's work through "${item.title}" from ${weekCtx} step by step. Guide me with Socratic hints without giving away the final answer.`,
          mode: "ask",
          topicId,
          topicName,
          from: "study-plan",
          taskId: item.id,
          openWhiteboard,
          go
        });
        return;
      }
      if (kind === "reading") {
        openWeekNotes(item.weekNum);
        return;
      }
      const targetTab = actionTab === "map" ? "map" : "materials";
      if (typeof selectTab === "function") selectTab(targetTab);
      else if (typeof go === "function") go(`#/c/${courseId}/${targetTab}`);
    }

    function actionLabelFor(item) {
      const kind = String(item?.kind || "").toLowerCase();
      const actionTab = String(item?.actionTab || "").toLowerCase();
      if (kind === "flashcards" || actionTab === "flashcards") return "Review Cards →";
      if (kind === "exam" || actionTab === "practice") return "Mock Exam →";
      if (kind === "explain") return "Explain to Prof Hoo →";
      if (kind === "exercise" || actionTab === "notebooks") return "Open Whiteboard →";
      if (kind === "reading") return "Read Notes →";
      return actionTab === "map" ? "Open Course Map →" : "Open Materials →";
    }

    // --- State registries linking Today's Focus, Weekly Matrix cards, and Week Command Drawer ---
    const itemMap = new Map(); // id -> { items: [obj...], weekNum, bindings: [{ row, checkbox }], pending }
    const weekCardMap = new Map(); // weekNum -> { week, card, cardPct, cardCount, cardFill, cardStatusPill }

    function registerItemObj(item) {
      const id = String(item.id);
      if (!itemMap.has(id)) {
        itemMap.set(id, { items: [], weekNum: item.weekNum, bindings: [], pending: false });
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
          .flatMap((w) => w.items.map((it) => ({ ...it, weekTitle: w.title, _weekReadiness: w.readinessPct })))
          .filter((it) => !it.completed)
          .sort((a, b) => {
            const pa = PRIORITY_RANK[normalizePriorityTier(a.priority) || "medium"] ?? 1;
            const pb = PRIORITY_RANK[normalizePriorityTier(b.priority) || "medium"] ?? 1;
            if (pa !== pb) return pa - pb;
            return (a._weekReadiness ?? 50) - (b._weekReadiness ?? 50);
          })
          .slice(0, 4);

    for (const it of focusItems) registerItemObj(it);

    // --- 1. Elevated Prof Hoo Focus Launchpad Hero (.sp-hero.lt-card) ---
    const ringSlot = h("div", { class: "sp-ring-slot" });
    const gaugeMetaSlot = h("div", { class: "sp-gauge-meta" });
    const coachBriefEl = h("p", { class: "sp-coach-brief" });
    const countdownPill = h("span", { class: "sp-countdown-pill" });
    const dateSaved = savedBadge();

    const primaryCtaBtn = h("button", { type: "button", class: "btn primary instrument sp-primary-cta" });
    const primarySubEl = h("span", { class: "sp-primary-sub" });

    function getTopPendingFocus() {
      return focusItems.find((it) => !it.completed)
        || plan.weeks.flatMap((w) => w.items).find((it) => !it.completed)
        || null;
    }

    function paintHeroGaugeAndBrief() {
      const assessed = planHasEvidence(plan, currentReadiness);
      const tone = assessed ? masteryTone(currentReadiness, { assessed: true }) : "unassessed";
      const forecast = recallForecast(cards, plan.examDate);
      const forecastPct = forecast != null ? Math.round(forecast * 100) : null;

      ringSlot.replaceChildren(
        ring({
          pct: assessed ? currentReadiness : 0,
          size: 112,
          stroke: 8,
          tone,
          label: assessed ? `${currentReadiness}%` : "—",
          sub: assessed ? "Ready" : "New",
          inner: forecastPct != null ? { pct: forecastPct, tone: "cobalt" } : null,
          className: "sp-hero-ring"
        })
      );

      if (forecastPct != null) {
        const onLabel = plan.examDate ? fmtDate(plan.examDate, { day: "numeric", month: "short" }) : "exam day";
        gaugeMetaSlot.replaceChildren(
          h("span", { class: "sp-forecast-pill" },
            led("cobalt"),
            `FSRS ${onLabel}: `,
            h("strong", { class: "num" }, `${forecastPct}%`))
        );
      } else if (!assessed) {
        gaugeMetaSlot.replaceChildren(
          h("span", { class: "sp-unassessed-pill" }, led("slate"), S.lt.map.unassessed)
        );
      } else {
        gaugeMetaSlot.replaceChildren(
          h("span", { class: "sp-unassessed-pill" }, led(TONE_LED[tone]), TONE_LABELS[tone])
        );
      }

      const topFocus = getTopPendingFocus();
      coachBriefEl.textContent = coachBriefFor({
        assessed,
        pct: currentReadiness,
        forecastPct,
        examDate: plan.examDate,
        topFocus,
        weeks: plan.weeks
      });

      if (topFocus) {
        const mins = topFocus.estMinutes ? ` (${topFocus.estMinutes}m)` : "";
        primaryCtaBtn.textContent = `Start Next Focus Block${mins} →`;
        primaryCtaBtn.onclick = () => launchTask(topFocus);
        primarySubEl.textContent = `W${topFocus.weekNum} · ${topFocus.title}`;
        primarySubEl.hidden = false;
      } else {
        primaryCtaBtn.textContent = "Run Timed Mock Exam →";
        primaryCtaBtn.onclick = () => launchTask(null);
        primarySubEl.textContent = "All focus blocks complete — stay sharp with a mock exam.";
        primarySubEl.hidden = false;
      }
    }

    function paintCountdown(isoDate) {
      const meta = countdownMeta(isoDate);
      countdownPill.className = `sp-countdown-pill tone-${meta.tone}`;
      countdownPill.replaceChildren(led(meta.ledTone, meta.pulse), h("span", { class: "num" }, meta.label));
    }

    const dateInput = h("input", {
      type: "date",
      class: "sp-date-input num",
      "aria-label": "Exam date",
      value: plan.examDate || "",
      oninput: () => {
        const val = dateInput.value || null;
        paintCountdown(val);
      },
      onchange: async () => {
        if (savingDate) return;
        const prev = plan.examDate;
        const nextVal = dateInput.value || null;
        if (nextVal === prev) return;
        savingDate = true;
        plan.examDate = nextVal;
        paintCountdown(nextVal);
        paintHeroGaugeAndBrief();
        try {
          const updated = await api(`/api/courses/${encodeURIComponent(courseId)}/study-plan`, {
            method: "PATCH",
            body: { examDate: nextVal }
          });
          plan.examDate = updated?.examDate ? String(updated.examDate).slice(0, 10) : nextVal;
          dateInput.value = plan.examDate || "";
          paintCountdown(plan.examDate);
          paintHeroGaugeAndBrief();
          dateSaved.show();
        } catch (err) {
          plan.examDate = prev;
          dateInput.value = prev || "";
          paintCountdown(prev);
          paintHeroGaugeAndBrief();
          flash(`Could not save exam date: ${explainError(err)}`, "error");
        } finally {
          savingDate = false;
        }
      }
    });
    dateInput.value = plan.examDate || "";
    paintCountdown(plan.examDate);

    const syncMoodleBtn = h(
      "button",
      {
        type: "button",
        class: "btn small ghost sp-sync-btn",
        onclick: () => triggerMoodleSync(dateInput.value || plan.examDate)
      },
      "Sync Moodle Weeks"
    );

    const regenBtn = h(
      "button",
      {
        type: "button",
        class: "btn small ghost sp-regen-btn",
        onclick: async () => {
          if (regenerating) return;
          regenerating = true;
          regenBtn.disabled = true;
          regenBtn.textContent = "Regenerating…";
          try {
            const res = await api(`/api/courses/${encodeURIComponent(courseId)}/study-plan/generate`, {
              method: "POST",
              body: { examDate: dateInput.value || plan.examDate || defaultExamDateIso(28) }
            });
            const updated = normalizePlan(res);
            flash("Study plan regenerated.");
            if (updated) renderPlan(updated, { cards, moodleWeeks, mapTopics, docs });
            else await load();
          } catch (err) {
            regenerating = false;
            regenBtn.disabled = false;
            regenBtn.textContent = "Regenerate Plan";
            flash(explainError(err), "error");
          }
        }
      },
      "Regenerate Plan"
    );

    const hero = h(
      "header",
      { class: "sp-hero lt-card" },
      h("div", { class: "sp-hero-gauge" }, ringSlot, gaugeMetaSlot),
      h(
        "div",
        { class: "sp-hero-main" },
        h("div", { class: "sp-hero-eyebrow" }, profHooSvg(22), eyebrow("PROF HOO FOCUS LAUNCHPAD · FSRS-5")),
        h("h2", { class: "sp-hero-title" }, plan.courseTitle || "Exam-readiness plan"),
        coachBriefEl,
        h(
          "div",
          { class: "sp-date-row" },
          h("label", { class: "sp-date-label" }, "Exam date", dateInput),
          countdownPill,
          dateSaved
        )
      ),
      h(
        "div",
        { class: "sp-hero-actions" },
        primaryCtaBtn,
        primarySubEl,
        h("div", { class: "sp-secondary-actions" }, syncMoodleBtn, regenBtn)
      )
    );

    // --- Sync helpers for task toggles (zero snap-back!) ---
    const focusSummaryPill = h("span", { class: "sp-focus-summary num" });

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

    function paintWeekCard(weekNum) {
      const ref = weekCardMap.get(weekNum);
      if (!ref) return;
      const { week } = ref;
      const { done, total } = computeWeekCounts(week);
      const tone = weekTone(week);
      const assessed = weekHasEvidence(week);
      const mw = moodleByWeek.get(weekNum);
      const resCount = mw?.items?.length || 0;

      ref.card.className = `sp-week-card lt-card tone-${tone}${selectedWeekNum === weekNum ? " selected" : ""}`;
      ref.cardStatusPill.className = `sp-status-pill tone-${tone}`;
      ref.cardStatusPill.replaceChildren(led(TONE_LED[tone]), TONE_LABELS[tone]);
      ref.cardPct.textContent = assessed ? `${week.readinessPct}%` : "—";
      ref.cardCount.textContent = `${done}/${total} tasks${resCount ? ` · ${resCount} Moodle` : ""}`;
      ref.cardFill.className = `sp-progress-fill tone-${tone}`;
      ref.cardFill.style.width = `${assessed ? week.readinessPct : 0}%`;
    }

    function applyItemCompletedUi(id, completed) {
      const entry = itemMap.get(id);
      if (!entry) return;
      for (const obj of entry.items) obj.completed = completed;
      for (const b of entry.bindings) {
        b.checkbox.checked = completed;
        b.row.classList.toggle("completed", completed);
      }
    }

    function estimateWeekPctAfterToggle(week, prevDone, nextDone, total) {
      if (!(total > 0)) return week.readinessPct;
      if (week.hasMastery) {
        const delta = Math.round(((nextDone - prevDone) / total) * 15);
        return clampPct(week.readinessPct + delta);
      }
      return clampPct((nextDone / total) * 100);
    }

    async function handleToggleItem(item, nextCompleted) {
      const id = String(item.id);
      const entry = itemMap.get(id);
      if (!entry || entry.pending) return;

      const prevCompleted = Boolean(entry.items[0]?.completed);
      if (prevCompleted === nextCompleted) return;

      const prevReadiness = currentReadiness;
      const week = weekByNum.get(entry.weekNum);
      const prevWeekPct = week ? week.readinessPct : null;
      const prevCounts = week ? computeWeekCounts(week) : { done: 0, total: 0 };

      entry.pending = true;
      for (const b of entry.bindings) {
        b.checkbox.disabled = true;
        b.row.setAttribute("aria-busy", "true");
      }

      // Accurate optimistic update matching server formula (no wild jump / snap-back).
      applyItemCompletedUi(id, nextCompleted);
      if (week) {
        const nextCounts = computeWeekCounts(week);
        week.readinessPct = estimateWeekPctAfterToggle(week, prevCounts.done, nextCounts.done, nextCounts.total);
        paintWeekCard(week.weekNum);
      }
      currentReadiness = plan.weeks.length
        ? clampPct(plan.weeks.reduce((s, w) => s + w.readinessPct, 0) / plan.weeks.length)
        : 0;
      paintHeroGaugeAndBrief();
      updateFocusSummary();

      try {
        const res = await api(
          `/api/courses/${encodeURIComponent(courseId)}/study-plan/${encodeURIComponent(id)}`,
          { method: "PATCH", body: { completed: nextCompleted } }
        );
        const confirmed = res?.item?.completed !== undefined ? Boolean(res.item.completed) : nextCompleted;
        applyItemCompletedUi(id, confirmed);

        const sp = res?.studyPlan;
        if (sp && typeof sp.assessed === "boolean") plan.assessed = sp.assessed;
        if (Array.isArray(sp?.weeks)) {
          for (const uw of sp.weeks) {
            const localW = weekByNum.get(uw.weekNum);
            if (!localW) continue;
            localW.readinessPct = clampPct(uw.readinessPct);
            if (uw.hasMastery !== undefined) localW.hasMastery = Boolean(uw.hasMastery);
            paintWeekCard(uw.weekNum);
          }
        } else if (week) {
          paintWeekCard(week.weekNum);
        }

        if (typeof res?.readinessPct === "number") {
          currentReadiness = clampPct(res.readinessPct);
        } else if (typeof sp?.readinessPct === "number") {
          currentReadiness = clampPct(sp.readinessPct);
        }
        paintHeroGaugeAndBrief();
        updateFocusSummary();
        if (selectedWeekNum === entry.weekNum) updateDrawerHeader(selectedWeekNum);
        flash(confirmed ? "Focus item completed ✓" : "Marked incomplete");
      } catch (err) {
        applyItemCompletedUi(id, prevCompleted);
        if (week && prevWeekPct !== null) {
          week.readinessPct = prevWeekPct;
          paintWeekCard(week.weekNum);
        }
        currentReadiness = prevReadiness;
        paintHeroGaugeAndBrief();
        updateFocusSummary();
        if (selectedWeekNum === entry.weekNum) updateDrawerHeader(selectedWeekNum);
        flash(`Could not save progress: ${explainError(err)}`, "error");
      } finally {
        entry.pending = false;
        for (const b of entry.bindings) {
          b.checkbox.disabled = false;
          b.row.removeAttribute("aria-busy");
        }
      }
    }

    // --- 2. Today's Focus Queue (Immediately above the fold!) ---
    function createFocusCard(item, idx) {
      const entry = registerItemObj(item);
      const completed = Boolean(entry.items[0]?.completed);
      const kind = String(item.kind || "reading").toLowerCase();
      const rationales = rationalesFor(item);

      const checkbox = h("input", {
        type: "checkbox",
        class: "sp-checkbox",
        checked: completed,
        "aria-label": `Mark "${item.title || "study task"}" complete`,
        onchange: () => handleToggleItem(item, checkbox.checked)
      });
      checkbox.checked = completed;

      const card = h(
        "article",
        { class: `sp-focus-card lt-card${completed ? " completed" : ""}${idx === 0 && !completed ? " is-top" : ""}` },
        h(
          "div",
          { class: "sp-focus-top" },
          h(
            "label",
            { class: "sp-task-check" },
            checkbox,
            h("span", { class: "sp-checkbox-box", "aria-hidden": "true" })
          ),
          h(
            "div",
            { class: "sp-focus-body" },
            h(
              "div",
              { class: "sp-rationale-row" },
              rationales.map((r) => h("span", { class: `sp-rationale-pill tone-${r.tone}` }, r.label)),
              h("span", { class: "sp-meta-tag week num" }, `W${item.weekNum}`),
              h("span", { class: `sp-meta-tag kind-${kind}` }, formatKindLabel(kind)),
              item.estMinutes ? h("span", { class: "sp-meta-tag mins num" }, `${item.estMinutes} min`) : null
            ),
            h("h4", { class: "sp-focus-title" }, item.title || "Study block")
          )
        ),
        h(
          "div",
          { class: "sp-focus-foot" },
          item.weekTitle ? h("span", { class: "sp-focus-week-title muted" }, item.weekTitle) : h("span", {}),
          h(
            "button",
            {
              type: "button",
              class: `btn small ${idx === 0 ? "primary" : ""} sp-focus-cta`.trim(),
              onclick: () => launchTask(item)
            },
            actionLabelFor(item)
          )
        )
      );

      entry.bindings.push({ row: card, checkbox });
      return card;
    }

    updateFocusSummary();
    const focusContent = focusItems.length
      ? h("div", { class: "sp-focus-grid" }, focusItems.map((it, i) => createFocusCard(it, i)))
      : h(
          "div",
          { class: "sp-focus-done lt-card" },
          profHooSvg(28),
          h("p", {}, "All scheduled focus items are complete. Launch a timed mock exam or drill due flashcards to stay sharp.")
        );

    const focusSection = h(
      "section",
      { class: "sp-focus-section" },
      h(
        "div",
        { class: "sp-section-head" },
        h(
          "div",
          { class: "sp-section-head-copy" },
          eyebrow("PRIORITY QUEUE"),
          h("h3", { class: "sp-section-title" }, "Today's focus")
        ),
        focusSummaryPill
      ),
      focusContent
    );

    // --- 3. Interactive Master-Detail Weekly Matrix + Inline Week Command Drawer ---
    const weekGrid = h("div", { class: "sp-week-grid" });
    const weekDrawer = h("section", { class: "sp-week-drawer lt-card", hidden: true, "aria-live": "polite" });
    let drawerStatusEl = null;
    let drawerCountEl = null;
    let drawerChecklistHead = null;

    function updateDrawerHeader(weekNum) {
      const w = weekByNum.get(weekNum);
      if (!w || !drawerStatusEl) return;
      const tone = weekTone(w);
      const { done, total } = computeWeekCounts(w);
      const assessed = weekHasEvidence(w);
      drawerStatusEl.className = `sp-status-pill tone-${tone}`;
      drawerStatusEl.replaceChildren(led(TONE_LED[tone]), `${TONE_LABELS[tone]}${assessed ? ` · ${w.readinessPct}%` : ""}`);
      if (drawerCountEl) drawerCountEl.textContent = `${done}/${total} tasks done`;
      if (drawerChecklistHead) drawerChecklistHead.textContent = `Study Checklist (${done}/${total})`;
    }

    function createDrawerTaskRow(item) {
      const entry = registerItemObj(item);
      const completed = Boolean(entry.items[0]?.completed);
      const kind = String(item.kind || "reading").toLowerCase();

      const checkbox = h("input", {
        type: "checkbox",
        class: "sp-checkbox",
        checked: completed,
        "aria-label": `Mark "${item.title || "study task"}" complete`,
        onchange: () => handleToggleItem(item, checkbox.checked)
      });
      checkbox.checked = completed;

      const row = h(
        "li",
        { class: `sp-task-row${completed ? " completed" : ""}` },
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
          h(
            "div",
            { class: "sp-task-meta" },
            h("span", { class: `sp-meta-tag kind-${kind}` }, formatKindLabel(kind)),
            item.estMinutes ? h("span", { class: "sp-meta-tag mins num" }, `${item.estMinutes} min`) : null
          )
        ),
        h(
          "div",
          { class: "sp-task-action" },
          h(
            "button",
            { type: "button", class: "btn small sp-action-btn", onclick: () => launchTask(item) },
            actionLabelFor(item)
          )
        )
      );

      entry.bindings.push({ row, checkbox });
      return row;
    }

    function detachDrawerBindings() {
      for (const entry of itemMap.values()) {
        entry.bindings = entry.bindings.filter((b) => !weekDrawer.contains(b.row));
      }
    }

    function renderWeekDrawer(weekNum) {
      detachDrawerBindings();
      drawerReaderSlot.hidden = true;
      const w = weekByNum.get(weekNum);
      if (!w) {
        weekDrawer.hidden = true;
        return;
      }
      const mw = moodleByWeek.get(weekNum);
      const moodleItems = Array.isArray(mw?.items) ? mw.items : [];
      const topic = matchTopic(w.title, w.topics);
      const primaryTopicId = topic?.id || null;
      const primaryTopicName = topic?.name || w.topics[0] || w.title;
      const tone = weekTone(w);
      const assessed = weekHasEvidence(w);
      const { done, total } = computeWeekCounts(w);

      drawerStatusEl = h(
        "span",
        { class: `sp-status-pill tone-${tone}` },
        led(TONE_LED[tone]),
        `${TONE_LABELS[tone]}${assessed ? ` · ${w.readinessPct}%` : ""}`
      );
      drawerCountEl = h("span", { class: "sp-drawer-count num" }, `${done}/${total} tasks done`);

      const openWbWeek = () => launchWhiteboard({
        courseId,
        prompt: `Help me master Week ${w.weekNum} (${w.title})${w.topics.length ? ` — especially ${w.topics.join(", ")}` : ""}. Start by testing my intuition with one concise question.`,
        mode: "ask",
        topicId: primaryTopicId,
        topicName: primaryTopicName,
        from: "study-plan",
        openWhiteboard,
        go
      });

      const explainWeek = () => launchWhiteboard({
        courseId,
        prompt: "",
        mode: "explain",
        topicId: primaryTopicId,
        topicName: primaryTopicName,
        from: "study-plan",
        openWhiteboard: openExplain || openWhiteboard,
        go
      });

      // Moodle resources (or matched course documents when no Moodle sync exists)
      const matchedDoc = findWeekDocument(weekNum);
      const resourceRows = moodleItems.length
        ? moodleItems.map((resItem) => {
            const typeKey = String(resItem.type || "notes").toLowerCase();
            const resTopic = matchTopic(resItem.title, w.topics);
            return h(
              "li",
              { class: "sp-resource-row" },
              h(
                "div",
                { class: "sp-resource-info" },
                h("span", { class: `sp-resource-type type-${typeKey}` }, RESOURCE_LABELS[typeKey] || typeKey),
                resItem.url
                  ? h("a", { class: "sp-resource-title sp-resource-link", href: resItem.url, target: "_blank", rel: "noopener" }, resItem.title)
                  : h("span", { class: "sp-resource-title" }, resItem.title)
              ),
              h(
                "div",
                { class: "sp-resource-actions" },
                h("button", {
                  type: "button",
                  class: "btn small ghost",
                  onclick: () => openWeekNotes(weekNum, { resource: resItem })
                }, "Read Notes"),
                h("button", {
                  type: "button",
                  class: "btn small ghost",
                  onclick: () => launchWhiteboard({
                    courseId,
                    prompt: `Help me work through "${resItem.title}" (Week ${w.weekNum}: ${w.title}) step by step without spoiling the final answer.${resItem.contentText ? `\n\nContext:\n${resItem.contentText.slice(0, 400)}` : ""}`,
                    mode: "ask",
                    topicId: resTopic?.id || primaryTopicId,
                    topicName: resTopic?.name || primaryTopicName,
                    from: "study-plan",
                    openWhiteboard,
                    go
                  })
                }, "Open on Whiteboard"),
                h("button", {
                  type: "button",
                  class: "btn small ghost",
                  onclick: () => launchWhiteboard({
                    courseId,
                    mode: "explain",
                    topicId: resTopic?.id || primaryTopicId,
                    topicName: resTopic?.name || resItem.title,
                    from: "study-plan",
                    openWhiteboard: openExplain || openWhiteboard,
                    go
                  })
                }, "Explain to Prof Hoo")
              )
            );
          })
        : matchedDoc
          ? [
              h(
                "li",
                { class: "sp-resource-row" },
                h(
                  "div",
                  { class: "sp-resource-info" },
                  h("span", { class: "sp-resource-type type-slides" }, matchedDoc.source === "moodle" ? "Moodle" : "Course doc"),
                  h("span", { class: "sp-resource-title" }, matchedDoc.title || matchedDoc.filename)
                ),
                h(
                  "div",
                  { class: "sp-resource-actions" },
                  h("button", { type: "button", class: "btn small ghost", onclick: () => openWeekNotes(weekNum) }, "Read Notes"),
                  h("button", { type: "button", class: "btn small ghost", onclick: openWbWeek }, "Open on Whiteboard"),
                  h("button", { type: "button", class: "btn small ghost", onclick: explainWeek }, "Explain to Prof Hoo")
                )
              )
            ]
          : [];

      drawerChecklistHead = h("h5", { class: "sp-drawer-subhead" }, `Study Checklist (${done}/${total})`);
      const taskList = w.items.length
        ? h("ul", { class: "sp-task-list" }, w.items.map((it) => createDrawerTaskRow(it)))
        : h("p", { class: "sp-empty-week" }, "No study tasks scheduled for this week yet.");

      weekDrawer.replaceChildren(
        h(
          "div",
          { class: "sp-drawer-head" },
          h(
            "div",
            { class: "sp-drawer-head-main" },
            eyebrow(`WEEK ${String(w.weekNum).padStart(2, "0")} COMMAND DRAWER`),
            h("h4", { class: "sp-drawer-title" }, w.title),
            h("div", { class: "sp-drawer-badges" }, drawerStatusEl, drawerCountEl)
          ),
          h(
            "div",
            { class: "sp-drawer-actions" },
            h("button", { type: "button", class: "btn small primary instrument", onclick: openWbWeek }, "Open on Whiteboard"),
            h("button", { type: "button", class: "btn small", onclick: () => openWeekNotes(weekNum) }, "Read Notes"),
            h("button", { type: "button", class: "btn small", onclick: explainWeek }, "Explain to Prof Hoo"),
            h("button", {
              type: "button",
              class: "icon-btn small",
              "aria-label": S.ui.close,
              onclick: () => selectWeek(weekNum, { scroll: false })
            }, "×")
          )
        ),
        w.topics.length
          ? h(
              "div",
              { class: "sp-drawer-topics" },
              w.topics.map((tName) => {
                const mt = matchTopic(tName, []);
                return h(
                  "button",
                  {
                    type: "button",
                    class: "sp-topic-chip interactive",
                    title: `Explain "${tName}" to Prof Hoo`,
                    onclick: () => launchWhiteboard({
                      courseId,
                      mode: "explain",
                      topicId: mt?.id || null,
                      topicName: mt?.name || tName,
                      from: "study-plan",
                      openWhiteboard: openExplain || openWhiteboard,
                      go
                    })
                  },
                  tName
                );
              })
            )
          : null,
        h(
          "div",
          { class: "sp-drawer-grid" },
          h(
            "div",
            { class: "sp-drawer-col" },
            h("h5", { class: "sp-drawer-subhead" }, `Moodle & Course Resources${resourceRows.length ? ` (${resourceRows.length})` : ""}`),
            resourceRows.length
              ? h("ul", { class: "sp-drawer-resources" }, resourceRows)
              : h("p", { class: "sp-empty-week" }, "No linked Moodle items yet — upload slides in Materials or sync Moodle weeks.")
          ),
          h(
            "div",
            { class: "sp-drawer-col" },
            drawerChecklistHead,
            taskList
          )
        ),
        drawerReaderSlot
      );
      weekDrawer.hidden = false;
    }

    function selectWeek(weekNum, { scroll = true } = {}) {
      selectedWeekNum = selectedWeekNum === weekNum ? null : weekNum;
      for (const [wNum, ref] of weekCardMap.entries()) {
        const isSel = selectedWeekNum === wNum;
        ref.card.classList.toggle("selected", isSel);
        ref.card.setAttribute("aria-expanded", String(isSel));
      }
      if (selectedWeekNum !== null) {
        renderWeekDrawer(selectedWeekNum);
        if (scroll) weekDrawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        detachDrawerBindings();
        drawerReaderSlot.hidden = true;
        weekDrawer.hidden = true;
      }
    }

    for (const w of plan.weeks) {
      const { done, total } = computeWeekCounts(w);
      const tone = weekTone(w);
      const assessed = weekHasEvidence(w);
      const mw = moodleByWeek.get(w.weekNum);
      const resCount = mw?.items?.length || 0;

      const cardStatusPill = h("span", { class: `sp-status-pill tone-${tone}` }, led(TONE_LED[tone]), TONE_LABELS[tone]);
      const cardPct = h("span", { class: "sp-week-pct num" }, assessed ? `${w.readinessPct}%` : "—");
      const cardCount = h("span", { class: "sp-week-count num" }, `${done}/${total} tasks${resCount ? ` · ${resCount} Moodle` : ""}`);
      const cardFill = h("div", { class: `sp-progress-fill tone-${tone}` });
      cardFill.style.width = `${assessed ? w.readinessPct : 0}%`;

      const card = h(
        "button",
        {
          type: "button",
          class: `sp-week-card lt-card tone-${tone}`,
          "aria-expanded": "false",
          onclick: () => selectWeek(w.weekNum, { scroll: true })
        },
        h(
          "div",
          { class: "sp-week-card-top" },
          h("span", { class: "sp-week-num mono" }, `WEEK ${String(w.weekNum).padStart(2, "0")}`),
          cardStatusPill
        ),
        h("div", { class: "sp-week-title" }, w.title),
        h("div", { class: "sp-week-metrics" }, cardPct, cardCount),
        h("div", { class: "sp-progress-track" }, cardFill),
        w.topics.length
          ? h(
              "div",
              { class: "sp-topics" },
              w.topics.map((t) => h("span", { class: "sp-topic-chip" }, t))
            )
          : null
      );

      weekGrid.append(card);
      weekCardMap.set(w.weekNum, { week: w, card, cardPct, cardCount, cardFill, cardStatusPill });
    }

    const matrixSection = h(
      "section",
      { class: "sp-matrix-section" },
      h(
        "div",
        { class: "sp-section-head" },
        h(
          "div",
          { class: "sp-section-head-copy" },
          eyebrow("MASTER-DETAIL SYLLABUS MATRIX"),
          h("h3", { class: "sp-section-title" }, "Readiness by week"),
          h("span", { class: "sp-section-sub" }, "Click any week to open its Moodle resources, notes & checklist")
        ),
        h(
          "div",
          { class: "sp-legend", "aria-label": "Readiness status legend" },
          h("span", { class: "sp-legend-item strong" }, h("span", { class: "sp-legend-dot" }), "Strong ≥75%"),
          h("span", { class: "sp-legend-item review" }, h("span", { class: "sp-legend-dot" }), "Review 45–74%"),
          h("span", { class: "sp-legend-item weak" }, h("span", { class: "sp-legend-dot" }), "Weak <45%"),
          h("span", { class: "sp-legend-item unassessed" }, h("span", { class: "sp-legend-dot" }), "Not assessed")
        )
      ),
      weekGrid,
      weekDrawer
    );

    paintHeroGaugeAndBrief();
    root.replaceChildren(hero, focusSection, matrixSection);
  }

  async function load() {
    const token = ++loadToken;
    root.replaceChildren(buildSkeleton());
    try {
      const [planData, cardsRes, moodleRes, mapRes, docs] = await Promise.all([
        api(`/api/courses/${encodeURIComponent(courseId)}/study-plan`),
        api(`/api/courses/${encodeURIComponent(courseId)}/cards`).catch(() => ({ cards: [] })),
        api(`/api/courses/${encodeURIComponent(courseId)}/moodle-weeks`).catch(() => ({ weeks: [] })),
        api(`/api/courses/${encodeURIComponent(courseId)}/map`).catch(() => null),
        courseDocuments(courseId).catch(() => [])
      ]);
      if (token !== loadToken) return;
      const plan = normalizePlan(planData);
      if (!plan) renderEmptyState();
      else {
        renderPlan(plan, {
          cards: Array.isArray(cardsRes?.cards) ? cardsRes.cards : [],
          moodleWeeks: Array.isArray(moodleRes?.weeks) ? moodleRes.weeks : [],
          mapTopics: Array.isArray(mapRes?.map?.topics) ? mapRes.map.topics : [],
          docs: Array.isArray(docs) ? docs : []
        });
      }
    } catch (err) {
      if (token !== loadToken) return;
      if (err?.status === 404) renderEmptyState();
      else renderErrorState(err);
    }
  }

  load();
  return root;
}
