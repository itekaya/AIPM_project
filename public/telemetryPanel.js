// Global "AI Systems HUD" (?metrics=1 or Alt+M on every screen): a machined-obsidian pill + panel with
// (1) the last tutor turn's live trace (model, TTFT, total, CHF, language lock, stage, guardrail, diagram, sources),
// (2) the Socratic stage funnel and Laptop/Photo/Stylus parity from GET /api/telemetry/summary,
// (3) systems & governance: key pool health (GET /api/keys/status), FADP lock and kill switch (GET /api/config).
import { api } from "./api.js";
import { S } from "./strings.js";
import { h, led } from "./ui.js";

const M = () => S.lt.hud;
const STAGES = ["concept", "hint_1", "hint_2", "hint_3", "analogous_solo_check", "completed"];

function fmtMs(ms) {
  const n = Number(ms || 0);
  if (!n) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
}

function fmtChf(v) {
  const n = Number(v || 0);
  if (!n) return "CHF 0";
  return n < 0.01 ? `CHF ${n.toFixed(4)}` : `CHF ${n.toFixed(3)}`;
}

export function createTelemetryPanel({ toggleBtn, panelEl, refreshBtn, getConfig = () => ({}), getCourseId = () => null, onVisibilityChange = null }) {
  const pillLabel = toggleBtn.querySelector("[data-metrics-pill]");
  const modelEl = panelEl.querySelector("[data-metrics-model]");
  const bodyEl = panelEl.querySelector("[data-metrics-body]");
  let enabled = false;
  let open = false;
  let lastData = null;
  let lastTurn = null;
  let keys = null;

  function setVisible(show) {
    enabled = Boolean(show);
    toggleBtn.hidden = !enabled;
    onVisibilityChange?.(enabled);
    if (!enabled) setOpen(false);
    else refresh();
  }

  function setOpen(next) {
    open = Boolean(next);
    panelEl.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open) refresh();
  }

  const row = (k, v, tone) => h("div", { class: "hud-kv" }, h("span", {}, k), h("strong", { class: `num${tone ? ` t-${tone}` : ""}` }, v));

  function traceCard() {
    if (!lastTurn) return h("section", { class: "hud-sec" }, h("h3", {}, M().lastTurn), h("p", { class: "hud-empty" }, M().noTurn));
    const t = lastTurn;
    return h("section", { class: "hud-sec" },
      h("h3", {}, M().lastTurn, h("span", { class: "hud-ago num" }, new Date(t.at).toLocaleTimeString("en-GB"))),
      h("div", { class: "hud-grid" },
        row(M().model, t.model || "—"),
        row("TTFT", fmtMs(t.ttftMs)),
        row(M().total, fmtMs(t.latencyMs)),
        row(M().cost, fmtChf(t.estimatedCostChf)),
        row(M().language, (t.detectedLanguage || "—").toUpperCase()),
        row(M().stage, t.turnStage ? `${t.turnStage}${t.hintLevel ? ` (${t.hintLevel}/${t.maxHints || 3})` : ""}` : "—"),
        row(M().guardrail, t.guardrail ? M().guardrails[t.guardrail] || t.guardrail : M().clean, t.guardrail ? "ochre" : "emerald"),
        row(M().diagram, t.diagramTemplate ? `${t.diagramTemplate} ✓` : "—"),
        row(M().sources, String(t.sources ?? 0)),
        row(M().input, t.inputMode || "—")));
  }

  function funnel(data) {
    const by = data?.byTurnStage || {};
    const total = Math.max(1, ...STAGES.map((s) => by[s] || 0));
    const W = 340;
    const rowH = 18;
    const ns = "http://www.w3.org/2000/svg";
    const svgEl = document.createElementNS(ns, "svg");
    svgEl.setAttribute("viewBox", `0 0 ${W} ${STAGES.length * rowH}`);
    svgEl.setAttribute("class", "hud-funnel");
    STAGES.forEach((s, i) => {
      const w = Math.max(2, ((by[s] || 0) / total) * (W - 150));
      const x = 110 + ((W - 150) - w) / 2;
      const rect = document.createElementNS(ns, "rect");
      Object.entries({ x, y: i * rowH + 3, width: w, height: rowH - 6, rx: 3, class: `fn fn-${i}` }).forEach(([k, v]) => rect.setAttribute(k, v));
      const label = document.createElementNS(ns, "text");
      Object.entries({ x: 0, y: i * rowH + 13, class: "fn-l" }).forEach(([k, v]) => label.setAttribute(k, v));
      label.textContent = M().stages[s] || s;
      const num = document.createElementNS(ns, "text");
      Object.entries({ x: W - 4, y: i * rowH + 13, class: "fn-n", "text-anchor": "end" }).forEach(([k, v]) => num.setAttribute(k, v));
      num.textContent = String(by[s] || 0);
      svgEl.append(rect, label, num);
    });
    return svgEl;
  }

  function summaryCard(data) {
    const turns = Number(data.turns || 0);
    const modes = data.byInputMode || {};
    const maxModeTurns = Math.max(1, ...["laptop", "photo", "stylus"].map((k) => modes[k]?.turns || 0));
    return h("section", { class: "hud-sec" },
      h("h3", {}, M().ladder),
      h("div", { class: "hud-kpis" },
        h("div", {}, h("strong", { class: "num" }, String(turns)), h("span", {}, M().turns)),
        h("div", {}, h("strong", { class: "num" }, `${fmtMs(data.p50LatencyMs)} / ${fmtMs(data.p95LatencyMs)}`), h("span", {}, "p50 / p95")),
        h("div", {}, h("strong", { class: "num" }, turns ? `${(Number(data.flagRate || 0) * 100).toFixed(1)}%` : "0%"), h("span", {}, M().flagRate)),
        h("div", {}, h("strong", { class: "num" }, fmtChf(data.totalCostChf)), h("span", {}, M().spend))),
      funnel(data),
      h("h3", {}, M().parity),
      h("div", { class: "hud-parity" }, [["laptop", M().laptop], ["photo", M().photo], ["stylus", M().stylus]].map(([k, label]) => {
        const m = modes[k] || {};
        return h("div", { class: "par-row" },
          h("span", {}, label),
          h("span", { class: "par-bar" }, h("span", { style: `width:${Math.round(((m.turns || 0) / maxModeTurns) * 100)}%` })),
          h("span", { class: "num" }, `${m.turns || 0} · p95 ${fmtMs(m.p95LatencyMs)}`));
      })));
  }

  function systemsCard() {
    const cfg = getConfig() || {};
    const ks = cfg.killSwitch || {};
    const keyRows = (keys?.keys || []).slice(0, 6).map((k) => {
      const invalid = k.state === "invalid" || k.state === "not configured";
      const limited = k.state === "exhausted" || (k.limited || []).length > 0;
      const tone = invalid ? "vermilion" : limited ? "ochre" : "emerald";
      return h("div", { class: "hud-key" }, led(tone, k.state === "active"), h("span", {}, k.label || k.provider || "key"),
        h("span", { class: "num" }, invalid ? M().invalid : limited ? M().cooling : k.state === "active" ? M().active : M().ready));
    });
    return h("section", { class: "hud-sec" },
      h("h3", {}, M().systems),
      h("div", { class: "hud-gov" },
        h("span", {}, led(cfg.disableFreeFallback ? "emerald" : "ochre"), cfg.disableFreeFallback ? M().fadpOn : M().fadpOff),
        h("span", {}, led(ks.enabled ? "vermilion" : "emerald", Boolean(ks.enabled)), ks.enabled ? M().ksOn : M().ksOff),
        h("span", {}, led(cfg.enableFreehandDiagram ? "ochre" : "emerald"), cfg.enableFreehandDiagram ? M().freehandOn : M().freehandOff)),
      keyRows.length ? h("div", { class: "hud-keys" }, keyRows) : h("p", { class: "hud-empty" }, M().noKeys));
  }

  function render(data, error = null) {
    const cfg = getConfig() || {};
    const cid = getCourseId?.() || null;
    modelEl.textContent = [cid ? M().thisCourse : M().allCourses, cfg.modelLabel].filter(Boolean).join(" · ");
    if (pillLabel) {
      pillLabel.textContent = lastTurn
        ? `${fmtMs(lastTurn.ttftMs || lastTurn.latencyMs)} · ${fmtChf(lastTurn.estimatedCostChf)}`
        : data?.turns ? `p95 ${fmtMs(data.p95LatencyMs)} · ${fmtChf(data.totalCostChf)}` : S.ui.metrics;
    }
    if (error && !data) {
      bodyEl.replaceChildren(h("p", { class: "metrics-err" }, error));
      return;
    }
    if (!data) {
      bodyEl.replaceChildren(h("p", { class: "hud-empty" }, M().loading));
      return;
    }
    bodyEl.replaceChildren(...[
      traceCard(),
      summaryCard(data),
      systemsCard(),
      error ? h("p", { class: "metrics-err" }, error) : null
    ].filter(Boolean));
  }

  async function refresh() {
    if (!enabled) return;
    try {
      const cid = getCourseId?.();
      const qs = cid ? `?courseId=${encodeURIComponent(cid)}` : "";
      const [data, k] = await Promise.all([
        api(`/api/telemetry/summary${qs}`),
        open ? api("/api/keys/status").catch(() => keys) : Promise.resolve(keys)
      ]);
      lastData = data;
      keys = k;
      render(lastData);
    } catch (e) {
      render(lastData, e?.message || M().failed);
    }
  }

  toggleBtn.addEventListener("click", () => setOpen(!open));
  refreshBtn?.addEventListener("click", () => refresh());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) setOpen(false);
  });
  document.addEventListener("pointerdown", (e) => {
    if (open && !panelEl.contains(e.target) && !toggleBtn.contains(e.target)) setOpen(false);
  });
  window.addEventListener("hashchange", () => { if (enabled) refresh(); });

  return {
    setVisible,
    setOpen,
    refresh,
    isEnabled: () => enabled,
    // Called by app.js after every tutor turn with the response body.
    recordTurn(data) {
      if (!data) return;
      const m = data.meta || {};
      lastTurn = {
        at: Date.now(),
        model: data.model ?? m.model,
        ttftMs: data.ttftMs ?? m.ttftMs,
        latencyMs: data.latencyMs ?? m.latencyMs,
        estimatedCostChf: data.estimatedCostChf ?? m.estimatedCostChf,
        detectedLanguage: data.detectedLanguage ?? m.detectedLanguage,
        turnStage: data.turnStage ?? m.turnStage,
        hintLevel: data.hintLevel ?? m.hintLevel,
        maxHints: data.maxHints ?? m.maxHints,
        guardrail: m.guardrailTriggered || null,
        diagramTemplate: m.diagramTemplate || null,
        sources: data.result?.reply?.sources?.length ?? 0,
        inputMode: m.inputMode || null
      };
      if (enabled) render(lastData);
    },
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
