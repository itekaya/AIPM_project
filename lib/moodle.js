// Moodle course importer: filters non-academic Moodle admin sections/activities, creates/updates
// course + moodle_weeks + ready Moodle documents & lecture_notes + structured course_map with
// prerequisites, indexes chunks for grounding.js, and generates a prioritized Weekly Study Plan.
import { createHash } from "node:crypto";
import { newId } from "./ids.js";
import { cleanTitle, createCourse, getCourse } from "./courses.js";
import { splitText } from "./knowledge/chunks.js";
import { invalidateCourse } from "./search/retrieve.js";
import { generateStudyPlan, setCourseMeta } from "./studyPlan.js";

const VALID_ITEM_TYPES = new Set(["slides", "exercises", "notes"]);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// ---------- Academic vs Non-Academic Moodle Filters ----------

const EXPLICIT_ACADEMIC_UNIT_RE = /\b(?:week|semaine|module|unit|chapter|chapitre)\s*\d+\b/i;
const NON_ACADEMIC_SECTION_RE = /^(?:general|g[eé]n[eé]ral|student\s+grades?|grades?|notes?\s+d['’]examen|administration|course\s+info(?:rmation)?|informations?\s+du\s+cours|attendance|pr[eé]sence|welcome|bienvenue|announcements?|annonces?)$/i;

const NON_ACADEMIC_CLASS_RE = /\bmodtype_(?:forum|feedback|choice|attendance|questionnaire)\b/i;
const NON_ACADEMIC_URL_RE = /(?:\/mod\/(?:forum|feedback|choice|attendance|questionnaire)\b|spreadsheets.*gid=)/i;
const NON_ACADEMIC_TITLE_EXACT_RE = /^(?:announcements?|annonces?|learning\s+support\s+resources|peer\s+(?:support|feedback(?:\s+form)?)|feedback\s+form|member\s+contribution\s+form|ai\s+coaches|grading\s+sheet(?:\s*\(.*\))?|zhichen|nastaran|verter)$/i;
const NON_ACADEMIC_TITLE_PART_RE = /\b(?:grading\s+sheet|feedback\s+form|member\s+contribution|peer\s+support|peer\s+feedback)\b/i;

export function isNonAcademicSection(title) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (!t) return false;
  if (EXPLICIT_ACADEMIC_UNIT_RE.test(t)) return false;
  return NON_ACADEMIC_SECTION_RE.test(t);
}

export function isNonAcademicItem(title, url = "", classes = "") {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  const u = String(url || "").trim();
  const c = String(classes || "").trim();
  if (c && NON_ACADEMIC_CLASS_RE.test(c)) return true;
  if (u && NON_ACADEMIC_URL_RE.test(u)) return true;
  if (!t) return false;
  if (NON_ACADEMIC_TITLE_EXACT_RE.test(t)) return true;
  if (NON_ACADEMIC_TITLE_PART_RE.test(t)) return true;
  return false;
}

const EXERCISE_ITEM_RE = /\b(?:assignments?|exercices?|exercises?|s[eé]ries?|homework|hw\s*\d*|tp\s*\d*|td\s*\d*|problem\s+(?:set|sheet|\d+)|exams?|examens?|midterms?|finals?|quiz(?:zes)?|reflection\s+essay|deliverable|poster)\b/i;

function normalizeItem(raw, idx) {
  const title = typeof raw?.title === "string" && raw.title.trim()
    ? raw.title.trim().slice(0, 160)
    : `Resource ${idx + 1}`;
  const url = typeof raw?.url === "string" && raw.url.trim() ? raw.url.trim().slice(0, 1000) : "";
  const classes = typeof raw?.classes === "string" ? raw.classes.trim() : "";
  if (isNonAcademicItem(title, url, classes)) return null;

  let rawType = String(raw?.type || "").trim().toLowerCase();
  // Moodle /mod/folder/ lecture folders whose title mentions "problem space" are slides/notes, not exercises.
  if (rawType === "exercises" && /\/mod\/folder\b/i.test(url) && !EXERCISE_ITEM_RE.test(title)) {
    rawType = "slides";
  }
  if (!VALID_ITEM_TYPES.has(rawType)) {
    if (/\/mod\/(?:assign|quiz)\b/i.test(url) || EXERCISE_ITEM_RE.test(title)) rawType = "exercises";
    else if (/\/mod\/(?:folder|resource)\b/i.test(url) || /\b(?:slides?|lecture|cours|pdf|ppt)\b/i.test(title)) rawType = "slides";
    else rawType = "notes";
  }
  const contentText = typeof raw?.contentText === "string" && raw.contentText.trim()
    ? raw.contentText.trim().slice(0, 12000)
    : "";
  return { title, type: rawType, url, contentText };
}

function normalizeWeeks(rawWeeks) {
  if (!Array.isArray(rawWeeks) || rawWeeks.length === 0) return null;
  const kept = [];
  let filteredSections = 0;

  for (let i = 0; i < Math.min(40, rawWeeks.length); i++) {
    const w = rawWeeks[i];
    if (!w || typeof w !== "object") continue;

    const rawTitle = typeof w.title === "string" ? w.title.trim().slice(0, 160) : "";
    if (isNonAcademicSection(rawTitle)) {
      filteredSections++;
      continue;
    }

    const rawItems = Array.isArray(w.items) ? w.items.slice(0, 50) : [];
    const items = rawItems.map(normalizeItem).filter(Boolean);

    // If a section contained items and 100% of them were non-academic admin items, skip the section.
    if (rawItems.length > 0 && items.length === 0) {
      filteredSections++;
      continue;
    }

    let topics = (Array.isArray(w.topics) ? w.topics : [])
      .map((t) => (typeof t === "string" ? t.trim().slice(0, 120) : ""))
      .filter((t) => t && !isNonAcademicItem(t));
    if (!topics.length) {
      topics = items.slice(0, 3).map((it) => it.title);
    }
    if (!topics.length && rawTitle) topics = [rawTitle];
    topics = [...new Set(topics)];

    const parsedNum = Number(w.weekNum);
    kept.push({
      rawWeekNum: Number.isInteger(parsedNum) && parsedNum >= 1 ? parsedNum : null,
      title: rawTitle,
      topics,
      items
    });
  }

  if (!kept.length) return [];

  // Preserve original week numbers when nothing was filtered and numbering starts cleanly at 1;
  // otherwise renumber academic modules sequentially 1..N so no gaps (e.g. from skipped "General") remain.
  const canPreserve = filteredSections === 0
    && kept.every((w) => w.rawWeekNum !== null)
    && new Set(kept.map((w) => w.rawWeekNum)).size === kept.length;

  const weeks = kept.map((w, idx) => {
    const weekNum = canPreserve ? w.rawWeekNum : idx + 1;
    const title = w.title || `Week ${weekNum}`;
    const topics = w.topics.length ? w.topics : [title];
    return { weekNum, title, topics, items: w.items };
  });

  return weeks.sort((a, b) => a.weekNum - b.weekNum);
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

function inferWeekDocType(week) {
  const items = week.items || [];
  if (!items.length) return "notes";
  if (items.some((i) => i.type === "slides" || /\/mod\/(?:folder|resource)\b/i.test(i.url || ""))) return "slides";
  if (items.every((i) => i.type === "exercises")) return "exercises";
  return "notes";
}

// Populates real ready `documents` + `lecture_notes` rows for each synced Moodle module/week (up to 20),
// preserving any user-uploaded non-Moodle files. Returns Map<weekNum, docId>.
function syncMoodleDocuments(db, courseId, courseTitle, moodleUrl, weeks, now) {
  db.prepare("DELETE FROM documents WHERE course_id = ? AND blob_sha LIKE 'moodle:%'").run(courseId);

  const insDoc = db.prepare(
    `INSERT INTO documents
      (id, course_id, filename, title, blob_sha, pdf_sha, mime, type, type_source, status, page_count, error, job_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, 'text/markdown', ?, 'auto', 'ready', ?, NULL, NULL, ?, ?)`
  );
  const insNotes = db.prepare(
    `INSERT OR REPLACE INTO lecture_notes
      (document_id, course_id, overview_md, sections, key_points, source_hash, prompt_version, model, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'moodle.1', 'moodle-sync', ?)`
  );

  const weekDocIds = new Map();
  for (const w of weeks.slice(0, 20)) {
    const docId = newId("d");
    const docTitle = w.title.slice(0, 120);
    const filename = `Week ${w.weekNum} — ${w.title} (Moodle)`.slice(0, 200);
    const blobSha = `moodle:${sha256(`${courseId}:w${w.weekNum}:${w.title}`).slice(0, 48)}`;
    const docType = inferWeekDocType(w);
    const pageCount = Math.max(1, w.items.length);

    insDoc.run(docId, courseId, filename, docTitle, blobSha, docType, pageCount, now + w.weekNum, now + w.weekNum);
    weekDocIds.set(w.weekNum, docId);

    const overviewParts = [
      `Synced from Moodle (${courseTitle}) — **${w.title}**.`,
      moodleUrl ? `Course link: ${moodleUrl}` : "",
      w.topics.length ? `Topics: ${w.topics.slice(0, 6).join(" · ")}` : ""
    ].filter(Boolean);

    const sections = w.items.length
      ? w.items.map((it, idx) => {
          const bodyLines = [
            `Type: ${it.type}`,
            it.url ? `Moodle resource: ${it.url}` : "",
            it.contentText || ""
          ].filter(Boolean);
          return {
            title: it.title,
            pageFrom: idx + 1,
            pageTo: idx + 1,
            bodyMd: bodyLines.join("\n\n")
          };
        })
      : [{ title: w.title, pageFrom: 1, pageTo: 1, bodyMd: overviewParts.join("\n\n") }];

    const keyPoints = w.topics.slice(0, 8);
    const notesHash = `moodle:${sha256(JSON.stringify([docTitle, sections, keyPoints]))}`;
    insNotes.run(docId, courseId, overviewParts.join("\n\n"), JSON.stringify(sections), JSON.stringify(keyPoints), notesHash, now);
  }
  return weekDocIds;
}

// Builds a structured, prerequisite-linked Course Map (<= 16 topics, graduated weights, linked doc IDs).
// Refreshes on Moodle re-import whenever no LLM-consolidated map from uploaded PDFs exists yet.
function upsertMoodleCourseMap(db, courseId, weeks, weekDocIds, now) {
  const existing = db.prepare("SELECT version, source_hash FROM course_maps WHERE course_id = ?").get(courseId);
  const hasUploadedDocs = Boolean(
    db.prepare("SELECT 1 FROM documents WHERE course_id = ? AND blob_sha NOT LIKE 'moodle:%' LIMIT 1").get(courseId)
  );
  const isMoodleManaged = !existing
    || String(existing.source_hash || "").startsWith("moodle:")
    || (existing.version <= 1 && !hasUploadedDocs);
  if (!isMoodleManaged) return;

  const MAX_TOPICS = 16;
  const topicEntries = [];
  const seenNames = new Set();
  let prevWeekPrimaryId = null;

  for (const w of weeks.slice(0, MAX_TOPICS)) {
    const docId = weekDocIds.get(w.weekNum) || null;
    const pageCount = Math.max(1, w.items.length);
    const itemTitlesLower = new Set(w.items.map((it) => it.title.toLowerCase()));

    // Use curated subtopics (up to 2 per week) only when the week explicitly supplies short conceptual topics
    // distinct from raw activity titles AND total topics will stay well under MAX_TOPICS.
    const distinctCurated = w.topics.filter(
      (t) => t.length <= 54 && !itemTitlesLower.has(t.toLowerCase()) && t.toLowerCase() !== w.title.toLowerCase()
    );
    const useSubtopics = weeks.length <= 6
      && distinctCurated.length >= 2
      && distinctCurated.length <= 3
      && topicEntries.length + 2 <= MAX_TOPICS;

    const chosenNames = useSubtopics ? distinctCurated.slice(0, 2) : [w.title];
    const itemPreview = w.items.slice(0, 3).map((it) => it.title).join("; ");
    const baseSummary = itemPreview
      ? `Week ${w.weekNum} (${w.title}): ${itemPreview}${w.items.length > 3 ? ` (+${w.items.length - 3} more)` : ""}.`
      : `Covered in Moodle Week ${w.weekNum}: ${w.title}.`;

    let weekPrimaryId = null;
    for (let idx = 0; idx < chosenNames.length; idx++) {
      const name = chosenNames[idx].slice(0, 120);
      const key = name.toLowerCase();
      if (seenNames.has(key) || topicEntries.length >= MAX_TOPICS) continue;
      seenNames.add(key);

      const id = `t${topicEntries.length + 1}`;
      if (!weekPrimaryId) weekPrimaryId = id;
      const prerequisites = idx === 0
        ? (prevWeekPrimaryId ? [prevWeekPrimaryId] : [])
        : [weekPrimaryId];

      // Graduated raw weight: richer modules with more lectures/assignments get proportionally larger weight.
      const rawWeight = (1 + Math.min(8, w.items.length) * 0.45) / chosenNames.length;
      topicEntries.push({
        id,
        name,
        summary: baseSummary,
        docs: docId ? [docId] : [],
        slideRefs: docId ? [{ documentId: docId, pageFrom: 1, pageTo: pageCount }] : [],
        weight: rawWeight,
        prerequisites
      });
    }
    if (weekPrimaryId) prevWeekPrimaryId = weekPrimaryId;
  }

  if (!topicEntries.length) return;
  const weightSum = topicEntries.reduce((s, t) => s + t.weight, 0) || 1;
  for (const t of topicEntries) {
    t.weight = Number((t.weight / weightSum).toFixed(4));
  }

  const map = { topics: topicEntries, glossary: [], formulas: [] };
  const hash = `moodle:${sha256(JSON.stringify(map))}`;
  db.prepare(
    "INSERT OR REPLACE INTO course_maps (course_id, map, version, source_hash, updated_at) VALUES (?, ?, 1, ?, ?)"
  ).run(courseId, JSON.stringify(map), hash, now);
}

// Indexes Moodle weeks & resource contentText into searchable chunks for grounding.js.
function indexMoodleChunks(db, courseId, courseTitle, weeks, weekDocIds, now) {
  const ins = db.prepare(
    `INSERT INTO chunks (id, course_id, level, document_id, page, page_to, exercise_id, title, text, topic_ids, content_hash, embedding, embed_model, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, '[]', ?, NULL, NULL, ?)`
  );

  db.prepare("DELETE FROM chunks WHERE course_id = ? AND id LIKE 'moodle:%'").run(courseId);

  for (const w of weeks) {
    const docId = weekDocIds.get(w.weekNum) || null;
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
      docId,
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
          docId,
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
  if (weeks === null) {
    return { ok: false, error: "weeks must be a non-empty list of Moodle weekly sections." };
  }
  if (weeks.length === 0) {
    return { ok: false, error: "No academic course weeks or modules found after filtering Moodle admin sections." };
  }

  const now = Date.now();
  const course = findOrCreateCourse(db, {
    courseId: typeof payload.courseId === "string" ? payload.courseId.trim() : null,
    courseTitle
  });

  const meta = setCourseMeta(db, course.id, {
    ...(payload.moodleUrl !== undefined ? { moodleUrl: payload.moodleUrl } : {}),
    ...(payload.examDate !== undefined ? { examDate: payload.examDate } : {})
  });

  const insWeek = db.prepare(
    `INSERT INTO moodle_weeks (id, course_id, week_num, title, topics_json, items_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  let itemsCount = 0;
  let documentsCount = 0;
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
    const weekDocIds = syncMoodleDocuments(db, course.id, course.title, meta.moodleUrl, weeks, now);
    documentsCount = weekDocIds.size;
    upsertMoodleCourseMap(db, course.id, weeks, weekDocIds, now);
    indexMoodleChunks(db, course.id, course.title, weeks, weekDocIds, now);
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
    documentsCount,
    studyPlan
  };
}
