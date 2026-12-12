// Optional Live Telemetry pill & collapsible popover (?metrics=1 or Alt+M).
// Fetches GET /api/telemetry/summary to display live p95 latency, avg CHF/exercise, and flag count during demos.
import { api } from "./api.js";
import { S } from "./strings.js";

function fmtMs(ms) {
  const n = Number(ms || 0);
  if (!n) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
}

function fmtChf(v) {
  const n = Number(v || 0);
  if (!n) return "CHF 0.0000";
  if (n < 0.01) return `CHF ${n.toFixed(4)}`;
  return `CHF ${n.toFixed(3)}`;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createTelemetryPanel({ toggleBtn, panelEl, refreshBtn, getConfig = () => ({}), getCourseId = () => null }) {
  const pillLabel = toggleBtn.querySelector("[data-metrics-pill]");
  const modelEl = panelEl.querySelector("[data-metrics-model]");
  const bodyEl = panelEl.querySelector("[data-metrics-body]");
  let enabled = false;
  let open = false;
  let lastData = null;

  function setVisible(show) {
    enabled = Boolean(show);
    toggleBtn.hidden = !enabled;
    if (!enabled) setOpen(false);
    else refresh();
  }

  function setOpen(next) {
    open = Boolean(next);
    panelEl.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open) refresh();
  }

  function render(data, error = null) {
    const cfg = getConfig() || {};
    const cid = getCourseId?.() || null;
    const parts = [];
    if (cid) parts.push("Current course");
    if (cfg.modelLabel) parts.push(cfg.modelLabel);
    if (cfg.enableFreehandDiagram === false) parts.push("Freehand diagrams: OFF");
    modelEl.textContent = parts.length ? parts.join(" · ") : S.ui.metricsSub;

    if (error) {
      bodyEl.replaceChildren(el("p", "metrics-err", error));
      return;
    }
    if (!data) {
      bodyEl.replaceChildren(el("p", "metrics-empty", "Loading telemetry…"));
      return;
    }

    const turns = Number(data.turns || 0);
    const avgTurnChf = Number(data.avgCostChf || 0);
    const estExerciseChf = avgTurnChf * 3; // 3-turn Socratic exercise estimate
    const flagged = Number(data.flaggedCount || 0);
    const flagPct = turns ? `${(Number(data.flagRate || 0) * 100).toFixed(1)}%` : "0%";

    if (pillLabel) {
      pillLabel.textContent = turns
        ? `p95 ${fmtMs(data.p95LatencyMs)} · ${fmtChf(estExerciseChf)}/ex · ${flagged} ⚑`
        : S.ui.metrics;
    }

    const grid = el("div", "metrics-grid");
    const tile = (label, value, sub) => {
      const box = el("div", "metric-tile");
      box.append(el("span", "metric-label", label), el("strong", "metric-val", value), el("span", "metric-sub", sub));
      return box;
    };
    grid.append(
      tile("p95 Latency", fmtMs(data.p95LatencyMs), `p50 ${fmtMs(data.p50LatencyMs)} · TTFT ${fmtMs(data.avgTtftMs)}`),
      tile("Est. CHF / Exercise", fmtChf(estExerciseChf), `${fmtChf(avgTurnChf)} / turn (×3)`),
      tile("Flagged Hints", String(flagged), `${flagPct} across ${turns} turn${turns === 1 ? "" : "s"}`),
      tile("Total Spend", fmtChf(data.totalCostChf), `Max ${cfg.maxHints ?? 3} hints / problem`)
    );

    const modes = data.byInputMode || {};
    const table = el("table", "metrics-table");
    const head = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const h of ["Mode", "Turns", "p95", "Avg CHF", "Flags"]) hr.append(el("th", "", h));
    head.append(hr);
    const tbody = document.createElement("tbody");
    for (const [key, label] of [["laptop", "Laptop"], ["photo", "Photo"], ["stylus", "Stylus"]]) {
      const m = modes[key] || { turns: 0, p95LatencyMs: 0, avgCostChf: 0, flaggedCount: 0 };
      const tr = document.createElement("tr");
      tr.append(
        el("td", "", label),
        el("td", "num", String(m.turns || 0)),
        el("td", "num", fmtMs(m.p95LatencyMs)),
        el("td", "num", fmtChf(m.avgCostChf)),
        el("td", "num", String(m.flaggedCount || 0))
      );
      tbody.append(tr);
    }
    table.append(head, tbody);

    bodyEl.replaceChildren(grid, table);
  }

  async function refresh() {
    if (!enabled) return;
    try {
      const cid = getCourseId?.();
      const qs = cid ? `?courseId=${encodeURIComponent(cid)}` : "";
      lastData = await api(`/api/telemetry/summary${qs}`);
      render(lastData);
    } catch (e) {
      render(lastData, e?.message || "Could not load telemetry.");
    }
  }

  toggleBtn.addEventListener("click", () => setOpen(!open));
  refreshBtn?.addEventListener("click", () => refresh());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) setOpen(false);
  });

  return {
    setVisible,
    setOpen,
    refresh,
    isEnabled: () => enabled,
    toggleEnabled() {
      if (!enabled) {
        setVisible(true);
        setOpen(true);
      } else {
        setOpen(!open);
      }
    }
  };
}
