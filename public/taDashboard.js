// Professor & TA Governance Console: emergency AI kill switch, live telemetry KPIs,
// flagged hint triage queue, and cohort-aggregated anonymous misconception hotspots.
import { api } from "./api.js";
import { explainError } from "./errors.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const REASON_LABELS = {
  wrong_math: "Wrong math",
  leaked_answer: "Leaked answer",
  confusing: "Confusing",
  bad_ocr: "Bad OCR"
};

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

function makeShieldIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.style.width = "14px";
  svg.style.height = "14px";
  svg.style.flex = "none";

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M12 2.5 L19.5 5.8 V11.5 C19.5 16.4 16.3 20.5 12 21.8 C7.7 20.5 4.5 16.4 4.5 11.5 V5.8 L12 2.5 Z");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linejoin", "round");

  const check = document.createElementNS(SVG_NS, "path");
  check.setAttribute("d", "M9 12.2 L11.2 14.4 L15.5 9.8");
  check.setAttribute("fill", "none");
  check.setAttribute("stroke", "currentColor");
  check.setAttribute("stroke-width", "2");
  check.setAttribute("stroke-linecap", "round");
  check.setAttribute("stroke-linejoin", "round");

  svg.append(path, check);
  return svg;
}

function toMs(ts) {
  if (!ts) return 0;
  if (typeof ts === "number") {
    if (!Number.isFinite(ts) || ts <= 0) return 0;
    return ts < 1e12 ? ts * 1000 : ts;
  }
  const parsed = Date.parse(String(ts));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function relativeTime(ts) {
  const ms = toMs(ts);
  if (!ms) return "—";
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 45) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  if (sec < 7 * 86400) return `${Math.floor(sec / 86400)} d ago`;
  return new Date(ms).toLocaleDateString();
}

function exactTime(ts) {
  const ms = toMs(ts);
  if (!ms) return "";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function fmtMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
}

function fmtFlagRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return "0.0%";
  const pct = n > 1 ? n : n * 100;
  return `${Math.min(100, pct).toFixed(1)}%`;
}

function fmtReason(reason) {
  const key = String(reason || "").trim().toLowerCase();
  if (REASON_LABELS[key]) return REASON_LABELS[key];
  if (!key) return "Flagged hint";
  const cleaned = key.replace(/_/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function reasonSlug(reason) {
  const key = String(reason || "other").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return key || "other";
}

function truncate(text, max = 260) {
  const s = String(text || "").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function normalizeWeakPct(weakScore) {
  const n = Number(weakScore);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const pct = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function hotspotSeverity(weakPct) {
  if (weakPct >= 65) return { tier: "high", color: "#C82323" };
  if (weakPct >= 40) return { tier: "med", color: "#B36B12" };
  return { tier: "low", color: "#575652" };
}

function buildSkeleton() {
  return h(
    "div",
    { class: "ta-loading", "aria-busy": "true", "aria-live": "polite" },
    h("div", { class: "ta-skel-bar wide" }),
    h("div", { class: "ta-skel-card tall" }),
    h(
      "div",
      { class: "ta-skel-kpis" },
      [0, 1, 2, 3].map(() => h("div", { class: "ta-skel-card" }))
    ),
    h("p", { class: "ta-loading-note" }, "Loading governance telemetry & flagged hint queue…")
  );
}

export function renderTaDashboard(courseId) {
  const root = h("section", { class: "ta-dashboard" });
  let loadToken = 0;
  let filterMode = "open"; // "open" | "all"
  let scopeMode = courseId ? "course" : "all"; // "course" | "all"
  let lastData = null;

  function renderErrorState(err) {
    root.replaceChildren(
      h(
        "div",
        { class: "ta-error-card" },
        h("h2", { class: "ta-title" }, "Professor & TA Governance Console"),
        h("p", { class: "view-error" }, explainError(err)),
        h(
          "button",
          { type: "button", class: "btn primary", onclick: () => load({ silent: false }) },
          "Retry"
        )
      )
    );
  }

  function renderView(data) {
    const ks = {
      enabled: Boolean(data?.killSwitch?.enabled),
      reason: String(data?.killSwitch?.reason || ""),
      updatedAt: data?.killSwitch?.updatedAt || 0
    };
    const rawFlags = Array.isArray(data?.flags)
      ? data.flags.map((f, idx) => ({ ...f, id: String(f?.id ?? `flag-${idx}`), resolved: Boolean(f?.resolved) }))
      : [];
    const flags = scopeMode === "course" && courseId
      ? rawFlags.filter((f) => !f.courseId || f.courseId === courseId)
      : rawFlags;
    const hotspots = Array.isArray(data?.hotspots) ? data.hotspots : [];
    const summary = {
      turns: Number(data?.summary?.turns || 0),
      flagRate: Number(data?.summary?.flagRate || 0),
      p50LatencyMs: Number(data?.summary?.p50LatencyMs || 0),
      p95LatencyMs: Number(data?.summary?.p95LatencyMs || 0),
      avgCostChf: Number(data?.summary?.avgCostChf || 0)
    };

    // --- 1. Governance Header ---
    const scopeSwitch = courseId
      ? h(
          "div",
          { class: "ta-scope-switch", role: "group", "aria-label": "Telemetry scope" },
          h(
            "button",
            {
              type: "button",
              class: scopeMode === "course" ? "ta-scope-btn active" : "ta-scope-btn",
              "aria-pressed": String(scopeMode === "course"),
              onclick: () => {
                if (scopeMode === "course") return;
                scopeMode = "course";
                load({ silent: true });
              }
            },
            "This course"
          ),
          h(
            "button",
            {
              type: "button",
              class: scopeMode === "all" ? "ta-scope-btn active" : "ta-scope-btn",
              "aria-pressed": String(scopeMode === "all"),
              onclick: () => {
                if (scopeMode === "all") return;
                scopeMode = "all";
                load({ silent: true });
              }
            },
            "All courses"
          )
        )
      : null;
    let refreshing = false;
    const refreshBtn = h(
      "button",
      {
        type: "button",
        class: "btn small ta-refresh-btn",
        onclick: async () => {
          if (refreshing) return;
          refreshing = true;
          refreshBtn.disabled = true;
          refreshBtn.textContent = "Refreshing…";
          await load({ silent: true });
          refreshing = false;
          if (refreshBtn.isConnected) {
            refreshBtn.disabled = false;
            refreshBtn.textContent = "Refresh";
          }
        }
      },
      "Refresh"
    );

    const header = h(
      "header",
      { class: "ta-header" },
      h(
        "div",
        { class: "ta-header-left" },
        h("h2", { class: "ta-title" }, "Professor & TA Governance Console"),
        h(
          "p",
          { class: "ta-subtitle" },
          "Live course kill switch, flagged hint triage & anonymous cohort misconception signals"
        )
      ),
      h(
        "div",
        { class: "ta-header-right" },
        scopeSwitch,
        h(
          "span",
          { class: "ta-privacy-pill" },
          makeShieldIcon(),
          h("span", {}, "Zero Student PII · Swiss Azure CH")
        ),
        refreshBtn
      )
    );

    // --- 2. Emergency AI Kill Switch Card ---
    const ksDot = h("span", { class: "ta-ks-dot", "aria-hidden": "true" });
    const ksBadgeText = h("span", { class: "ta-ks-status-text" });
    const ksStatusBadge = h("div", { class: "ta-ks-status" }, ksDot, ksBadgeText);
    const ksMetaLine = h("p", { class: "ta-ks-meta" });
    const ksNotice = h("p", { class: "ta-ks-notice", hidden: true });

    const reasonInput = h("input", {
      type: "text",
      class: "text-input ta-ks-reason",
      maxlength: "160",
      placeholder: "Reason (e.g. Exam period)",
      "aria-label": "Reason for toggling AI kill switch",
      value: ks.reason
    });
    reasonInput.value = ks.reason;

    let ksBusy = false;
    const ksToggleBtn = h("button", { type: "button", class: "btn ta-ks-btn" });

    const ksCard = h(
      "section",
      { class: "ta-killswitch-card", "aria-live": "polite" },
      h(
        "div",
        { class: "ta-ks-info" },
        h(
          "div",
          { class: "ta-ks-top-row" },
          ksStatusBadge,
          h("span", { class: "ta-sla-badge" }, "Course kill switch · takes effect < 1 s")
        ),
        ksMetaLine,
        ksNotice
      ),
      h("div", { class: "ta-ks-controls" }, reasonInput, ksToggleBtn)
    );

    function syncKillSwitchUi() {
      ksCard.classList.toggle("engaged", ks.enabled);
      ksDot.className = ks.enabled ? "ta-ks-dot engaged" : "ta-ks-dot standby";
      ksBadgeText.textContent = ks.enabled
        ? "AI tutor paused — kill switch engaged"
        : "AI tutor active — kill switch on standby";

      const parts = [];
      if (ks.reason) parts.push(`Reason: ${ks.reason}`);
      if (ks.updatedAt) {
        const rel = relativeTime(ks.updatedAt);
        const exact = exactTime(ks.updatedAt);
        parts.push(exact ? `Updated ${rel} (${exact})` : `Updated ${rel}`);
      } else {
        parts.push("Standby — no emergency pause triggered yet");
      }
      ksMetaLine.textContent = parts.join(" · ");

      ksToggleBtn.className = ks.enabled
        ? "btn ta-ks-btn resume"
        : "btn ta-ks-btn pause";
      ksToggleBtn.textContent = ks.enabled ? "Resume AI Tutor" : "Pause AI Tutor";
    }

    ksToggleBtn.addEventListener("click", async () => {
      if (ksBusy) return;
      ksBusy = true;
      const nextEnabled = !ks.enabled;
      const nextReason = reasonInput.value.trim();

      ksToggleBtn.disabled = true;
      reasonInput.disabled = true;
      ksNotice.hidden = true;
      ksToggleBtn.textContent = nextEnabled ? "Pausing AI Tutor…" : "Resuming AI Tutor…";

      try {
        const res = await api("/api/admin/killswitch", {
          method: "POST",
          body: { enabled: nextEnabled, reason: nextReason }
        });
        const updated = res?.killSwitch || res || {};
        ks.enabled = updated.enabled !== undefined ? Boolean(updated.enabled) : nextEnabled;
        ks.reason = updated.reason !== undefined ? String(updated.reason || "") : nextReason;
        ks.updatedAt = updated.updatedAt || Date.now();
        reasonInput.value = ks.reason;
        syncKillSwitchUi();

        ksNotice.className = ks.enabled ? "ta-ks-notice warn" : "ta-ks-notice ok";
        ksNotice.textContent = ks.enabled
          ? "Emergency kill switch engaged — student AI hints are paused immediately."
          : "AI tutor resumed — Socratic hints are active again.";
        ksNotice.hidden = false;
      } catch (err) {
        syncKillSwitchUi();
        ksNotice.className = "ta-ks-notice error";
        ksNotice.textContent = explainError(err);
        ksNotice.hidden = false;
      } finally {
        ksBusy = false;
        ksToggleBtn.disabled = false;
        reasonInput.disabled = false;
      }
    });

    syncKillSwitchUi();

    // --- 3. Telemetry KPI Row ---
    const openFlagSubEl = h("span", { class: "ta-kpi-sub" });
    function updateOpenFlagSub() {
      const openCount = flags.filter((f) => !f.resolved).length;
      openFlagSubEl.textContent = `${openCount} open flag${openCount === 1 ? "" : "s"} · ${flags.length} total`;
    }
    updateOpenFlagSub();

    const kpiCard = (label, value, subNodeOrText, accentClass = "") =>
      h(
        "div",
        { class: accentClass ? `ta-kpi-card ${accentClass}` : "ta-kpi-card" },
        h("span", { class: "ta-kpi-label" }, label),
        h("strong", { class: "ta-kpi-val" }, value),
        subNodeOrText instanceof Node
          ? subNodeOrText
          : h("span", { class: "ta-kpi-sub" }, subNodeOrText)
      );

    const kpiGrid = h(
      "div",
      { class: "ta-kpi-grid" },
      kpiCard(
        "Response Latency",
        `${fmtMs(summary.p50LatencyMs)} / ${fmtMs(summary.p95LatencyMs)}`,
        "p50 median / p95 tail latency"
      ),
      kpiCard(
        "Flag Rate",
        fmtFlagRate(summary.flagRate),
        openFlagSubEl,
        flags.some((f) => !f.resolved) ? "has-alert" : ""
      ),
      kpiCard(
        "Total Student Turns",
        summary.turns.toLocaleString("en-US"),
        "Non-internal Socratic turns"
      ),
      kpiCard(
        "Est. Azure CH Cost",
        `CHF ${summary.avgCostChf.toFixed(4)} / turn`,
        `CHF ${(summary.avgCostChf * 3).toFixed(4)} / 3-turn exercise`
      )
    );

    // --- 4A. Left Panel: Flagged Hints Queue ---
    const flagErrorEl = h("p", { class: "view-error ta-flag-error", hidden: true });
    const flagListWrap = h("div", { class: "ta-flag-list-wrap" });

    const openFilterBtn = h("button", {
      type: "button",
      class: "ta-filter-pill",
      onclick: () => {
        filterMode = "open";
        renderFlagsList();
      }
    });
    const allFilterBtn = h("button", {
      type: "button",
      class: "ta-filter-pill",
      onclick: () => {
        filterMode = "all";
        renderFlagsList();
      }
    });
    function scopedFlags() {
      return flags;
    }

    function updateFilterPills() {
      const scoped = scopedFlags();
      const openCount = scoped.filter((f) => !f.resolved).length;
      openFilterBtn.textContent = `Open (${openCount})`;
      openFilterBtn.classList.toggle("active", filterMode === "open");
      openFilterBtn.setAttribute("aria-pressed", String(filterMode === "open"));

      allFilterBtn.textContent = `All (${scoped.length})`;
      allFilterBtn.classList.toggle("active", filterMode === "all");
      allFilterBtn.setAttribute("aria-pressed", String(filterMode === "all"));
    }

    function buildFlagItem(flag) {
      const itemEl = h("article", {
        class: flag.resolved ? "ta-flag-item resolved" : "ta-flag-item"
      });
      const actionSlot = h("div", { class: "ta-flag-actions" });

      function renderAction() {
        if (flag.resolved) {
          actionSlot.replaceChildren(
            h("span", { class: "ta-resolved-pill" }, "✓ Resolved")
          );
          return;
        }
        let resolving = false;
        const resolveBtn = h(
          "button",
          {
            type: "button",
            class: "btn small ta-resolve-btn",
            onclick: async () => {
              if (resolving) return;
              resolving = true;
              flagErrorEl.hidden = true;
              resolveBtn.disabled = true;
              resolveBtn.textContent = "Resolving…";
              try {
                await api(`/api/admin/flags/${encodeURIComponent(flag.id)}/resolve`, {
                  method: "POST"
                });
                flag.resolved = true;
                itemEl.classList.add("resolved");
                renderAction();
                updateFilterPills();
                updateOpenFlagSub();
              } catch (err) {
                resolving = false;
                resolveBtn.disabled = false;
                resolveBtn.textContent = "Resolve";
                flagErrorEl.textContent = explainError(err);
                flagErrorEl.hidden = false;
              }
            }
          },
          "Resolve"
        );
        actionSlot.replaceChildren(resolveBtn);
      }

      renderAction();

      const promptSnippet = truncate(flag.promptText, 240);
      const replySnippet = truncate(flag.replyPreview, 280);
      const createdExact = exactTime(flag.createdAt);

      itemEl.append(
        h(
          "div",
          { class: "ta-flag-meta" },
          h(
            "span",
            { class: `ta-reason-pill reason-${reasonSlug(flag.reason)}` },
            fmtReason(flag.reason)
          ),
          flag.callId
            ? h("span", { class: "ta-call-id", title: `Call ID: ${flag.callId}` }, `#${String(flag.callId).slice(0, 10)}`)
            : null,
          h(
            "span",
            { class: "ta-flag-time", title: createdExact || undefined },
            relativeTime(flag.createdAt)
          )
        ),
        h(
          "div",
          { class: "ta-flag-snippets" },
          promptSnippet
            ? h(
                "div",
                { class: "ta-snippet" },
                h("span", { class: "ta-snippet-label" }, "Student prompt"),
                h("p", { class: "ta-snippet-text" }, promptSnippet)
              )
            : null,
          replySnippet
            ? h(
                "div",
                { class: "ta-snippet reply" },
                h("span", { class: "ta-snippet-label" }, "Prof Hoo reply"),
                h("p", { class: "ta-snippet-text" }, replySnippet)
              )
            : null,
          !promptSnippet && !replySnippet
            ? h("p", { class: "ta-snippet-empty" }, "No text preview captured for this turn.")
            : null
        ),
        actionSlot
      );
      return itemEl;
    }

    function renderFlagsList() {
      updateFilterPills();
      const scoped = scopedFlags();
      const visible = filterMode === "open" ? scoped.filter((f) => !f.resolved) : scoped;

      if (!visible.length) {
        flagListWrap.replaceChildren(
          h(
            "div",
            { class: "ta-empty-ok" },
            h("span", { class: "ta-empty-check", "aria-hidden": "true" }, "✓"),
            h(
              "div",
              { class: "ta-empty-ok-text" },
              h(
                "strong",
                {},
                filterMode === "open"
                  ? "No unresolved hint flags"
                  : "No flagged hints recorded"
              ),
              h(
                "p",
                {},
                filterMode === "open"
                  ? "All student-flagged hints have been triaged and cleared."
                  : "When a student flags a Socratic hint, it will appear here for TA review."
              )
            )
          )
        );
        return;
      }

      const list = h(
        "div",
        { class: "ta-flag-list" },
        visible.map((f) => buildFlagItem(f))
      );
      flagListWrap.replaceChildren(list);
    }

    renderFlagsList();

    const flagsPanel = h(
      "section",
      { class: "ta-panel ta-flags-panel" },
      h(
        "div",
        { class: "ta-panel-head" },
        h("h3", { class: "ta-panel-title" }, "Flagged Hints Queue"),
        h("div", { class: "ta-filter-bar", role: "group", "aria-label": "Filter flags" }, openFilterBtn, allFilterBtn)
      ),
      flagErrorEl,
      flagListWrap
    );

    // --- 4B. Right Panel: Anonymous Misconception Hotspots ---
    const sortedHotspots = [...hotspots].sort((a, b) => {
      const diff = normalizeWeakPct(b?.weakScore) - normalizeWeakPct(a?.weakScore);
      if (diff !== 0) return diff;
      return Number(b?.flagCount || 0) - Number(a?.flagCount || 0);
    });

    const hotspotBody = sortedHotspots.length
      ? h(
          "ul",
          { class: "ta-hotspot-list" },
          sortedHotspots.map((hs) => {
            const weakPct = normalizeWeakPct(hs?.weakScore);
            const flagCount = Number(hs?.flagCount || 0);
            const { tier, color } = hotspotSeverity(weakPct);

            const barFill = h("div", { class: `ta-hotspot-bar severity-${tier}` });
            barFill.style.width = "0%";
            barFill.style.backgroundColor = color;
            barFill.style.transition = "width 0.55s cubic-bezier(0.22, 1, 0.36, 1)";
            requestAnimationFrame(() => {
              barFill.style.width = `${Math.max(4, weakPct)}%`;
            });

            return h(
              "li",
              { class: "ta-hotspot-row" },
              h(
                "div",
                { class: "ta-hotspot-top" },
                h("span", { class: "ta-hotspot-topic" }, hs?.topic || "Untitled topic"),
                h(
                  "span",
                  { class: "ta-hotspot-stats" },
                  h(
                    "span",
                    { class: "ta-hotspot-flags" },
                    `${flagCount} flag${flagCount === 1 ? "" : "s"}`
                  ),
                  h("span", { class: `ta-hotspot-pct severity-${tier}` }, `${weakPct}%`)
                )
              ),
              h("div", { class: "ta-hotspot-track" }, barFill)
            );
          })
        )
      : h(
          "div",
          { class: "ta-empty-muted" },
          h("p", {}, "No misconception hotspots recorded yet."),
          h(
            "span",
            {},
            "Cohort-level topic struggle signals appear automatically as students work through exercises."
          )
        );

    const hotspotsPanel = h(
      "section",
      { class: "ta-panel ta-hotspots-panel" },
      h(
        "div",
        { class: "ta-panel-head stacked" },
        h("h3", { class: "ta-panel-title" }, "Anonymous Misconception Hotspots"),
        h(
          "p",
          { class: "ta-panel-sub" },
          "Topics triggering the most student hints & flags (cohort-aggregated, zero student PII)"
        )
      ),
      hotspotBody
    );

    const mainGrid = h("div", { class: "ta-main-grid" }, flagsPanel, hotspotsPanel);
    root.replaceChildren(header, ksCard, kpiGrid, mainGrid);
  }

  async function load({ silent = false } = {}) {
    const token = ++loadToken;
    if (!silent || !lastData) root.replaceChildren(buildSkeleton());
    try {
      const qs = scopeMode === "course" && courseId
        ? `?courseId=${encodeURIComponent(courseId)}`
        : "";
      const data = await api(`/api/admin/flags${qs}`);
      if (token !== loadToken) return;
      lastData = data;
      renderView(data);
    } catch (err) {
      if (token !== loadToken) return;
      renderErrorState(err);
    }
  }

  load();
  return root;
}
