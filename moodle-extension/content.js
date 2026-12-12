(function () {
  "use strict";

  if (window.__LEMANTHINK_MOODLE__) {
    return;
  }

  const DEFAULT_API_BASE = "https://lemanthink.harkeerat.workers.dev";
  const MAX_CONTENT_TEXT_LENGTH = 3000;
  const BANNER_ID = "lt-moodle-banner";
  const SECTION_SELECTOR = "li.section, .course-section, [data-moodle-week]";
  const ITEM_SELECTOR = ".activity, li.activity, [data-moodle-item]";
  const VALID_ITEM_TYPES = new Set(["slides", "exercises", "notes"]);

  const EXERCISES_RE =
    /(?:^|[^a-zA-Z0-9])(?:exercises?|exercices?|série(?:s)?|serie|homework|hw\s*\d*|tp\s*\d*|td\s*\d*|problem\s+(?:set|sheet|\d+)|probl[eè]me\s+\d+|exams?|examens?|midterms?|finals?|quiz(?:zes)?|assignments?|assign|devoirs?|worksheets?|reflection\s+essay)(?:[^a-zA-Z0-9]|$)/i;
  const SLIDES_RE =
    /(?:^|[^a-zA-Z0-9])(?:slides?|cours|lectures?|pdf|ppts?|pptx|presentations?|pr[eé]sentations?|diapos?|folder|case\s+study)(?:[^a-zA-Z0-9]|$)/i;

  const EXPLICIT_ACADEMIC_UNIT_RE = /\b(?:week|semaine|module|unit|chapter|chapitre)\s*\d+\b/i;
  const NON_ACADEMIC_SECTION_RE =
    /^(?:general|g[eé]n[eé]ral|student\s+grades?|grades?|notes?\s+d['’]examen|administration|course\s+info(?:rmation)?|informations?\s+du\s+cours|attendance|pr[eé]sence|welcome|bienvenue|announcements?|annonces?)$/i;
  const NON_ACADEMIC_CLASS_RE =
    /\bmodtype_(?:forum|feedback|choice|attendance|questionnaire)\b/i;
  const NON_ACADEMIC_URL_RE =
    /(?:\/mod\/(?:forum|feedback|choice|attendance|questionnaire)\b|spreadsheets.*gid=)/i;
  const NON_ACADEMIC_TITLE_EXACT_RE =
    /^(?:announcements?|annonces?|learning\s+support\s+resources|peer\s+(?:support|feedback(?:\s+form)?)|feedback\s+form|member\s+contribution\s+form|ai\s+coaches|grading\s+sheet(?:\s*\(.*\))?|zhichen|nastaran|verter)$/i;
  const NON_ACADEMIC_TITLE_PART_RE =
    /\b(?:grading\s+sheet|feedback\s+form|member\s+contribution|peer\s+support|peer\s+feedback)\b/i;

  function isNonAcademicSection(title) {
    const t = collapseWhitespace(title);
    if (!t) return false;
    if (EXPLICIT_ACADEMIC_UNIT_RE.test(t)) return false;
    return NON_ACADEMIC_SECTION_RE.test(t);
  }

  function isNonAcademicItem(title, url, classes) {
    const t = collapseWhitespace(title);
    const u = String(url || "").trim();
    const c = String(classes || "").trim();
    if (c && NON_ACADEMIC_CLASS_RE.test(c)) return true;
    if (u && NON_ACADEMIC_URL_RE.test(u)) return true;
    if (!t) return false;
    if (NON_ACADEMIC_TITLE_EXACT_RE.test(t)) return true;
    if (NON_ACADEMIC_TITLE_PART_RE.test(t)) return true;
    return false;
  }

  const OWL_ICON_SVG =
    '<svg class="lt-moodle-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">' +
    '<path d="M5 9.5C5 5.91 8.13 3 12 3s7 2.91 7 6.5V15c0 3.31-3.13 6-7 6s-7-2.69-7-6V9.5Z" stroke="currentColor" stroke-width="1.8"/>' +
    '<path d="M6.2 6.5 5 3.5l3 1.4M17.8 6.5 19 3.5l-3 1.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="9.25" cy="10.75" r="1.65" fill="currentColor"/>' +
    '<circle cx="14.75" cy="10.75" r="1.65" fill="currentColor"/>' +
    '<path d="M10.5 14.2 12 15.8l1.5-1.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
    "</svg>";

  let bannerDismissed = false;
  let bannerRefs = null;
  let activeSyncPromise = null;
  let mutationTimer = null;

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  function collapseWhitespace(str) {
    return String(str || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeApiBase(raw) {
    const cleaned = String(raw || "").trim().replace(/\/+$/, "");
    if (!cleaned) return DEFAULT_API_BASE;
    if (!/^https?:\/\//i.test(cleaned)) {
      return DEFAULT_API_BASE;
    }
    return cleaned;
  }

  function isSafeHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || "").trim());
  }

  function extractCleanText(el, extraExcludeSelector) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    const excludeSelector =
      ".accesshide, .sr-only, .visually-hidden, .lt-moodle-ask-btn, [data-lt-ui], script, style" +
      (extraExcludeSelector ? ", " + extraExcludeSelector : "");
    clone.querySelectorAll(excludeSelector).forEach((node) => node.remove());
    return collapseWhitespace(clone.textContent || "");
  }

  function dedupeContainers(nodes) {
    const list = Array.from(nodes || []);
    if (list.length <= 1) return list;

    // Exclude wrapper containers that enclose 2+ matched section/item candidates.
    const nonWrappers = list.filter((candidate) => {
      let containedCount = 0;
      for (const other of list) {
        if (other !== candidate && candidate.contains(other)) {
          containedCount += 1;
          if (containedCount >= 2) return false;
        }
      }
      return true;
    });

    // Exclude nested inner elements whose ancestor is already in the deduplicated set.
    const keepSet = new Set(nonWrappers);
    return nonWrappers.filter((candidate) => {
      let parent = candidate.parentElement;
      while (parent) {
        if (keepSet.has(parent)) return false;
        parent = parent.parentElement;
      }
      return true;
    });
  }

  function cleanCourseTitle(raw) {
    let title = collapseWhitespace(raw);
    if (!title) return "";

    title = title.replace(/^(?:Course|Cours)\s*:\s*/i, "");

    // Strip chained Moodle/EPFL suffixes such as "| Moodle | EPFL" or "- EPFL Moodle".
    for (let i = 0; i < 3; i += 1) {
      const next = title
        .replace(
          /\s*(?:\||-|–|—|::)\s*(?:EPFL\s*Moodle|Moodle\s*EPFL|EPFL|Moodle)\b.*$/i,
          ""
        )
        .trim();
      if (next === title) break;
      title = next;
    }

    return title;
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function normalizeDateValue(raw) {
    const text = collapseWhitespace(raw);
    if (!text) return "";

    const isoMatch = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (isoMatch) {
      return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    }

    const euMatch = text.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/);
    if (euMatch) {
      const day = parseInt(euMatch[1], 10);
      const month = parseInt(euMatch[2], 10);
      const year = parseInt(euMatch[3], 10);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return `${year}-${pad2(month)}-${pad2(day)}`;
      }
    }

    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) {
      const d = new Date(parsed);
      if (!Number.isNaN(d.getTime())) {
        return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      }
    }

    return text;
  }

  function parseNonNegativeInt(raw) {
    if (raw === null || raw === undefined) return null;
    const trimmed = String(raw).trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const value = parseInt(trimmed, 10);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  function uniqueStrings(list, maxItems) {
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      const cleaned = collapseWhitespace(raw);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
      if (maxItems && out.length >= maxItems) break;
    }
    return out;
  }

  function getSessionCacheKey() {
    try {
      const u = new URL(window.location.href);
      return `lt_moodle_course_${u.origin}${u.pathname}${u.search}`;
    } catch {
      return `lt_moodle_course_${window.location.href}`;
    }
  }

  function getCachedSyncEntry() {
    try {
      const raw = window.sessionStorage.getItem(getSessionCacheKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.courseId) return parsed;
    } catch {
      // Ignore storage errors (private mode / blocked sessionStorage).
    }
    return null;
  }

  function setCachedSyncEntry(entry) {
    try {
      window.sessionStorage.setItem(getSessionCacheKey(), JSON.stringify(entry));
    } catch {
      // Ignore storage errors.
    }
  }

  function getCachedCourseId(apiBase) {
    const cached = getCachedSyncEntry();
    if (!cached) return null;
    if (apiBase && cached.apiBase && cached.apiBase !== normalizeApiBase(apiBase)) {
      return null;
    }
    return cached.courseId || null;
  }

  function readStorageSettings() {
    return new Promise((resolve) => {
      const fallback = () => {
        try {
          const apiBase = normalizeApiBase(
            window.localStorage.getItem("lt_apiBase") || DEFAULT_API_BASE
          );
          const accessCode = window.localStorage.getItem("lt_accessCode") || "";
          resolve({ apiBase, accessCode });
        } catch {
          resolve({ apiBase: DEFAULT_API_BASE, accessCode: "" });
        }
      };

      if (
        typeof chrome !== "undefined" &&
        chrome.storage &&
        chrome.storage.local &&
        typeof chrome.storage.local.get === "function"
      ) {
        try {
          chrome.storage.local.get(
            { apiBase: DEFAULT_API_BASE, accessCode: "" },
            (result) => {
              if (chrome.runtime && chrome.runtime.lastError) {
                fallback();
                return;
              }
              resolve({
                apiBase: normalizeApiBase(result && result.apiBase),
                accessCode: String((result && result.accessCode) || "").trim()
              });
            }
          );
        } catch {
          fallback();
        }
      } else {
        fallback();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Moodle DOM Scraping
  // ---------------------------------------------------------------------------

  function scrapeCourseTitle() {
    const attrNode = document.querySelector("[data-moodle-course-title]");
    if (attrNode) {
      const fromAttr = cleanCourseTitle(
        attrNode.getAttribute("data-moodle-course-title")
      );
      if (fromAttr) return fromAttr;
      const fromText = cleanCourseTitle(extractCleanText(attrNode));
      if (fromText) return fromText;
    }

    const headerH1 = document.querySelector(".page-header-headings h1");
    if (headerH1) {
      const fromHeader = cleanCourseTitle(extractCleanText(headerH1));
      if (fromHeader) return fromHeader;
    }

    const firstH1 = document.querySelector("h1");
    if (firstH1) {
      const fromH1 = cleanCourseTitle(extractCleanText(firstH1));
      if (fromH1) return fromH1;
    }

    const fromDocTitle = cleanCourseTitle(document.title);
    return fromDocTitle || "Untitled Moodle Course";
  }

  function scrapeExamDate() {
    const el = document.querySelector("[data-moodle-exam-date]");
    if (!el) return "";
    const attrVal = el.getAttribute("data-moodle-exam-date");
    if (attrVal && attrVal.trim()) {
      return normalizeDateValue(attrVal);
    }
    if ("value" in el && typeof el.value === "string" && el.value.trim()) {
      return normalizeDateValue(el.value);
    }
    return normalizeDateValue(extractCleanText(el));
  }

  function extractItemTitle(itemEl) {
    const directAttr =
      itemEl.getAttribute("data-moodle-title") ||
      itemEl.getAttribute("data-title");
    if (directAttr && collapseWhitespace(directAttr)) {
      return collapseWhitespace(directAttr);
    }

    const titleSelectors = [
      "[data-moodle-item-title]",
      "[data-moodle-title]",
      ".instancename",
      ".activityname a",
      ".activityname",
      "a.aalink",
      ".item-title",
      ".activity-title"
    ];

    for (const sel of titleSelectors) {
      const node = itemEl.querySelector(sel);
      if (node && !node.closest("[data-lt-ui]")) {
        const text = extractCleanText(node);
        if (text) return text;
      }
    }

    const links = itemEl.querySelectorAll("a[href]");
    for (const link of links) {
      if (
        link.closest(
          "[data-lt-ui], [data-moodle-content], .contentafterlink, .activity-description"
        )
      ) {
        continue;
      }
      const text = extractCleanText(link);
      if (text) return text;
    }

    const heading = itemEl.querySelector("h3, h4, h5, strong");
    if (
      heading &&
      !heading.closest(
        "[data-lt-ui], [data-moodle-content], .contentafterlink, .activity-description"
      )
    ) {
      const text = extractCleanText(heading);
      if (text) return text;
    }

    const fallbackText = extractCleanText(
      itemEl,
      "[data-moodle-content], .contentafterlink, .activity-description"
    );
    return fallbackText.slice(0, 160);
  }

  function extractItemUrl(itemEl) {
    if (itemEl.matches && itemEl.matches("a[href]") && itemEl.href) {
      return itemEl.href;
    }

    const links = itemEl.querySelectorAll("a[href]");
    for (const link of links) {
      if (
        link.closest(
          "[data-lt-ui], [data-moodle-content], .contentafterlink, .activity-description"
        )
      ) {
        continue;
      }
      if (link.href) return link.href;
    }

    const dataUrl =
      itemEl.getAttribute("data-url") ||
      itemEl.getAttribute("data-moodle-url") ||
      "";
    return dataUrl.trim();
  }

  function extractItemContentText(itemEl) {
    let raw = "";

    const directContentAttr = itemEl.getAttribute("data-moodle-content");
    if (directContentAttr && directContentAttr.trim()) {
      raw = directContentAttr;
    } else {
      const contentNode = itemEl.querySelector(
        "[data-moodle-content], .contentafterlink, .activity-description"
      );
      if (contentNode) {
        const nodeAttr = contentNode.getAttribute("data-moodle-content");
        raw =
          nodeAttr && nodeAttr.trim()
            ? nodeAttr
            : extractCleanText(contentNode);
      } else {
        const dataContent = itemEl.getAttribute("data-content");
        if (dataContent && dataContent.trim()) {
          raw = dataContent;
        }
      }
    }

    const cleaned = collapseWhitespace(raw);
    if (cleaned.length > MAX_CONTENT_TEXT_LENGTH) {
      return cleaned.slice(0, MAX_CONTENT_TEXT_LENGTH).trim();
    }
    return cleaned;
  }

  function classifyItemType(itemEl, title, url) {
    const explicitCandidates = [
      itemEl.getAttribute("data-item-type"),
      itemEl.getAttribute("data-moodle-type")
    ];
    const typedChild = itemEl.querySelector(
      "[data-item-type], [data-moodle-type]"
    );
    if (typedChild) {
      explicitCandidates.push(
        typedChild.getAttribute("data-item-type"),
        typedChild.getAttribute("data-moodle-type")
      );
    }

    for (const candidate of explicitCandidates) {
      const normalized = String(candidate || "").trim().toLowerCase();
      if (VALID_ITEM_TYPES.has(normalized)) {
        return normalized;
      }
    }

    const signal = [
      title,
      itemEl.className || "",
      itemEl.getAttribute("data-modname") || "",
      itemEl.getAttribute("data-item-type") || "",
      itemEl.getAttribute("data-moodle-type") || "",
      url || ""
    ].join(" ");

    if (/\/mod\/(?:assign|quiz)\b/i.test(url || "") || EXERCISES_RE.test(signal)) {
      return "exercises";
    }
    if (
      /\/mod\/(?:folder|resource)\b/i.test(url || "") ||
      SLIDES_RE.test(signal) ||
      /\.(?:pdf|pptx?)(?:[?#]|$)/i.test(url || "")
    ) {
      return "slides";
    }
    return "notes";
  }

  function scrapeItem(itemEl) {
    const title = extractItemTitle(itemEl);
    const url = extractItemUrl(itemEl);
    const contentText = extractItemContentText(itemEl);
    if (!title && !url && !contentText) {
      return null;
    }
    const finalTitle = title || "Untitled Resource";
    const classes = String(itemEl.className || "");
    if (isNonAcademicItem(finalTitle, url, classes)) {
      return null;
    }
    const type = classifyItemType(itemEl, finalTitle, url);
    return {
      title: finalTitle,
      type,
      url,
      contentText
    };
  }

  function extractSectionTitle(sectionEl) {
    const attrOnSelf = sectionEl.getAttribute("data-moodle-week-title");
    if (attrOnSelf && collapseWhitespace(attrOnSelf)) {
      return collapseWhitespace(attrOnSelf);
    }

    const weekTitleNode = sectionEl.querySelector("[data-moodle-week-title]");
    if (weekTitleNode) {
      const attrVal = weekTitleNode.getAttribute("data-moodle-week-title");
      const text = collapseWhitespace(attrVal) || extractCleanText(weekTitleNode);
      if (text) return text;
    }

    const sectionNameNode = sectionEl.querySelector(".sectionname");
    if (sectionNameNode) {
      const text = extractCleanText(sectionNameNode);
      if (text) return text;
    }

    const headings = sectionEl.querySelectorAll("h2, h3");
    for (const h of headings) {
      if (h.closest(ITEM_SELECTOR) || h.closest("[data-lt-ui]")) continue;
      const text = extractCleanText(h);
      if (text) return text;
    }

    return "";
  }

  function extractSectionTopics(sectionEl, items) {
    const topics = [];

    const topicsAttrOnSelf = sectionEl.getAttribute("data-moodle-topics");
    if (topicsAttrOnSelf && topicsAttrOnSelf.trim()) {
      topics.push(...topicsAttrOnSelf.split(/[,;]+/));
    }

    sectionEl.querySelectorAll("[data-moodle-topics]").forEach((node) => {
      const attr = node.getAttribute("data-moodle-topics");
      if (attr && attr.trim()) {
        topics.push(...attr.split(/[,;]+/));
      } else {
        const text = extractCleanText(node);
        if (text) topics.push(...text.split(/[,;\n]+/));
      }
    });

    sectionEl.querySelectorAll("[data-moodle-topic]").forEach((node) => {
      const attr = node.getAttribute("data-moodle-topic");
      const text = collapseWhitespace(attr) || extractCleanText(node);
      if (text) topics.push(text);
    });

    if (topics.length === 0) {
      const summaryEl = sectionEl.querySelector(".summary");
      if (summaryEl) {
        const listItems = summaryEl.querySelectorAll("li");
        if (listItems.length > 0) {
          listItems.forEach((li) => {
            const text = extractCleanText(li);
            if (text && text.length <= 140) topics.push(text);
          });
        } else {
          const rawSummary = extractCleanText(summaryEl);
          if (rawSummary) {
            const parts = rawSummary.split(/[;•·\n]+/);
            if (parts.length > 1) {
              parts.forEach((p) => {
                if (collapseWhitespace(p).length <= 140) topics.push(p);
              });
            } else if (rawSummary.includes(",") && rawSummary.length <= 220) {
              rawSummary.split(",").forEach((p) => topics.push(p));
            } else if (rawSummary.length <= 140) {
              topics.push(rawSummary);
            }
          }
        }
      }
    }

    if (topics.length === 0 && items.length > 0) {
      items.forEach((item) => {
        if (item.title) topics.push(item.title);
      });
    }

    return uniqueStrings(topics, 15);
  }

  function parseWeekNumber(sectionEl, rawTitle) {
    const hasExplicitWeekAttr = sectionEl.hasAttribute("data-moodle-week");
    if (hasExplicitWeekAttr) {
      const n = parseNonNegativeInt(sectionEl.getAttribute("data-moodle-week"));
      if (n !== null) {
        return { weekNum: n, hasExplicitWeekAttr: true };
      }
    }

    const sectionIdAttr = parseNonNegativeInt(
      sectionEl.getAttribute("data-sectionid")
    );
    if (sectionIdAttr !== null) {
      return { weekNum: sectionIdAttr, hasExplicitWeekAttr };
    }

    const idAttr = sectionEl.getAttribute("id") || "";
    const idMatch = idAttr.match(/^section-(\d+)$/i) || idAttr.match(/section-(\d+)/i);
    if (idMatch) {
      return { weekNum: parseInt(idMatch[1], 10), hasExplicitWeekAttr };
    }

    if (rawTitle) {
      const titleMatch = rawTitle.match(/(?:Week|Semaine|W)\s*(\d+)/i);
      if (titleMatch) {
        return { weekNum: parseInt(titleMatch[1], 10), hasExplicitWeekAttr };
      }
    }

    return { weekNum: null, hasExplicitWeekAttr };
  }

  function scrapeCourseWithElements() {
    const courseTitle = scrapeCourseTitle();
    const scrapedExamDate = scrapeExamDate();
    const bannerDate =
      bannerRefs && bannerRefs.examDateInput
        ? bannerRefs.examDateInput.value.trim()
        : "";
    const examDate = bannerDate || scrapedExamDate;

    const sectionEls = dedupeContainers(document.querySelectorAll(SECTION_SELECTOR));
    const weeks = [];
    const itemPairs = [];
    let nextFallbackWeek = 1;

    for (const sectionEl of sectionEls) {
      const rawTitle = extractSectionTitle(sectionEl);
      if (isNonAcademicSection(rawTitle)) {
        continue;
      }

      const { weekNum: parsedNum, hasExplicitWeekAttr } = parseWeekNumber(
        sectionEl,
        rawTitle
      );

      const itemEls = dedupeContainers(sectionEl.querySelectorAll(ITEM_SELECTOR));
      const items = [];
      for (const itemEl of itemEls) {
        const item = scrapeItem(itemEl);
        if (item) {
          items.push(item);
          itemPairs.push({ el: itemEl, item });
        }
      }

      // Skip section 0 ONLY if it has zero items and no data-moodle-week, or if every item was filtered out as non-academic.
      if (parsedNum === 0 && items.length === 0 && !hasExplicitWeekAttr) {
        continue;
      }
      if (itemEls.length > 0 && items.length === 0 && !hasExplicitWeekAttr) {
        continue;
      }

      let weekNum;
      if (parsedNum !== null && parsedNum >= 1 && !weeks.some((w) => w.weekNum === parsedNum)) {
        weekNum = parsedNum;
        if (weekNum >= nextFallbackWeek) {
          nextFallbackWeek = weekNum + 1;
        }
      } else {
        weekNum = nextFallbackWeek;
        nextFallbackWeek += 1;
      }

      const title = rawTitle || `Week ${weekNum}`;
      const topics = extractSectionTopics(sectionEl, items).filter((t) => !isNonAcademicItem(t));

      weeks.push({
        weekNum,
        title,
        topics,
        items
      });
    }

    // Also locate any standalone [data-moodle-item] / .activity outside non-academic sections for Ask Prof Hoo buttons.
    const seenEls = new Set(itemPairs.map((pair) => pair.el));
    const allItemEls = dedupeContainers(document.querySelectorAll(ITEM_SELECTOR));
    for (const itemEl of allItemEls) {
      if (seenEls.has(itemEl)) continue;
      const parentSection = itemEl.closest(SECTION_SELECTOR);
      if (parentSection && isNonAcademicSection(extractSectionTitle(parentSection))) {
        continue;
      }
      const item = scrapeItem(itemEl);
      if (item) {
        itemPairs.push({ el: itemEl, item });
      }
    }

    const itemsCount = weeks.reduce((sum, w) => sum + w.items.length, 0);

    return {
      payload: {
        courseTitle,
        moodleUrl: window.location.href,
        examDate,
        weeks,
        weeksCount: weeks.length,
        itemsCount
      },
      itemPairs
    };
  }

  function scrapeCourse() {
    return scrapeCourseWithElements().payload;
  }

  // ---------------------------------------------------------------------------
  // Sync & Ask Prof Hoo Actions
  // ---------------------------------------------------------------------------

  async function syncCourse(options) {
    const opts = options || {};
    const openStudyPlan = opts.openStudyPlan !== false;

    if (activeSyncPromise) {
      const existing = await activeSyncPromise;
      if (existing.ok && openStudyPlan && existing.studyPlanUrl) {
        openExternalTab(existing.studyPlanUrl);
      }
      return existing;
    }

    const run = async () => {
      const stored = await readStorageSettings();
      const apiBase = normalizeApiBase(opts.apiBase || stored.apiBase);
      const accessCode =
        opts.accessCode !== undefined
          ? String(opts.accessCode || "").trim()
          : stored.accessCode;

      const scraped = scrapeCourse();
      const effectiveExamDate =
        opts.examDate !== undefined
          ? String(opts.examDate || "").trim()
          : scraped.examDate;

      if (
        bannerRefs &&
        bannerRefs.examDateInput &&
        /^\d{4}-\d{2}-\d{2}$/.test(effectiveExamDate)
      ) {
        bannerRefs.examDateInput.value = effectiveExamDate;
      }

      setBannerBusy(true, "Syncing course to LemanThink…");

      const body = {
        courseTitle: scraped.courseTitle,
        moodleUrl: window.location.href,
        examDate: effectiveExamDate,
        weeks: scraped.weeks
      };

      const headers = {
        "Content-Type": "application/json"
      };
      if (accessCode) {
        headers["X-Access-Code"] = accessCode;
      }

      try {
        const response = await fetch(`${apiBase}/api/moodle/import`, {
          method: "POST",
          headers,
          body: JSON.stringify(body)
        });

        let data = null;
        try {
          data = await response.json();
        } catch {
          data = null;
        }

        if (!response.ok) {
          const msg =
            (data && (data.error || data.message)) ||
            `Server returned HTTP ${response.status}`;
          throw new Error(msg);
        }

        const course = (data && data.course) || {
          id: (data && (data.courseId || data.id)) || "",
          title: scraped.courseTitle
        };

        if (!course.id) {
          throw new Error("Server response did not include course.id");
        }

        const weeksCount =
          typeof (data && data.weeksCount) === "number"
            ? data.weeksCount
            : scraped.weeks.length;
        const itemsCount =
          typeof (data && data.itemsCount) === "number"
            ? data.itemsCount
            : scraped.itemsCount;

        const studyPlanUrl = `${apiBase}/#/c/${encodeURIComponent(
          course.id
        )}`;

        setCachedSyncEntry({
          courseId: course.id,
          courseTitle: course.title || scraped.courseTitle,
          apiBase,
          syncedAt: Date.now()
        });

        setBannerStatus(
          "success",
          `Synced ${weeksCount} week${weeksCount === 1 ? "" : "s"}, ${itemsCount} item${itemsCount === 1 ? "" : "s"}!`,
          studyPlanUrl,
          "Open Spatial Desk →"
        );

        if (openStudyPlan) {
          openExternalTab(studyPlanUrl);
        }

        return {
          ok: true,
          course,
          weeksCount,
          itemsCount,
          studyPlanUrl
        };
      } catch (err) {
        const rawMsg =
          err && err.message ? err.message : "Failed to sync course.";
        const friendlyMsg = /failed to fetch|networkerror/i.test(rawMsg)
          ? `Cannot reach LemanThink at ${apiBase}. Make sure the server is running.`
          : rawMsg;

        setBannerStatus("error", friendlyMsg);
        return {
          ok: false,
          error: friendlyMsg
        };
      } finally {
        setBannerBusy(false);
      }
    };

    activeSyncPromise = run();
    try {
      return await activeSyncPromise;
    } finally {
      activeSyncPromise = null;
    }
  }

  function openExternalTab(url) {
    if (!isSafeHttpUrl(url)) return null;
    try {
      return window.open(url, "_blank", "noopener");
    } catch {
      return null;
    }
  }

  async function askProfHoo(item) {
    const stored = await readStorageSettings();
    const apiBase = normalizeApiBase(stored.apiBase);
    let courseId = getCachedCourseId(apiBase);

    if (!courseId) {
      const result = await syncCourse({
        apiBase,
        accessCode: stored.accessCode,
        openStudyPlan: false
      });
      if (!result.ok || !result.course || !result.course.id) {
        return { ok: false, error: result.error || "Sync failed" };
      }
      courseId = result.course.id;
    }

    const askQuery = encodeURIComponent(item.title || "this resource");
    const targetUrl = `${apiBase}/#/c/${encodeURIComponent(
      courseId
    )}?ask=${askQuery}`;

    const win = openExternalTab(targetUrl);
    if (!win) {
      setBannerStatus(
        "success",
        `Ready to ask Prof Hoo about "${item.title}".`,
        targetUrl,
        "Open in LemanThink →"
      );
    }

    return { ok: true, courseId, url: targetUrl };
  }

  // ---------------------------------------------------------------------------
  // UI Injection: Floating Banner & Inline "Ask Prof Hoo" Buttons
  // ---------------------------------------------------------------------------

  function setBannerBusy(isBusy, message) {
    if (!bannerRefs) return;
    bannerRefs.syncBtn.disabled = isBusy;
    bannerRefs.syncBtn.classList.toggle("lt-moodle-btn-loading", isBusy);
    bannerRefs.syncBtnLabel.textContent = isBusy
      ? "Syncing…"
      : "Sync Course to LemanThink";
    if (isBusy && message) {
      setBannerStatus("info", message);
    }
  }

  function setBannerStatus(kind, message, linkHref, linkLabel) {
    if (!bannerRefs) return;
    const statusEl = bannerRefs.statusEl;
    statusEl.hidden = false;
    statusEl.className = `lt-moodle-status lt-moodle-status--${kind}`;
    statusEl.textContent = "";

    const msgSpan = document.createElement("span");
    msgSpan.className = "lt-moodle-status-text";
    msgSpan.textContent = message;
    statusEl.appendChild(msgSpan);

    if (linkHref && isSafeHttpUrl(linkHref)) {
      const link = document.createElement("a");
      link.className = "lt-moodle-status-link";
      link.href = linkHref;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = linkLabel || "Open →";
      statusEl.appendChild(link);
    }
  }

  function ensureFloatingBanner(scraped) {
    if (bannerDismissed) return;

    let banner = document.getElementById(BANNER_ID);
    if (!banner) {
      banner = document.createElement("aside");
      banner.id = BANNER_ID;
      banner.className = "lt-moodle-banner";
      banner.setAttribute("data-lt-ui", "true");
      banner.setAttribute("aria-label", "LemanThink Moodle Sync");

      const header = document.createElement("div");
      header.className = "lt-moodle-banner-header";

      const brand = document.createElement("div");
      brand.className = "lt-moodle-brand";
      brand.innerHTML = OWL_ICON_SVG;

      const brandText = document.createElement("span");
      brandText.className = "lt-moodle-brand-title";
      brandText.textContent = "LemanThink · Prof Hoo";
      brand.appendChild(brandText);

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "lt-moodle-close-btn";
      closeBtn.setAttribute("aria-label", "Dismiss LemanThink banner");
      closeBtn.title = "Dismiss";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", () => {
        bannerDismissed = true;
        banner.remove();
        bannerRefs = null;
      });

      header.appendChild(brand);
      header.appendChild(closeBtn);

      const body = document.createElement("div");
      body.className = "lt-moodle-banner-body";

      const courseNameEl = document.createElement("div");
      courseNameEl.className = "lt-moodle-course-title";

      const statsEl = document.createElement("div");
      statsEl.className = "lt-moodle-stats";

      const dateRow = document.createElement("label");
      dateRow.className = "lt-moodle-date-row";

      const dateLabel = document.createElement("span");
      dateLabel.className = "lt-moodle-date-label";
      dateLabel.textContent = "Exam date (optional)";

      const examDateInput = document.createElement("input");
      examDateInput.type = "date";
      examDateInput.className = "lt-moodle-date-input";
      examDateInput.setAttribute("aria-label", "Optional exam date");

      dateRow.appendChild(dateLabel);
      dateRow.appendChild(examDateInput);

      const syncBtn = document.createElement("button");
      syncBtn.type = "button";
      syncBtn.className = "lt-moodle-sync-btn";

      const spinner = document.createElement("span");
      spinner.className = "lt-moodle-spinner";
      spinner.setAttribute("aria-hidden", "true");

      const syncBtnLabel = document.createElement("span");
      syncBtnLabel.textContent = "Sync Course to LemanThink";

      syncBtn.appendChild(spinner);
      syncBtn.appendChild(syncBtnLabel);

      syncBtn.addEventListener("click", () => {
        syncCourse({
          examDate: examDateInput.value.trim(),
          openStudyPlan: true
        });
      });

      const statusEl = document.createElement("div");
      statusEl.className = "lt-moodle-status";
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");
      statusEl.hidden = true;

      body.appendChild(courseNameEl);
      body.appendChild(statsEl);
      body.appendChild(dateRow);
      body.appendChild(syncBtn);
      body.appendChild(statusEl);

      banner.appendChild(header);
      banner.appendChild(body);
      document.body.appendChild(banner);

      bannerRefs = {
        banner,
        courseNameEl,
        statsEl,
        examDateInput,
        syncBtn,
        syncBtnLabel,
        statusEl
      };
    }

    bannerRefs.courseNameEl.textContent = scraped.courseTitle;
    bannerRefs.courseNameEl.title = scraped.courseTitle;
    bannerRefs.statsEl.textContent = `${scraped.weeksCount} week${
      scraped.weeksCount === 1 ? "" : "s"
    } · ${scraped.itemsCount} item${scraped.itemsCount === 1 ? "" : "s"}`;

    if (
      !bannerRefs.examDateInput.value &&
      /^\d{4}-\d{2}-\d{2}$/.test(scraped.examDate || "")
    ) {
      bannerRefs.examDateInput.value = scraped.examDate;
    }
  }

  function findAskButtonMountPoint(itemEl) {
    const preferred = [
      "[data-moodle-item-header]",
      ".activity-name-area",
      ".activityname",
      ".activityinstance",
      ".activity-item"
    ];
    for (const sel of preferred) {
      const target = itemEl.querySelector(sel);
      if (target && !target.closest("[data-lt-ui]")) {
        return target;
      }
    }
    return itemEl;
  }

  function injectAskButtons(itemPairs) {
    for (const { el, item } of itemPairs) {
      if (
        el.hasAttribute("data-lt-injected") ||
        el.querySelector(".lt-moodle-ask-btn")
      ) {
        continue;
      }

      el.setAttribute("data-lt-injected", "true");

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "lt-moodle-ask-btn";
      btn.setAttribute("data-lt-ui", "true");
      btn.title = `Ask Prof Hoo about "${item.title}" in LemanThink`;
      btn.innerHTML = OWL_ICON_SVG;

      const label = document.createElement("span");
      label.className = "lt-moodle-ask-label";
      label.textContent = "Ask Prof Hoo";
      btn.appendChild(label);

      btn.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();

        if (btn.disabled) return;
        btn.disabled = true;
        btn.classList.add("lt-moodle-ask-btn--loading");
        label.textContent = "Opening…";

        const res = await askProfHoo(item);
        btn.classList.remove("lt-moodle-ask-btn--loading");

        if (res.ok) {
          label.textContent = "Opened ✓";
          window.setTimeout(() => {
            label.textContent = "Ask Prof Hoo";
            btn.disabled = false;
          }, 1400);
        } else {
          label.textContent = "Retry";
          btn.disabled = false;
        }
      });

      const mount = findAskButtonMountPoint(el);
      mount.appendChild(btn);
    }
  }

  function injectUI() {
    if (!document.body) return null;
    const { payload, itemPairs } = scrapeCourseWithElements();
    ensureFloatingBanner(payload);
    injectAskButtons(itemPairs);
    return payload;
  }

  function observeDynamicMoodleUpdates() {
    if (typeof MutationObserver === "undefined" || !document.body) return;

    const observer = new MutationObserver((mutations) => {
      let relevant = false;
      for (const m of mutations) {
        if (m.type !== "childList" || m.addedNodes.length === 0) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (
            node.matches &&
            (node.matches("[data-lt-ui]") || node.closest("[data-lt-ui]"))
          ) {
            continue;
          }
          if (
            node.matches &&
            (node.matches(SECTION_SELECTOR) ||
              node.matches(ITEM_SELECTOR) ||
              node.querySelector(ITEM_SELECTOR) ||
              node.querySelector(SECTION_SELECTOR))
          ) {
            relevant = true;
            break;
          }
        }
        if (relevant) break;
      }

      if (!relevant) return;
      if (mutationTimer) window.clearTimeout(mutationTimer);
      mutationTimer = window.setTimeout(() => {
        mutationTimer = null;
        injectUI();
      }, 250);
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------------------
  // Extension Message Bridge
  // ---------------------------------------------------------------------------

  if (
    typeof chrome !== "undefined" &&
    chrome.runtime &&
    chrome.runtime.onMessage &&
    typeof chrome.runtime.onMessage.addListener === "function"
  ) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== "object") return false;

      if (message.type === "LEMANTHINK_SCRAPE") {
        const scraped = scrapeCourse();
        sendResponse({ ok: true, ...scraped });
        return false;
      }

      if (message.type === "LEMANTHINK_SYNC") {
        syncCourse({
          apiBase: message.apiBase,
          examDate: message.examDate,
          accessCode: message.accessCode,
          openStudyPlan: message.openStudyPlan !== false
        })
          .then((result) => sendResponse(result))
          .catch((err) =>
            sendResponse({
              ok: false,
              error: (err && err.message) || "Unexpected sync error."
            })
          );
        return true;
      }

      return false;
    });
  }

  // ---------------------------------------------------------------------------
  // Bootstrap & Testability Hook
  // ---------------------------------------------------------------------------

  window.__LEMANTHINK_MOODLE__ = {
    version: "1.0.0",
    scrapeCourse,
    syncCourse,
    askProfHoo,
    injectUI,
    getCachedCourseId
  };

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        injectUI();
        observeDynamicMoodleUpdates();
      },
      { once: true }
    );
  } else {
    injectUI();
    observeDynamicMoodleUpdates();
  }
})();
