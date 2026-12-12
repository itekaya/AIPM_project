(function () {
  "use strict";

  const DEFAULT_API_BASE = "https://lemanthink.harkeerat.workers.dev";

  const courseTitleEl = document.getElementById("courseTitle");
  const weeksPillEl = document.getElementById("weeksPill");
  const itemsPillEl = document.getElementById("itemsPill");
  const courseHintEl = document.getElementById("courseHint");

  const syncForm = document.getElementById("syncForm");
  const apiBaseInput = document.getElementById("apiBaseInput");
  const examDateInput = document.getElementById("examDateInput");
  const accessCodeInput = document.getElementById("accessCodeInput");
  const toggleCodeBtn = document.getElementById("toggleCodeBtn");
  const syncBtn = document.getElementById("syncBtn");
  const syncBtnLabel = document.getElementById("syncBtnLabel");
  const statusBanner = document.getElementById("statusBanner");
  const openAppLink = document.getElementById("openAppLink");
  const refreshBtn = document.getElementById("refreshBtn");

  let activeTabId = null;
  let detectedCourse = null;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  function normalizeApiBase(raw) {
    const cleaned = String(raw || "").trim().replace(/\/+$/, "");
    if (!cleaned) return DEFAULT_API_BASE;
    return cleaned;
  }

  function isValidHttpUrl(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  function isMoodleLikeUrl(url) {
    return /^https:\/\/moodle\.epfl\.ch\//i.test(url || "") ||
      /^http:\/\/(?:127\.0\.0\.1|localhost):3000\/moodle-demo\.html/i.test(
        url || ""
      );
  }

  function hasChromeStorage() {
    return (
      typeof chrome !== "undefined" &&
      chrome.storage &&
      chrome.storage.local &&
      typeof chrome.storage.local.get === "function"
    );
  }

  function hasChromeTabs() {
    return (
      typeof chrome !== "undefined" &&
      chrome.tabs &&
      typeof chrome.tabs.query === "function"
    );
  }

  function loadSettings() {
    return new Promise((resolve) => {
      if (hasChromeStorage()) {
        chrome.storage.local.get(
          { apiBase: DEFAULT_API_BASE, accessCode: "" },
          (result) => {
            if (chrome.runtime && chrome.runtime.lastError) {
              resolve({ apiBase: DEFAULT_API_BASE, accessCode: "" });
              return;
            }
            resolve({
              apiBase: normalizeApiBase(result && result.apiBase),
              accessCode: String((result && result.accessCode) || "")
            });
          }
        );
      } else {
        try {
          resolve({
            apiBase: normalizeApiBase(
              window.localStorage.getItem("lt_apiBase") || DEFAULT_API_BASE
            ),
            accessCode: window.localStorage.getItem("lt_accessCode") || ""
          });
        } catch {
          resolve({ apiBase: DEFAULT_API_BASE, accessCode: "" });
        }
      }
    });
  }

  function saveSettings(apiBase, accessCode) {
    const normalized = normalizeApiBase(apiBase);
    const code = String(accessCode || "").trim();

    if (hasChromeStorage()) {
      return new Promise((resolve) => {
        chrome.storage.local.set(
          { apiBase: normalized, accessCode: code },
          () => resolve()
        );
      });
    }

    try {
      window.localStorage.setItem("lt_apiBase", normalized);
      window.localStorage.setItem("lt_accessCode", code);
    } catch {
      // Ignore storage errors outside extension context.
    }
    return Promise.resolve();
  }

  function openTab(url) {
    if (!isValidHttpUrl(url)) return;
    if (hasChromeTabs() && typeof chrome.tabs.create === "function") {
      chrome.tabs.create({ url });
    } else {
      window.open(url, "_blank", "noopener");
    }
  }

  function updateAppLink() {
    const base = normalizeApiBase(apiBaseInput.value);
    const href = isValidHttpUrl(base) ? base : DEFAULT_API_BASE;
    openAppLink.href = href;
  }

  function setStatus(kind, message, linkHref, linkLabel) {
    statusBanner.hidden = false;
    statusBanner.className = `status-banner status-banner--${kind}`;
    statusBanner.textContent = "";

    const textNode = document.createElement("span");
    textNode.textContent = message;
    statusBanner.appendChild(textNode);

    if (linkHref && isValidHttpUrl(linkHref)) {
      const link = document.createElement("a");
      link.className = "status-link";
      link.href = linkHref;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = linkLabel || "Open →";
      link.addEventListener("click", (e) => {
        e.preventDefault();
        openTab(linkHref);
      });
      statusBanner.appendChild(link);
    }
  }

  function clearStatus() {
    statusBanner.hidden = true;
    statusBanner.textContent = "";
  }

  function setSyncBusy(isBusy) {
    syncBtn.disabled = isBusy || !activeTabId || !detectedCourse;
    syncBtn.classList.toggle("is-loading", isBusy);
    syncBtnLabel.textContent = isBusy
      ? "Syncing…"
      : "Sync Course to LemanThink";
  }

  function renderNoCourse(title, hint) {
    detectedCourse = null;
    courseTitleEl.textContent = title;
    weeksPillEl.hidden = true;
    itemsPillEl.hidden = true;
    courseHintEl.hidden = false;
    courseHintEl.textContent = hint;
    syncBtn.disabled = true;
  }

  function renderDetectedCourse(data) {
    detectedCourse = data;
    const weeksCount =
      typeof data.weeksCount === "number"
        ? data.weeksCount
        : Array.isArray(data.weeks)
          ? data.weeks.length
          : 0;
    const itemsCount =
      typeof data.itemsCount === "number"
        ? data.itemsCount
        : Array.isArray(data.weeks)
          ? data.weeks.reduce(
              (sum, w) => sum + (Array.isArray(w.items) ? w.items.length : 0),
              0
            )
          : 0;

    courseTitleEl.textContent = data.courseTitle || "Untitled Moodle Course";
    weeksPillEl.hidden = false;
    itemsPillEl.hidden = false;
    weeksPillEl.textContent = `${weeksCount} week${weeksCount === 1 ? "" : "s"}`;
    itemsPillEl.textContent = `${itemsCount} item${itemsCount === 1 ? "" : "s"}`;

    if (weeksCount === 0 && itemsCount === 0) {
      courseHintEl.hidden = false;
      courseHintEl.textContent =
        "No weekly sections found on this page yet. Navigate into a specific Moodle course view to sync its weeks.";
    } else {
      courseHintEl.hidden = true;
      courseHintEl.textContent = "";
    }

    if (
      !examDateInput.value &&
      /^\d{4}-\d{2}-\d{2}$/.test(data.examDate || "")
    ) {
      examDateInput.value = data.examDate;
    }

    syncBtn.disabled = false;
  }

  // ---------------------------------------------------------------------------
  // Tab Communication
  // ---------------------------------------------------------------------------

  function queryActiveTab() {
    return new Promise((resolve) => {
      if (!hasChromeTabs()) {
        resolve(null);
        return;
      }
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null);
      });
    });
  }

  function sendTabMessage(tabId, message) {
    return new Promise((resolve, reject) => {
      if (!hasChromeTabs() || typeof chrome.tabs.sendMessage !== "function") {
        reject(new Error("Chrome tabs API unavailable."));
        return;
      }
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(response);
      });
    });
  }

  async function detectActiveCourse() {
    clearStatus();
    courseTitleEl.textContent = "Scanning active tab…";
    weeksPillEl.hidden = true;
    itemsPillEl.hidden = true;
    courseHintEl.hidden = true;
    syncBtn.disabled = true;

    const tab = await queryActiveTab();
    if (!tab || typeof tab.id !== "number") {
      activeTabId = null;
      renderNoCourse(
        "No active browser tab detected",
        "Open an EPFL Moodle course page and try again."
      );
      return;
    }

    activeTabId = tab.id;

    try {
      const response = await sendTabMessage(tab.id, {
        type: "LEMANTHINK_SCRAPE"
      });
      if (response && response.ok) {
        renderDetectedCourse(response);
      } else {
        renderNoCourse(
          "Could not read Moodle course",
          (response && response.error) ||
            "Open a Moodle course page and click Rescan page."
        );
      }
    } catch {
      if (isMoodleLikeUrl(tab.url)) {
        renderNoCourse(
          "Moodle page needs a quick reload",
          "Reload this tab once so LemanThink can attach to the page, then reopen this popup."
        );
      } else {
        renderNoCourse(
          "Not a Moodle course page",
          "Navigate to https://moodle.epfl.ch or http://127.0.0.1:3000/moodle-demo.html to sync a course."
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Event Wiring
  // ---------------------------------------------------------------------------

  apiBaseInput.addEventListener("input", () => {
    updateAppLink();
  });

  apiBaseInput.addEventListener("change", () => {
    const normalized = normalizeApiBase(apiBaseInput.value);
    apiBaseInput.value = normalized;
    updateAppLink();
    saveSettings(normalized, accessCodeInput.value);
  });

  accessCodeInput.addEventListener("change", () => {
    saveSettings(apiBaseInput.value, accessCodeInput.value);
  });

  toggleCodeBtn.addEventListener("click", () => {
    const isPassword = accessCodeInput.type === "password";
    accessCodeInput.type = isPassword ? "text" : "password";
    toggleCodeBtn.textContent = isPassword ? "Hide" : "Show";
    toggleCodeBtn.setAttribute(
      "aria-label",
      isPassword ? "Hide access code" : "Show access code"
    );
  });

  openAppLink.addEventListener("click", (event) => {
    event.preventDefault();
    updateAppLink();
    openTab(openAppLink.href);
  });

  refreshBtn.addEventListener("click", () => {
    detectActiveCourse();
  });

  syncForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!activeTabId) {
      setStatus("error", "No Moodle course tab is active.");
      return;
    }

    const apiBase = normalizeApiBase(apiBaseInput.value);
    if (!isValidHttpUrl(apiBase)) {
      setStatus(
        "error",
        "Please enter a valid http:// or https:// LemanThink server URL."
      );
      apiBaseInput.focus();
      return;
    }

    const examDate = examDateInput.value.trim();
    const accessCode = accessCodeInput.value.trim();

    apiBaseInput.value = apiBase;
    updateAppLink();
    await saveSettings(apiBase, accessCode);

    setSyncBusy(true);
    setStatus("info", "Syncing course to LemanThink…");

    try {
      const response = await sendTabMessage(activeTabId, {
        type: "LEMANTHINK_SYNC",
        apiBase,
        examDate,
        accessCode,
        openStudyPlan: false
      });

      if (response && response.ok) {
        const wCount = response.weeksCount ?? 0;
        const iCount = response.itemsCount ?? 0;
        setStatus(
          "success",
          `Synced ${wCount} week${wCount === 1 ? "" : "s"}, ${iCount} item${iCount === 1 ? "" : "s"}!`,
          response.studyPlanUrl,
          "Open Study Plan →"
        );
        if (response.studyPlanUrl) {
          openTab(response.studyPlanUrl);
        }
      } else {
        setStatus(
          "error",
          (response && response.error) || "Sync failed. Check server logs."
        );
      }
    } catch (err) {
      setStatus(
        "error",
        (err && err.message) ||
          "Could not reach the Moodle page. Reload the tab and try again."
      );
    } finally {
      setSyncBusy(false);
    }
  });

  // ---------------------------------------------------------------------------
  // Initialize
  // ---------------------------------------------------------------------------

  async function init() {
    const settings = await loadSettings();
    apiBaseInput.value = settings.apiBase;
    accessCodeInput.value = settings.accessCode;
    updateAppLink();
    await detectActiveCourse();
  }

  init();
})();
