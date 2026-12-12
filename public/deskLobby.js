// Spatial Desk Lobby (Home): "a desk at night by the lake".
// Renders the dark-glass capsule header, LED + mono desk telemetry, the illuminated "Resume"
// hero sheet under the desk lamp, and a grid of lit archival-paper course sheets — each carrying
// a mini spine heat ribbon (segment thickness = exam weight, emitted glow = mastery; unassessed
// = hollow dashed slate). Clicking any sheet emits `desk:enter` with its viewport rect so desk.js
// can FLIP-zoom the sheet seamlessly into the Spatial Desk paper.
//
//   renderLobby(root, deps) -> Promise<void>
import { h, led, daysUntil, masteryTone, ago } from "./ui.js";
import { api as apiDefault } from "./api.js";
import { createBrandLockup } from "./brand.js";
import { bus } from "./deskBus.js";
import { S } from "./strings.js";

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const pad2 = (n) => String(Math.max(0, Number(n) || 0)).padStart(2, "0");

let renderSeq = 0;

// ---------- data shaping: honest per-week exam weight + real mastery evidence ----------

function buildCourseModel(course, { plan = null, map = null, mastery = null, dueCount = 0 } = {}) {
  const planWeeks = Array.isArray(plan?.weeks) ? plan.weeks : [];
  const mapTopics = Array.isArray(map?.map?.topics) ? map.map.topics : [];
  const masteryTopics = (Array.isArray(mastery?.topics) ? mastery.topics : []).filter(
    (m) => m && (m.evidence ?? 1) > 0 && Number.isFinite(Number(m.score))
  );

  // Base weeks from study plan, falling back to course map topics when no plan weeks exist.
  let weeks;
  if (planWeeks.length) {
    weeks = planWeeks.map((w, i) => ({
      num: Number(w.weekNum) || i + 1,
      title: String(w.title || `Week ${i + 1}`).trim(),
      topicNames: Array.isArray(w.topics) ? w.topics.map((t) => String(t || "").trim()).filter(Boolean) : [],
      matchedTopics: [],
      weight: 0,
      weightPct: null,
      thickness: 9,
      pct: null,
      assessed: false,
      tone: "unassessed"
    }));
  } else if (mapTopics.length) {
    weeks = mapTopics.map((t, i) => ({
      num: i + 1,
      title: String(t.name || `Topic ${i + 1}`).trim(),
      topicNames: t.name ? [String(t.name).trim()] : [],
      matchedTopics: [t],
      weight: Math.max(0, Number(t.weight) || 0),
      weightPct: null,
      thickness: 9,
      pct: null,
      assessed: false,
      tone: "unassessed"
    }));
  } else {
    weeks = [];
  }
  weeks.sort((a, b) => a.num - b.num);

  // Map topics -> weeks (for exam share weight and topicId linkage).
  if (planWeeks.length && mapTopics.length) {
    const byTitle = new Map(weeks.map((w) => [norm(w.title), w]));
    const bySubtopic = new Map();
    for (const w of weeks) {
      for (const tn of w.topicNames) {
        const k = norm(tn);
        if (k && !bySubtopic.has(k)) bySubtopic.set(k, w);
      }
    }
    mapTopics.forEach((t, i) => {
      const k = norm(t?.name);
      const w = (k && (byTitle.get(k) || bySubtopic.get(k))) || (mapTopics.length === weeks.length ? weeks[i] : null);
      if (w) {
        w.matchedTopics.push(t);
        w.weight += Math.max(0, Number(t?.weight) || 0);
      }
    });
  }

  // Segment thickness encodes exam share weight (never mastery).
  const totalWeight = weeks.reduce((s, w) => s + w.weight, 0);
  const posWeights = weeks.map((w) => w.weight).filter((v) => v > 0);
  const maxWeight = posWeights.length ? Math.max(...posWeights) : 0;
  const minWeight = posWeights.length ? Math.min(...posWeights) : 0;
  const hasSpread = maxWeight > 0 && maxWeight - minWeight > 0.005;

  for (const w of weeks) {
    w.weightPct = totalWeight > 0 && w.weight > 0 ? Math.round((w.weight / totalWeight) * 100) : null;
    if (hasSpread && w.weight > 0) {
      const rel = w.weight / maxWeight;
      w.thickness = Math.round(5 + 11 * rel); // 6px .. 16px
    } else {
      w.thickness = 9;
    }
  }

  // Per-week mastery strictly from /mastery evidence (no token-overlap false positives across "Module N").
  const claimed = new Set();
  for (const w of weeks) {
    const topicIds = new Set(w.matchedTopics.map((t) => t?.id).filter(Boolean));
    const exactNames = new Set([norm(w.title), ...w.topicNames.map(norm)].filter(Boolean));
    const scores = [];

    for (const m of masteryTopics) {
      if (claimed.has(m)) continue;
      const mid = String(m.topicId || "");
      const mName = norm(m.topicName);
      const wkTag = /^t_w(\d+)(?:_|$)/i.exec(mid);
      const hit =
        (mid && topicIds.has(mid)) ||
        (mName && exactNames.has(mName)) ||
        (wkTag && Number(wkTag[1]) === w.num);
      if (hit) {
        claimed.add(m);
        const sc = Number(m.score);
        scores.push(sc <= 1 ? sc * 100 : sc);
      }
    }

    if (scores.length) {
      w.pct = Math.max(0, Math.min(100, Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)));
      w.assessed = true;
    }
    w.tone = masteryTone(w.pct, { assessed: w.assessed });
  }

  const assessedWeeks = weeks.filter((w) => w.assessed);
  const assessed = Boolean(plan?.assessed) || assessedWeeks.length > 0;
  let readinessPct = null;
  if (plan?.assessed && Number.isFinite(Number(plan.readinessPct))) {
    readinessPct = Math.max(0, Math.min(100, Math.round(Number(plan.readinessPct))));
  } else if (assessedWeeks.length) {
    readinessPct = Math.round(assessedWeeks.reduce((s, w) => s + w.pct, 0) / assessedWeeks.length);
  }
  const readinessTone = masteryTone(readinessPct, { assessed });

  const examDate = plan?.examDate || null;
  let days = null;
  if (examDate) days = daysUntil(examDate);
  else if (plan?.daysUntilExam != null && Number.isFinite(Number(plan.daysUntilExam))) {
    days = Math.max(0, Math.round(Number(plan.daysUntilExam)));
  }

  return {
    course,
    plan,
    weeks,
    assessedWeeksCount: assessedWeeks.length,
    assessed,
    readinessPct,
    readinessTone,
    examDate,
    days,
    dueCount: Math.max(0, Number(dueCount) || 0)
  };
}

// ---------- small visual primitives ----------

function statusLed(tone) {
  if (tone === "strong") return led("emerald");
  if (tone === "review") return led("ochre");
  if (tone === "weak") return led("vermilion");
  return h("span", { class: "lb-led-hollow", "aria-hidden": "true" });
}

function formatExamShort(days) {
  if (days == null) return null;
  if (days === 0) return "Exam today";
  if (days === 1) return "Exam in 1d";
  return `Exam in ${days}d`;
}

function formatDateStamp(now = new Date()) {
  try {
    return now.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).toUpperCase();
  } catch {
    return "";
  }
}

function renderSpineRibbon(weeks, { hero = false } = {}) {
  const wrap = h("div", {
    class: `lb-ribbon${hero ? " is-hero" : ""}${weeks.length ? "" : " is-empty"}`,
    role: "img",
    "aria-label": weeks.length ? `Course spine across ${weeks.length} weeks` : "No syllabus weeks synced yet"
  });

  if (!weeks.length) {
    wrap.append(
      h("div", { class: "lb-ribbon-empty" },
        h("span", { class: "lb-ribbon-dash", "aria-hidden": "true" }),
        h("span", { class: "lb-ribbon-empty-text lb-mono" }, "No syllabus yet"))
    );
    return wrap;
  }

  const track = h("div", { class: "lb-ribbon-track" });
  const dense = weeks.length > 8;

  weeks.forEach((w, idx) => {
    const code = `W${pad2(w.num)}`;
    const tip = [
      `${code} · ${w.title}`,
      w.weightPct != null ? `${w.weightPct}% of exam` : null,
      w.assessed ? `${w.pct}% mastery` : "Unassessed"
    ].filter(Boolean).join(" · ");
    const barH = hero ? Math.round(w.thickness * 1.25) : w.thickness;
    const showCode = !dense || idx === 0 || idx === weeks.length - 1 || idx % 2 === 0;

    track.append(
      h("div", {
        class: `lb-seg tone-${w.tone}`,
        title: tip,
        style: `--seg-h:${barH}px`
      },
      h("span", { class: "lb-seg-slot", "aria-hidden": "true" },
        h("span", { class: "lb-seg-bar" })),
      h("span", { class: "lb-seg-code lb-mono" }, showCode ? code : ""))
    );
  });

  wrap.append(track);
  return wrap;
}

// Prof Hoo's single italic whisper on the Resume hero sheet — strictly grounded in live course data.
function heroWhisper(model, lastPage) {
  if (!model) {
    return lastPage?.title
      ? "Your sheet is waiting right where you left it under the lamp."
      : "Pick up your sheet and the course spine will open beside it.";
  }
  const weak = model.weeks.filter((w) => w.assessed && w.tone === "weak").sort((a, b) => (a.pct ?? 100) - (b.pct ?? 100))[0];
  if (weak) {
    return `Week ${weak.num} sits at ${weak.pct}% — a good place to sharpen before the exam.`;
  }
  const heaviestUnassessed = model.weeks
    .filter((w) => !w.assessed && w.weightPct != null && w.weightPct >= 15)
    .sort((a, b) => (b.weight || 0) - (a.weight || 0))[0];
  if (heaviestUnassessed) {
    return `Week ${heaviestUnassessed.num} carries ${heaviestUnassessed.weightPct}% of the exam and has no trace yet.`;
  }
  if (model.dueCount > 0) {
    return `${model.dueCount} recall ${model.dueCount === 1 ? "card is" : "cards are"} ready when you want a warm-up.`;
  }
  if (model.days != null) {
    return model.days === 0
      ? "Exam day — let's keep the canvas calm and crisp."
      : `${model.days} ${model.days === 1 ? "day" : "days"} to the exam — your desk is set.`;
  }
  return "Your sheet is right where you left it under the lamp.";
}

// ---------- enter-desk transition hook ----------

function emitEnterAndGo(sheetEl, { courseId = null, pageId = null, href }, go) {
  const r = sheetEl?.getBoundingClientRect?.();
  const fromRect = r
    ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
    : { x: 0, y: 0, w: 0, h: 0 };
  const detail = { courseId, fromRect, ts: Date.now() };
  if (pageId) detail.pageId = pageId;
  try {
    bus.emit("desk:enter", detail);
  } catch (err) {
    console.error("[lobby] desk:enter emit failed", err);
  }
  go(href);
}

function wireSheetLink(linkEl, sheetEl, target, go) {
  linkEl.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    emitEnterAndGo(sheetEl, target, go);
  });
}

// ---------- sheet builders ----------

function renderHeroSheet({ lastPage, model, go }) {
  const hasLast = Boolean(lastPage && lastPage.id);
  const pageTitle = String(lastPage?.title || "").trim();
  const courseTitle = String(lastPage?.courseTitle || model?.course?.title || "").trim();

  let titleText;
  let subText = "";
  let kickerText;
  let target;

  if (hasLast) {
    kickerText = "Under the lamp · Resume";
    if (pageTitle) {
      titleText = `Resume ${pageTitle}`;
      subText = courseTitle;
    } else if (courseTitle) {
      titleText = `Resume ${courseTitle}`;
      subText = "Last open sheet";
    } else {
      titleText = "Resume last page";
    }
    target = { courseId: model?.course?.id || null, pageId: lastPage.id, href: `#/p/${lastPage.id}` };
  } else {
    kickerText = "Under the lamp · Active desk";
    titleText = model?.course?.title || "Open study desk";
    subText = model?.course ? S.counts(model.course.notebookCount || 0, model.course.pageCount || 0) : "";
    target = { courseId: model?.course?.id || null, pageId: null, href: `#/c/${model?.course?.id}` };
  }

  const link = h("a", { class: "lb-sheet-link lb-hero-title", href: target.href }, titleText);

  const metaItems = [];
  if (model) {
    metaItems.push(
      h("span", { class: "lb-stat lb-mono" },
        statusLed(model.readinessTone),
        model.assessed && model.readinessPct != null ? `${model.readinessPct}% ready` : "Unassessed")
    );
    const examLabel = formatExamShort(model.days);
    if (examLabel) {
      metaItems.push(
        h("span", { class: `lb-stat lb-mono${model.days <= 7 ? " is-urgent" : ""}` },
          led(model.days <= 7 ? "vermilion" : "cobalt"),
          examLabel)
      );
    }
    if (model.dueCount > 0) {
      metaItems.push(
        h("span", { class: "lb-stat lb-mono" },
          led("ochre"),
          `${model.dueCount} due`)
      );
    }
    if (model.weeks.length) {
      metaItems.push(
        h("span", { class: "lb-stat lb-mono is-quiet" },
          `${model.weeks.length} ${model.weeks.length === 1 ? "week" : "weeks"}`)
      );
    }
  } else {
    metaItems.push(
      h("span", { class: "lb-stat lb-mono" }, led("cobalt"), "Open desk")
    );
  }

  const sheet = h("article", {
    class: "lb-sheet lb-hero-sheet",
    style: "--i:0",
    "data-course-id": model?.course?.id || null,
    "data-page-id": hasLast ? lastPage.id : null
  },
  h("div", { class: "lb-sheet-top" },
    h("span", { class: "lb-kicker lb-mono" }, led("cobalt"), kickerText),
    h("span", { class: "lb-open-cue lb-mono", "aria-hidden": "true" }, "Enter desk →")),
  h("div", { class: `lb-hero-spread${model ? "" : " is-solo"}` },
    h("div", { class: "lb-hero-copy" },
      h("h1", { class: "lb-hero-heading" }, link),
      h("p", { class: "lb-whisper" }, heroWhisper(model, lastPage))),
    model ? h("div", { class: "lb-hero-ribbon" },
      renderSpineRibbon(model.weeks, { hero: true }),
      model.weeks.length
        ? h("span", { class: "lb-ribbon-legend lb-mono" }, "Thickness = exam weight · glow = mastery")
        : null)
      : null),
  h("footer", { class: "lb-sheet-foot" },
    h("div", { class: "lb-stat-row" }, ...metaItems),
    h("span", { class: "lb-updated lb-mono" },
      [subText, model?.course?.updatedAt ? S.updated(ago(model.course.updatedAt)) : null].filter(Boolean).join(" · "))));

  wireSheetLink(link, sheet, target, go);
  return sheet;
}

function renderCourseSheet(model, index, { go, moreMenu, reload, isActiveCourse = false }) {
  const c = model.course;
  const href = `#/c/${c.id}`;
  const link = h("a", { class: "lb-sheet-link lb-course-title", href }, c.title || "Untitled course");
  const menuEl = typeof moreMenu === "function" ? moreMenu(c, reload) : null;
  const moreWrap = menuEl
    ? h("div", {
      class: "lb-more",
      onclick: (e) => e.stopPropagation()
    }, menuEl)
    : null;

  const examLabel = formatExamShort(model.days);
  const footStats = [
    h("span", { class: "lb-stat lb-mono" },
      statusLed(model.readinessTone),
      model.assessed && model.readinessPct != null ? `${model.readinessPct}% ready` : "Unassessed")
  ];

  if (examLabel) {
    footStats.push(
      h("span", { class: `lb-stat lb-mono${model.days <= 7 ? " is-urgent" : ""}` },
        led(model.days <= 7 ? "vermilion" : "cobalt"),
        examLabel)
    );
  }
  if (model.dueCount > 0) {
    footStats.push(
      h("span", { class: "lb-stat lb-mono" },
        led("ochre"),
        `${model.dueCount} due`)
    );
  }
  if (!examLabel && model.dueCount === 0) {
    const pages = Number(c.pageCount) || 0;
    footStats.push(
      h("span", { class: "lb-stat lb-mono is-quiet" }, `${pages} ${pages === 1 ? "page" : "pages"}`)
    );
  }

  const sheet = h("article", {
    class: `lb-sheet lb-course-sheet${isActiveCourse ? " is-current" : ""}`,
    style: `--i:${Math.min(index + 1, 10)}`,
    "data-course-id": c.id
  },
  h("div", { class: "lb-sheet-top" },
    h("span", { class: "lb-index lb-mono" },
      pad2(index + 1),
      c.updatedAt ? ` · ${ago(c.updatedAt)}` : ""),
    moreWrap),
  h("h2", { class: "lb-course-heading" }, link),
  renderSpineRibbon(model.weeks),
  h("footer", { class: "lb-sheet-foot" },
    h("div", { class: "lb-stat-row" }, ...footStats)));

  wireSheetLink(link, sheet, { courseId: c.id, pageId: null, href }, go);
  return sheet;
}

function renderEmptySheet({ onNewCourse, onSync }) {
  return h("section", { class: "lb-lamp-stage lb-empty-stage" },
    h("div", { class: "lb-lamp-pool", "aria-hidden": "true" }),
    h("article", { class: "lb-sheet lb-empty-sheet", style: "--i:0" },
      h("div", { class: "lb-sheet-top" },
        h("span", { class: "lb-kicker lb-mono" }, led("cobalt"), "Desk ready · Prof Hoo")),
      h("h1", { class: "lb-empty-title" }, "Your study desk is clear"),
      h("p", { class: "lb-whisper lb-empty-whisper" },
        "Import an EPFL Moodle syllabus or open a blank course sheet — we will build your spine and exam plan from it."),
      h("div", { class: "lb-empty-actions" },
        h("button", { type: "button", class: "lb-paper-btn is-primary", onclick: onSync },
          led("cobalt"),
          S.syncMoodle),
        h("button", { type: "button", class: "lb-paper-btn", onclick: onNewCourse },
          S.newCourse))));
}

// ---------- main entry point ----------

export async function renderLobby(root, deps = {}) {
  const token = ++renderSeq;
  const api = typeof deps.api === "function" ? deps.api : apiDefault;
  const go = typeof deps.go === "function" ? deps.go : (hash) => { location.hash = hash; };
  const reload = typeof deps.reload === "function" ? deps.reload : () => renderLobby(root, deps);
  const openSync = typeof deps.openSync === "function" ? deps.openSync : () => {};
  const lastPage = deps.lastPage && deps.lastPage.id ? deps.lastPage : null;

  root.classList.add("lobby");

  const formSlot = h("div", { class: "lb-form-slot" });
  const openNewCourse = () => {
    if (typeof deps.newCourseForm === "function") {
      deps.newCourseForm(formSlot);
    }
  };

  const newBtn = h("button", {
    type: "button",
    class: "lb-hdr-btn",
    onclick: openNewCourse
  }, S.newCourse);

  const syncBtn = h("button", {
    type: "button",
    class: "lb-hdr-btn is-sync moodle-sync-cta",
    onclick: openSync
  }, h("span", { class: "lb-sync-dot", "aria-hidden": "true" }), S.syncMoodle);

  const header = h("header", { class: "lb-header" },
    h("div", { class: "lb-header-left" },
      createBrandLockup({ subtitle: "with Prof Hoo · EPFL" })),
    h("div", { class: "lb-header-center" },
      typeof deps.paletteTrigger === "function" ? deps.paletteTrigger() : null),
    h("div", { class: "lb-header-right head-actions" },
      typeof deps.personaSwitch === "function" ? deps.personaSwitch() : null,
      h("span", { class: "metrics-slot", "data-metrics-slot": "1" }),
      newBtn,
      syncBtn));

  // Paint the night desk shell immediately to avoid any light flash while fetching.
  const deskBg = h("div", { class: "lb-backdrop", "aria-hidden": "true" });
  const stage = h("div", { class: "lb-stage" },
    header,
    formSlot,
    h("div", { class: "lb-loading lb-mono", role: "status" }, "Setting the desk…"));
  root.replaceChildren(deskBg, stage);

  let courses = [];
  let dueByCourse = new Map();
  try {
    const [courseRes, reviewRes] = await Promise.all([
      api("/api/courses"),
      api("/api/review/summary").catch(() => ({ courses: [] }))
    ]);
    if (token !== renderSeq) return;
    courses = Array.isArray(courseRes?.courses) ? courseRes.courses : [];
    const revCourses = Array.isArray(reviewRes?.courses) ? reviewRes.courses : [];
    dueByCourse = new Map(
      revCourses.map((c) => [c.courseId, Math.max(0, (Number(c.due) || 0) + (Number(c.newAvailable) || 0))])
    );
  } catch (err) {
    if (token !== renderSeq) return;
    stage.replaceChildren(
      header,
      formSlot,
      h("div", { class: "lb-error", role: "alert" },
        led("vermilion"),
        h("span", {}, err?.message || "Could not load your courses."))
    );
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
    return;
  }

  // Enrich up to 12 courses in parallel; ?optional=1 keeps unmapped courses HTTP 200 (zero 404s).
  const enriched = await Promise.all(
    courses.map(async (c, i) => {
      const dueCount = dueByCourse.get(c.id) || 0;
      if (i >= 12) return buildCourseModel(c, { dueCount });
      const [plan, map, mastery] = await Promise.all([
        api(`/api/courses/${c.id}/study-plan`).catch(() => null),
        api(`/api/courses/${c.id}/map?optional=1`).catch(() => null),
        api(`/api/courses/${c.id}/mastery`).catch(() => null)
      ]);
      return buildCourseModel(c, { plan, map, mastery, dueCount });
    })
  );
  if (token !== renderSeq) return;

  // Empty state: single lit paper sheet under the lamp.
  if (!enriched.length) {
    stage.replaceChildren(
      header,
      formSlot,
      renderEmptySheet({ onNewCourse: openNewCourse, onSync: openSync })
    );
    window.dispatchEvent(new CustomEvent("lt:view-rendered"));
    return;
  }

  // Aggregate desk telemetry (LED + mono labels, zero cards / zero pills).
  const totalDue = enriched.reduce((sum, m) => sum + m.dueCount, 0);
  const mostDueModel = [...enriched].filter((m) => m.dueCount > 0).sort((a, b) => b.dueCount - a.dueCount)[0] || null;
  const nextExamModel = [...enriched].filter((m) => m.days != null).sort((a, b) => a.days - b.days)[0] || null;

  const dueNode = totalDue > 0 && mostDueModel
    ? h("a", { class: "lb-tele-item is-link", href: `review.html#c=${encodeURIComponent(mostDueModel.course.id)}` },
      led("ochre"),
      h("span", {}, S.lt.home.due(totalDue)),
      h("span", { class: "lb-tele-arrow", "aria-hidden": "true" }, "→"))
    : h("span", { class: "lb-tele-item" },
      led("emerald"),
      h("span", {}, S.lt.home.noDue));

  const sheetByCourseId = new Map();
  const examText = nextExamModel
    ? `${formatExamShort(nextExamModel.days)} · ${nextExamModel.course.title}`
    : S.lt.home.noExam;
  const examNode = nextExamModel
    ? h("a", {
      class: `lb-tele-item is-link${nextExamModel.days <= 7 ? " is-urgent" : ""}`,
      href: `#/c/${nextExamModel.course.id}`,
      onclick: (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        const originSheet = sheetByCourseId.get(nextExamModel.course.id) || e.currentTarget;
        emitEnterAndGo(originSheet, { courseId: nextExamModel.course.id, pageId: null, href: `#/c/${nextExamModel.course.id}` }, go);
      }
    },
    led(nextExamModel.days <= 7 ? "vermilion" : "cobalt"),
    h("span", { class: "lb-tele-trunc" }, examText),
    h("span", { class: "lb-tele-arrow", "aria-hidden": "true" }, "→"))
    : h("span", { class: "lb-tele-item is-quiet" },
      h("span", { class: "lb-led-hollow", "aria-hidden": "true" }),
      h("span", {}, examText));

  const telemetry = h("div", { class: "lb-telemetry lb-mono", role: "region", "aria-label": "Desk status" },
    h("span", { class: "lb-tele-date" }, `Desk · ${formatDateStamp()}`),
    h("div", { class: "lb-tele-signals" }, dueNode, h("span", { class: "lb-tele-sep", "aria-hidden": "true" }, "·"), examNode));

  // Match lastPage to its course so the Resume hero sheet carries that course's real spine ribbon.
  let heroModel = null;
  if (lastPage) {
    const wantedTitle = norm(lastPage.courseTitle);
    if (wantedTitle) {
      heroModel = enriched.find((m) => norm(m.course.title) === wantedTitle) || null;
    }
  } else {
    heroModel = enriched.find((m) => m.weeks.length > 0 || m.assessed) || enriched[0];
  }

  const heroSheet = renderHeroSheet({ lastPage, model: heroModel, go });
  const lampStage = h("section", { class: "lb-lamp-stage", "aria-label": lastPage ? "Resume last sheet" : "Active desk sheet" },
    h("div", { class: "lb-lamp-pool", "aria-hidden": "true" }),
    heroSheet);

  const grid = h("div", { class: "lb-grid" });
  enriched.forEach((m, idx) => {
    const isCurrent = Boolean(heroModel && heroModel.course.id === m.course.id);
    const card = renderCourseSheet(m, idx, {
      go,
      moreMenu: deps.moreMenu,
      reload,
      isActiveCourse: isCurrent
    });
    sheetByCourseId.set(m.course.id, card);
    grid.append(card);
  });

  const coursesSection = h("section", { class: "lb-courses", "aria-label": "Courses on desk" },
    h("div", { class: "lb-sec-bar lb-mono" },
      h("span", { class: "lb-sec-label" }, "Courses on desk"),
      h("span", { class: "lb-sec-rule", "aria-hidden": "true" }),
      h("span", { class: "lb-sec-count" }, `${pad2(enriched.length)} ${enriched.length === 1 ? "sheet" : "sheets"}`)),
    grid);

  stage.replaceChildren(header, formSlot, telemetry, lampStage, coursesSection);
  window.dispatchEvent(new CustomEvent("lt:view-rendered"));
}

export default renderLobby;
