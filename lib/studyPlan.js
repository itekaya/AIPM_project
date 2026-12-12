// Personalized Weekly Study Plan engine: combines moodle_weeks, examDate countdown,
// topic_mastery weak topics, and due FSRS flashcards into prioritized weekly tasks & todayFocus.
import { newId } from "./ids.js";
import { getCourse } from "./courses.js";
import { listMastery } from "./mastery.js";
import { dueQueue, listCards } from "./cards.js";
import { getCourseMap } from "./knowledge/courseMap.js";
import { tokenize } from "./search/text.js";

export const STUDY_KINDS = ["flashcards", "exercise", "exam", "explain", "reading"];

function safeJson(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function getCourseMeta(db, courseId) {
  const row = db.prepare("SELECT value_json FROM admin_settings WHERE key = ?").get(`course_meta:${courseId}`);
  if (!row) return { moodleUrl: null, examDate: null };
  const parsed = safeJson(row.value_json, {});
  return {
    moodleUrl: typeof parsed?.moodleUrl === "string" && parsed.moodleUrl ? parsed.moodleUrl : null,
    examDate: typeof parsed?.examDate === "string" && parsed.examDate ? parsed.examDate : null
  };
}

export function setCourseMeta(db, courseId, patch = {}) {
  const prev = getCourseMeta(db, courseId);
  const next = {
    moodleUrl: patch.moodleUrl !== undefined ? (patch.moodleUrl ? String(patch.moodleUrl).trim().slice(0, 500) : null) : prev.moodleUrl,
    examDate: patch.examDate !== undefined ? normalizeExamDate(patch.examDate) : prev.examDate
  };
  db.prepare(
    `INSERT INTO admin_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run(`course_meta:${courseId}`, JSON.stringify(next), Date.now());
  return next;
}

export function normalizeExamDate(raw) {
  if (raw == null || raw === "") return null;
  const s = String(raw).trim();
  const ts = Date.parse(s);
  if (!Number.isFinite(ts)) return null;
  // Preserve YYYY-MM-DD when provided, else ISO date
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return new Date(ts).toISOString().slice(0, 10);
}

export function computeDaysUntilExam(examDate, now = Date.now()) {
  if (!examDate) return null;
  const ts = Date.parse(examDate);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.ceil((ts - now) / 86400000));
}

export function listMoodleWeeks(db, courseId) {
  return db
    .prepare("SELECT * FROM moodle_weeks WHERE course_id = ? ORDER BY week_num ASC")
    .all(courseId)
    .map((r) => ({
      id: r.id,
      courseId: r.course_id,
      weekNum: r.week_num,
      title: r.title,
      topics: safeJson(r.topics_json, []),
      items: safeJson(r.items_json, []),
      createdAt: r.created_at
    }));
}

// Falls back to course_maps topics if no Moodle weeks were imported yet.
function resolveWeeksSource(db, courseId) {
  const moodleWeeks = listMoodleWeeks(db, courseId);
  if (moodleWeeks.length) return moodleWeeks;

  const mapRow = getCourseMap(db, courseId);
  const topics = mapRow?.map?.topics || [];
  if (!topics.length) return [];

  const weeks = [];
  const perWeek = 2;
  for (let i = 0; i < topics.length; i += perWeek) {
    const slice = topics.slice(i, i + perWeek);
    const weekNum = Math.floor(i / perWeek) + 1;
    weeks.push({
      id: `map_w${weekNum}`,
      courseId,
      weekNum,
      title: `Week ${weekNum}: ${slice.map((t) => t.name).join(" & ")}`,
      topics: slice.map((t) => t.name),
      items: []
    });
  }
  return weeks;
}

function tokenOverlap(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return false;
  const setB = new Set(tokensB);
  return tokensA.some((t) => setB.has(t));
}

function matchWeekMastery(week, masteryList) {
  const weekTokens = tokenize(`${week.title} ${(week.topics || []).join(" ")}`);
  if (!weekTokens.length) return [];
  const matches = [];
  for (const m of masteryList) {
    const mt = tokenize(m.topicName);
    if (tokenOverlap(weekTokens, mt)) matches.push(m);
  }
  return matches;
}

function countWeekDueCards(week, dueCards, allCards) {
  const weekTokens = tokenize(`${week.title} ${(week.topics || []).join(" ")}`);
  if (!weekTokens.length) return { due: 0, total: 0 };
  const match = (c) => tokenOverlap(weekTokens, tokenize(`${c.topicName || ""} ${c.front || ""}`));
  return {
    due: dueCards.filter(match).length,
    total: allCards.filter(match).length
  };
}

function statusFromReadiness(pct) {
  if (pct >= 75) return "strong";
  if (pct >= 45) return "review";
  return "weak";
}

function formatPlanItem(r) {
  return {
    id: r.id,
    weekNum: r.week_num,
    title: r.title,
    kind: r.kind,
    estMinutes: r.est_minutes,
    priority: r.priority,
    completed: Boolean(r.completed),
    actionTab: r.action_tab
  };
}

// Generates and persists prioritized weekly study plan items for a course.
export function generateStudyPlan(db, courseId, { examDate, now = Date.now() } = {}) {
  const course = getCourse(db, courseId);
  if (!course) return null;

  const meta = examDate !== undefined
    ? setCourseMeta(db, courseId, { examDate })
    : getCourseMeta(db, courseId);

  const weeks = resolveWeeksSource(db, courseId);
  const masteryList = listMastery(db, courseId);
  const queue = dueQueue(db, courseId, now, { newPerDay: 20, limit: 200 });
  const allCards = listCards(db, courseId);
  const daysUntilExam = computeDaysUntilExam(meta.examDate, now);
  const urgencyBoost = daysUntilExam !== null && daysUntilExam <= 14 ? 20
    : daysUntilExam !== null && daysUntilExam <= 30 ? 10 : 0;

  // Preserve completion state of identical tasks when regenerating.
  const prevCompleted = new Map();
  for (const row of db.prepare("SELECT week_num, kind, title, completed FROM study_plan_items WHERE course_id = ?").all(courseId)) {
    if (row.completed) prevCompleted.set(`${row.week_num}|${row.kind}|${row.title}`, 1);
  }

  // Identify weakest week for targeted exam/card emphasis.
  const weekStats = weeks.map((w) => {
    const matched = matchWeekMastery(w, masteryList);
    const avgScore = matched.length ? matched.reduce((s, m) => s + m.score, 0) / matched.length : null;
    return { week: w, avgScore, matched };
  });
  let weakestWeekNum = null;
  let minScore = Infinity;
  for (const ws of weekStats) {
    const s = ws.avgScore ?? 0.5;
    if (s < minScore) {
      minScore = s;
      weakestWeekNum = ws.week.weekNum;
    }
  }

  const planned = [];
  let assignedGlobalCards = false;

  for (const { week, avgScore } of weekStats) {
    const weaknessBoost = avgScore !== null
      ? (avgScore < 0.55 ? 25 : avgScore < 0.75 ? 10 : 0)
      : 10;
    const isWeak = avgScore !== null ? avgScore < 0.55 : false;
    const isWeakest = week.weekNum === weakestWeekNum;
    const primaryTopic = (week.topics || [])[0] || week.title;
    const cardStats = countWeekDueCards(week, queue.cards, allCards);

    const weekItems = [];
    const pushItem = (item) => {
      const key = `${week.weekNum}|${item.kind}|${item.title}`;
      weekItems.push({
        id: newId("sp"),
        courseId,
        weekNum: week.weekNum,
        title: item.title.slice(0, 140),
        kind: item.kind,
        estMinutes: item.estMinutes,
        priority: Math.max(1, Math.min(100, Math.round(item.priority))),
        completed: prevCompleted.get(key) || 0,
        actionTab: item.actionTab
      });
    };

    // 1. Flashcards (due FSRS cards for this week's topics, or course-wide due cards on weakest week)
    if (cardStats.due > 0) {
      pushItem({
        title: `Review ${cardStats.due} due flashcards: ${primaryTopic}`,
        kind: "flashcards",
        estMinutes: Math.max(5, Math.min(25, cardStats.due * 2)),
        priority: 74 + weaknessBoost + urgencyBoost,
        actionTab: "practice"
      });
    } else if (!assignedGlobalCards && isWeakest && (queue.due > 0 || queue.newAvailable > 0)) {
      assignedGlobalCards = true;
      const cnt = queue.due + queue.newAvailable;
      pushItem({
        title: `Review ${cnt} due FSRS flashcards`,
        kind: "flashcards",
        estMinutes: Math.max(5, Math.min(20, cnt * 2)),
        priority: 72 + weaknessBoost + urgencyBoost,
        actionTab: "practice"
      });
    }

    // 2. Exercises from Moodle items (or topic exercise practice)
    const exItems = (week.items || []).filter((it) => it.type === "exercises");
    if (exItems.length) {
      pushItem({
        title: `Practice with Prof Hoo: ${exItems[0].title}`,
        kind: "exercise",
        estMinutes: 25,
        priority: 64 + weaknessBoost + urgencyBoost,
        actionTab: "notebooks"
      });
    } else {
      pushItem({
        title: `Solve Socratic exercises on ${primaryTopic}`,
        kind: "exercise",
        estMinutes: 20,
        priority: 60 + weaknessBoost + urgencyBoost,
        actionTab: "notebooks"
      });
    }

    // 3. Feynman Explain teach-back on weak/review topics
    if (isWeak || avgScore === null || avgScore < 0.75) {
      pushItem({
        title: `Explain-it-back session: ${primaryTopic}`,
        kind: "explain",
        estMinutes: 15,
        priority: 66 + weaknessBoost,
        actionTab: "notebooks"
      });
    }

    // 4. Slides / reading items from Moodle
    const readItems = (week.items || []).filter((it) => it.type === "slides" || it.type === "notes");
    if (readItems.length) {
      pushItem({
        title: `Review slides: ${readItems[0].title}`,
        kind: "reading",
        estMinutes: 15,
        priority: 42 + weaknessBoost,
        actionTab: "materials"
      });
    }

    // 5. Timed Mock Exam when exam is approaching or on the weakest week
    if (isWeakest || (daysUntilExam !== null && daysUntilExam <= 21) || week.weekNum === weeks.at(-1)?.weekNum) {
      pushItem({
        title: `Timed mock exam drill: ${primaryTopic}`,
        kind: "exam",
        estMinutes: 30,
        priority: 76 + urgencyBoost + (isWeak ? 12 : 0),
        actionTab: "practice"
      });
    }

    weekItems.sort((a, b) => b.priority - a.priority);
    planned.push(...weekItems.slice(0, 5));
  }

  const createdAt = now;
  const ins = db.prepare(
    `INSERT INTO study_plan_items (id, course_id, week_num, title, kind, est_minutes, priority, completed, action_tab, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    db.prepare("DELETE FROM study_plan_items WHERE course_id = ?").run(courseId);
    for (const it of planned) {
      ins.run(it.id, it.courseId, it.weekNum, it.title, it.kind, it.estMinutes, it.priority, it.completed, it.actionTab, createdAt);
    }
  })();

  return getStudyPlan(db, courseId, { now });
}

export function getStudyPlan(db, courseId, { now = Date.now() } = {}) {
  const course = getCourse(db, courseId);
  if (!course) return null;

  const meta = getCourseMeta(db, courseId);
  const daysUntilExam = computeDaysUntilExam(meta.examDate, now);
  const weeksSource = resolveWeeksSource(db, courseId);
  let rows = db
    .prepare("SELECT * FROM study_plan_items WHERE course_id = ? ORDER BY week_num ASC, priority DESC, rowid ASC")
    .all(courseId);

  if (!rows.length && weeksSource.length) {
    return generateStudyPlan(db, courseId, { now });
  }

  const masteryList = listMastery(db, courseId);
  const byWeek = new Map();
  for (const r of rows) {
    if (!byWeek.has(r.week_num)) byWeek.set(r.week_num, []);
    byWeek.get(r.week_num).push(formatPlanItem(r));
  }

  const weekMap = new Map(weeksSource.map((w) => [w.weekNum, w]));
  const weekNums = [...new Set([...weeksSource.map((w) => w.weekNum), ...byWeek.keys()])].sort((a, b) => a - b);

  const weeks = weekNums.map((weekNum) => {
    const w = weekMap.get(weekNum) || { weekNum, title: `Week ${weekNum}`, topics: [] };
    const items = byWeek.get(weekNum) || [];
    const completedCount = items.filter((it) => it.completed).length;
    const completedRatio = items.length ? completedCount / items.length : 0;

    const matched = matchWeekMastery(w, masteryList);
    let readinessPct;
    if (matched.length) {
      const avgMasteryPct = (matched.reduce((s, m) => s + m.score, 0) / matched.length) * 100;
      readinessPct = Math.max(0, Math.min(100, Math.round(avgMasteryPct + completedRatio * 15)));
    } else {
      readinessPct = Math.round(completedRatio * 100);
    }

    return {
      weekNum,
      title: w.title,
      readinessPct,
      status: statusFromReadiness(readinessPct),
      // Additive: lets the UI show a calm "not assessed yet" state instead of "0% weak" on day 1.
      hasMastery: matched.length > 0,
      topics: Array.isArray(w.topics) ? w.topics : [],
      items
    };
  });

  const readinessPct = weeks.length
    ? Math.round(weeks.reduce((s, w) => s + w.readinessPct, 0) / weeks.length)
    : 0;

  const weekTitleByNum = new Map(weeks.map((w) => [w.weekNum, w.title]));
  const todayFocus = weeks
    .flatMap((w) => w.items)
    .filter((it) => !it.completed)
    .sort((a, b) => b.priority - a.priority || a.weekNum - b.weekNum)
    .slice(0, 5)
    .map((it) => ({ ...it, weekTitle: weekTitleByNum.get(it.weekNum) || `Week ${it.weekNum}` }));

  return {
    courseId,
    courseTitle: course.title,
    examDate: meta.examDate || null,
    daysUntilExam,
    readinessPct,
    // Additive: true once any week has real evidence (graded exam, review, explain summary).
    assessed: weeks.some((w) => w.hasMastery),
    weeks,
    todayFocus
  };
}

export function toggleStudyPlanItem(db, courseId, itemId, { completed, now = Date.now() } = {}) {
  const existing = db.prepare("SELECT * FROM study_plan_items WHERE id = ? AND course_id = ?").get(itemId, courseId);
  if (!existing) return null;
  const nextVal = completed ? 1 : 0;
  db.prepare("UPDATE study_plan_items SET completed = ? WHERE id = ? AND course_id = ?").run(nextVal, itemId, courseId);
  const updated = db.prepare("SELECT * FROM study_plan_items WHERE id = ?").get(itemId);
  const studyPlan = getStudyPlan(db, courseId, { now });
  return {
    item: formatPlanItem(updated),
    readinessPct: studyPlan ? studyPlan.readinessPct : 0,
    studyPlan
  };
}
