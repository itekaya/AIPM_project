// Moodle course importer: creates/updates course + moodle_weeks, indexes Moodle weeks & slide content
// into course chunks (and baseline course_maps) so grounding.js cites them immediately, and generates
// a prioritized Weekly Study Plan.
import { createHash } from "node:crypto";
import { newId } from "./ids.js";
import { cleanTitle, createCourse, getCourse } from "./courses.js";
import { splitText } from "./knowledge/chunks.js";
import { invalidateCourse } from "./search/retrieve.js";
import { generateStudyPlan, setCourseMeta } from "./studyPlan.js";

const VALID_ITEM_TYPES = new Set(["slides", "exercises", "notes"]);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

function normalizeItem(raw, idx) {
  const title = typeof raw?.title === "string" && raw.title.trim()
    ? raw.title.trim().slice(0, 160)
    : `Resource ${idx + 1}`;
  const rawType = String(raw?.type || "notes").trim().toLowerCase();
  const type = VALID_ITEM_TYPES.has(rawType) ? rawType : "notes";
  const url = typeof raw?.url === "string" && raw.url.trim() ? raw.url.trim().slice(0, 1000) : "";
  const contentText = typeof raw?.contentText === "string" && raw.contentText.trim()
    ? raw.contentText.trim().slice(0, 12000)
    : "";
  return { title, type, url, contentText };
}

function normalizeWeeks(rawWeeks) {
  if (!Array.isArray(rawWeeks) || rawWeeks.length === 0) return null;
  const seenNums = new Set();
  const weeks = [];
  for (let i = 0; i < Math.min(40, rawWeeks.length); i++) {
    const w = rawWeeks[i];
    if (!w || typeof w !== "object") continue;
    let weekNum = Number(w.weekNum);
    if (!Number.isInteger(weekNum) || weekNum < 1 || seenNums.has(weekNum)) {
      weekNum = i + 1;
      while (seenNums.has(weekNum)) weekNum++;
    }
    seenNums.add(weekNum);

    const title = typeof w.title === "string" && w.title.trim()
      ? w.title.trim().slice(0, 160)
      : `Week ${weekNum}`;
    const items = (Array.isArray(w.items) ? w.items : []).slice(0, 50).map(normalizeItem);
    let topics = (Array.isArray(w.topics) ? w.topics : [])
      .map((t) => (typeof t === "string" ? t.trim().slice(0, 120) : ""))
      .filter(Boolean);
    if (!topics.length) {
      topics = items.slice(0, 3).map((it) => it.title);
    }
    if (!topics.length) topics = [title];
    topics = [...new Set(topics)];

    weeks.push({ weekNum, title, topics, items });
  }
  return weeks.length ? weeks.sort((a, b) => a.weekNum - b.weekNum) : null;
}

function findOrCreateCourse(db, { courseId, courseTitle }) {
  if (courseId) {
    const existingById = getCourse(db, courseId);
    if (existingById) return existingById;
  }
  const existingByTitle = db
    .prepare("SELECT id FROM courses WHERE LOWER(TRIM(title)) = LOWER(TRIM(?)) LIMIT 1")
    .get(courseTitle);
  if (existingByTitle) {
    db.prepare("UPDATE courses SET updated_at = ? WHERE id = ?").run(Date.now(), existingByTitle.id);
    return getCourse(db, existingByTitle.id);
  }
  return createCourse(db, { title: courseTitle }).course;
}

// Ensures a course imported from Moodle has a baseline course_maps row when none exists yet.
function ensureBaselineCourseMap(db, courseId, weeks, now) {
  const existing = db.prepare("SELECT 1 FROM course_maps WHERE course_id = ?").get(courseId);
  if (existing) return;

  const seen = new Set();
  const topicEntries = [];
  for (const w of weeks) {
    for (const topicName of w.topics) {
      const key = topicName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      topicEntries.push({
        id: `t${topicEntries.length + 1}`,
        name: topicName,
        summary: `Covered in Moodle ${w.title}`,
        docs: [],
        slideRefs: [],
        weight: 0,
        prerequisites: []
      });
    }
  }
  if (!topicEntries.length) return;
  const wgt = Number((1 / topicEntries.length).toFixed(4));
  for (const t of topicEntries) t.weight = wgt;

  const map = { topics: topicEntries, glossary: [], formulas: [] };
  const hash = sha256(JSON.stringify(map));
  db.prepare(
    "INSERT OR REPLACE INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, ?, ?)"
  ).run(courseId, JSON.stringify(map), hash, now);
}

// Indexes Moodle weeks & resource contentText into searchable chunks for grounding.js.
function indexMoodleChunks(db, courseId, courseTitle, weeks, now) {
  const ins = db.prepare(
    `INSERT INTO chunks (id, course_id, level, document_id, page, page_to, exercise_id, title, text, topic_ids, content_hash, embedding, embed_model, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, '[]', ?, NULL, NULL, ?)`
  );

  db.prepare("DELETE FROM chunks WHERE course_id = ? AND id LIKE 'moodle:%'").run(courseId);

  for (const w of weeks) {
    const itemLines = w.items.map((it) => `- [${it.type}] ${it.title}${it.url ? ` (${it.url})` : ""}`).join("\n");
    const overview = [
      `${courseTitle} — Moodle Week ${w.weekNum}: ${w.title}`,
      w.topics.length ? `Topics: ${w.topics.join(", ")}` : "",
      itemLines ? `Materials:\n${itemLines}` : ""
    ].filter(Boolean).join("\n");

    ins.run(
      `moodle:${courseId}:w${w.weekNum}:overview`,
      courseId,
      "lecture",
      w.weekNum,
      w.weekNum,
      `Week ${w.weekNum}: ${w.title}`,
      overview,
      sha256(overview),
      now
    );

    w.items.forEach((it, idx) => {
      if (!it.contentText) return;
      const body = `Moodle Week ${w.weekNum} (${w.title}) — ${it.title} [${it.type}]\n${it.contentText}`;
      splitText(body, 1400).forEach((piece, pIdx) => {
        ins.run(
          `moodle:${courseId}:w${w.weekNum}:i${idx}:${pIdx}`,
          courseId,
          it.type === "exercises" ? "exercise" : "lecture",
          w.weekNum,
          w.weekNum,
          `Week ${w.weekNum} · ${it.title}`,
          piece,
          sha256(piece),
          now
        );
      });
    });
  }
}

export function importMoodleCourse(db, payload = {}) {
  const courseTitle = cleanTitle(payload.courseTitle);
  if (!courseTitle) {
    return { ok: false, error: "courseTitle must be 1 to 120 characters." };
  }
  const weeks = normalizeWeeks(payload.weeks);
  if (!weeks) {
    return { ok: false, error: "weeks must be a non-empty list of Moodle weekly sections." };
  }

  const now = Date.now();
  const course = findOrCreateCourse(db, {
    courseId: typeof payload.courseId === "string" ? payload.courseId.trim() : null,
    courseTitle
  });

  setCourseMeta(db, course.id, {
    ...(payload.moodleUrl !== undefined ? { moodleUrl: payload.moodleUrl } : {}),
    ...(payload.examDate !== undefined ? { examDate: payload.examDate } : {})
  });

  const insWeek = db.prepare(
    `INSERT INTO moodle_weeks (id, course_id, week_num, title, topics_json, items_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  let itemsCount = 0;
  db.transaction(() => {
    db.prepare("DELETE FROM moodle_weeks WHERE course_id = ?").run(course.id);
    for (const w of weeks) {
      itemsCount += w.items.length;
      insWeek.run(
        newId("mw"),
        course.id,
        w.weekNum,
        w.title,
        JSON.stringify(w.topics),
        JSON.stringify(w.items),
        now
      );
    }
    ensureBaselineCourseMap(db, course.id, weeks, now);
    indexMoodleChunks(db, course.id, course.title, weeks, now);
  })();

  invalidateCourse(course.id);
  const studyPlan = generateStudyPlan(db, course.id, {
    ...(payload.examDate !== undefined ? { examDate: payload.examDate } : {}),
    now
  });

  return {
    ok: true,
    course,
    weeksCount: weeks.length,
    itemsCount,
    studyPlan
  };
}
