// Faculty Command Center (#/c/<id>/ta): per-course or global AI kill switch with exam presets and a 2-step
// confirm, live telemetry KPIs, the Socratic stage funnel, misconception hotspots ranked by a Struggle Index
// (100 - mastery %, worst first), and a Linear-style split-pane flag inspector (Open / Resolved / All, reason
// filters, resolve with Undo, reopen). Provenance (model, FADP fallback lock) comes from GET /api/config.
// Polls every 5 s while visible and attached.
import { api } from "./api.js";
import { explainError } from "./errors.js";
import { S } from "./strings.js";
import { h, led, eyebrow, segmented, flash } from "./ui.js";

const T = () => S.lt.ta;
const REASONS = ["wrong_math", "leaked_answer", "confusing", "bad_ocr", "other"];
const STAGES = ["concept", "hint_1", "hint_2", "hint_3", "analogous_solo_check", "completed", "out_of_scope"];

const fmtMs = (ms) => {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
};
const fmtPct = (r) => `${(Math.max(0, Number(r) || 0) * (Number(r) > 1 ? 1 : 100)).toFixed(1)}%`;
const fmtChf = (v) => (Number(v) > 0 ? `CHF ${Number(v) < 0.01 ? Number(v).toFixed(4) : Number(v).toFixed(2)}` : "CHF 0");
const reasonLabel = (r) => T().reasons[r] || T().reasons.other;
const when = (ts) => {
  const ms = Number(ts) || Date.parse(ts) || 0;
  if (!ms) return "—";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return T().justNow;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

// Hotspot rows from /api/admin/flags: weakScore is MASTERY (0..1, lower = weaker), or null for flag-only rows.
export function rankHotspots(hotspots = []) {
  return hotspots.map((hs) => {
    const masteryPct = hs.weakScore == null ? null : Math.round(Math.max(0, Math.min(1, Number(hs.weakScore))) * 100);
    const struggle = masteryPct == null ? null : 100 - masteryPct;
    const tone = struggle == null ? "slate" : struggle >= 60 ? "vermilion" : struggle >= 35 ? "ochre" : "emerald";
    return { ...hs, masteryPct, struggle, tone };
  }).sort((a, b) => (b.flagCount || 0) - (a.flagCount || 0) || (b.struggle ?? -1) - (a.struggle ?? -1));
}

export function renderTaDashboard(courseId, { courseTitle = "" } = {}) {
  const root = h("div", { class: "faculty" });
  const state = {
    scope: courseId ? "course" : "all",
    window: "7d",
    tab: "open",
    reason: "all",
    hotspotFilter: null,
    selectedId: null,
    data: null,
    summary: null,
    config: null,
    ks: null,
    updatedAt: 0,
    ksScope: courseId ? "course" : "global",
    arming: false,
    error: null
  };
  let timer = 0;

  const scopedId = () => (state.scope === "course" ? courseId : null);
  const since = () => (state.window === "today" ? new Date().setHours(0, 0, 0, 0) : state.window === "7d" ? Date.now() - 7 * 86400000 : 0);

  async function load() {
    try {
      const cid = scopedId();
      const q = cid ? `?courseId=${encodeURIComponent(cid)}` : "";
      const [data, summary, config, ks] = await Promise.all([
        api(`/api/admin/flags${q}`),
        api(`/api/telemetry/summary?${cid ? `courseId=${encodeURIComponent(cid)}&` : ""}since=${since()}`),
        state.config ? Promise.resolve(state.config) : fetch("/api/config", { cache: "no-store" }).then((r) => r.json()).catch(() => ({})),
        api(`/api/admin/killswitch${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ""}`).catch(() => null)
      ]);
      Object.assign(state, { data, summary, config, ks, updatedAt: Date.now(), error: null });
    } catch (e) {
      state.error = e;
    }
    paint();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!root.isConnected) return;   // the course view was left: stop polling
      const typing = root.contains(document.activeElement) && document.activeElement.tagName === "INPUT";
      if (!document.hidden && !state.arming && !typing) await load();
      schedule();
    }, 5000);
  }

  // ---------- header ----------
  function header() {
    const cfg = state.config || {};
    const scopeSeg = courseId ? segmented([{ value: "course", label: T().thisCourse }, { value: "all", label: T().allCourses }], state.scope,
      (v) => { state.scope = v; state.selectedId = null; load(); }, { label: T().scope, className: "on-dark" }) : null;
    const winSeg = segmented([{ value: "today", label: T().today }, { value: "7d", label: "7d" }, { value: "all", label: T().all }], state.window,
      (v) => { state.window = v; load(); }, { label: T().window, className: "on-dark" });
    const secs = state.updatedAt ? Math.round((Date.now() - state.updatedAt) / 1000) : null;
    return h("header", { class: "faculty-head instrument" },
      h("div", { class: "fh-left" },
        eyebrow(T().eyebrow),
        h("h2", {}, T().title, courseTitle && state.scope === "course" ? h("span", { class: "fh-course" }, ` · ${courseTitle}`) : null)),
      h("div", { class: "fh-prov" },
        h("span", { class: "prov-chip" }, led("cobalt"), h("span", { class: "num" }, cfg.modelLabel || T().unknownModel)),
        h("span", { class: "prov-chip" }, led(cfg.disableFreeFallback ? "emerald" : "ochre"), cfg.disableFreeFallback ? T().fadpOn : T().fadpOff),
        h("span", { class: "prov-chip" }, led("emerald", true), secs == null ? T().live : T().liveAgo(secs))),
      h("div", { class: "fh-controls" }, scopeSeg, winSeg));
  }

  // ---------- kill switch ----------
  function killSwitchCard() {
    const ks = state.ks || { enabled: false };
    const on = Boolean(ks.enabled);
    const isGlobal = ks.scope === "global" || (!courseId && on);
    const reasonInput = h("input", {
      class: "text-input", type: "text", maxlength: "200", placeholder: T().reasonPlaceholder, value: state.ksReason || "",
      oninput: (e) => { state.ksReason = e.target.value; }
    });
    const presets = h("div", { class: "chip-row" }, T().presets.map((p) => h("button", { type: "button", class: "chip", onclick: () => { reasonInput.value = p; state.ksReason = p; } }, p)));
    const scopeSeg = courseId ? segmented([{ value: "course", label: T().thisCourse }, { value: "global", label: T().globalEmergency }], state.ksScope,
      (v) => { state.ksScope = v; }, { label: T().scope }) : null;
    const confirmRow = h("div", { class: "ks-confirm", hidden: !state.arming });
    const send = async (enabled) => {
      try {
        const body = { enabled, reason: enabled ? reasonInput.value.trim() || T().presets[0] : "" };
        if (courseId && (enabled ? state.ksScope === "course" : !isGlobal)) body.courseId = courseId;
        await api("/api/admin/killswitch", { method: "POST", body });
        state.arming = false;
        flash(enabled ? T().pausedToast : T().resumedToast);
        await load();
      } catch (e) {
        flash(explainError(e), "error");
      }
    };
    confirmRow.append(
      h("span", {}, state.ksScope === "global" || !courseId ? T().confirmGlobal : T().confirmCourse(courseTitle || T().thisCourse)),
      h("button", { type: "button", class: "btn danger", onclick: () => send(true) }, T().confirmPause),
      h("button", { type: "button", class: "btn ghost", onclick: () => { state.arming = false; paint(); } }, S.cancel));
    return h("section", { class: `lt-card ks-card${on ? " armed" : ""}` },
      h("div", { class: "card-head" },
        eyebrow(T().killSwitch),
        h("span", { class: `ks-state${on ? " on" : ""}` }, led(on ? "vermilion" : "emerald", on), on ? (isGlobal ? T().pausedGlobal : T().pausedCourse) : T().running)),
      on
        ? h("div", { class: "ks-body" },
          h("p", { class: "ks-reason" }, `“${ks.reason || T().noReason}”`),
          h("button", { type: "button", class: "btn primary instrument", onclick: () => send(false) }, T().resume))
        : h("div", { class: "ks-body" },
          scopeSeg, reasonInput, presets,
          h("button", { type: "button", class: "btn danger-outline", hidden: state.arming, onclick: () => { state.arming = true; paint(); } }, T().arm),
          confirmRow),
      h("p", { class: "muted small" }, T().ksNote));
  }

  // ---------- KPIs + funnel ----------
  function kpis() {
    const s = state.summary || {};
    const items = [
      [T().turns, String(s.turns ?? 0)],
      [T().p50, fmtMs(s.p50LatencyMs)],
      [T().p95, fmtMs(s.p95LatencyMs)],
      [T().flagRate, fmtPct(s.flagRate)],
      [T().spend, fmtChf(s.totalCostChf)]
    ];
    return h("section", { class: "kpi-strip" }, items.map(([k, v]) => h("div", { class: "kpi-tile" }, h("span", { class: "kpi-num num" }, v), h("span", { class: "kpi-label" }, k))));
  }

  function funnel() {
    const by = state.summary?.byTurnStage || {};
    const max = Math.max(1, ...STAGES.map((st) => by[st] || 0));
    return h("section", { class: "lt-card" },
      h("div", { class: "card-head" }, eyebrow(T().funnel)),
      h("ul", { class: "funnel" }, STAGES.map((st) => h("li", {},
        h("span", { class: "f-label" }, T().stages[st] || st),
        h("span", { class: `f-bar st-${st}` }, h("span", { style: `width:${Math.round(((by[st] || 0) / max) * 100)}%` })),
        h("span", { class: "f-num num" }, String(by[st] || 0))))));
  }

  // ---------- hotspots ----------
  function hotspots() {
    const ranked = rankHotspots(state.data?.hotspots || []);
    return h("section", { class: "lt-card" },
      h("div", { class: "card-head" }, eyebrow(T().hotspots), h("span", { class: "muted small" }, T().struggleNote)),
      ranked.length
        ? h("ul", { class: "hotspots" }, ranked.map((hs) => h("li", {},
          h("button", {
            type: "button", class: `hotspot tone-${hs.tone}${state.hotspotFilter === hs.topic ? " on" : ""}`,
            onclick: () => { state.hotspotFilter = state.hotspotFilter === hs.topic ? null : hs.topic; state.tab = "all"; paint(); }
          },
          h("span", { class: "hs-topic" }, hs.topic),
          h("span", { class: "hs-bar" }, h("span", { style: `width:${hs.struggle ?? 0}%` })),
          h("span", { class: "hs-meta num" },
            hs.masteryPct == null ? T().noMastery : T().masteryPct(hs.masteryPct),
            hs.flagCount ? ` · ${T().flagsN(hs.flagCount)}` : "")))))
        : h("p", { class: "muted" }, T().noHotspots));
  }

  // ---------- flag inspector ----------
  function visibleFlags() {
    const flags = state.data?.flags || [];
    const s = since();
    const tokens = state.hotspotFilter ? state.hotspotFilter.toLowerCase().split(/\W+/).filter((w) => w.length > 3) : [];
    return flags.filter((f) => (state.tab === "open" ? !f.resolved : state.tab === "resolved" ? f.resolved : true)
      && (state.reason === "all" || f.reason === state.reason)
      && (!s || (Number(f.createdAt) || 0) >= s)
      && (!tokens.length || tokens.some((t) => `${f.promptText} ${f.replyPreview}`.toLowerCase().includes(t))));
  }

  async function setResolved(flag, resolved, { undo = true } = {}) {
    try {
      await api(`/api/admin/flags/${flag.id}/resolve`, { method: "POST", body: { resolved } });
      flag.resolved = resolved;
      if (state.selectedId === flag.id && state.tab === "open" && resolved) state.selectedId = null;
      paint();
      if (undo) undoToast(resolved ? T().resolvedToast : T().reopenedToast, () => setResolved(flag, !resolved, { undo: false }));
      load();
    } catch (e) {
      flash(explainError(e), "error");
    }
  }

  function undoToast(text, onUndo) {
    const t = h("div", { class: "undo-toast instrument" }, text,
      h("button", { type: "button", class: "btn small ghost on-dark", onclick: () => { t.remove(); onUndo(); } }, T().undo));
    document.body.append(t);
    setTimeout(() => t.remove(), 5000);
  }

  function inspector() {
    const all = state.data?.flags || [];
    const list = visibleFlags();
    if (state.selectedId == null || !list.some((f) => f.id === state.selectedId)) state.selectedId = list[0]?.id ?? null;
    const sel = all.find((f) => f.id === state.selectedId) || null;
    const openN = all.filter((f) => !f.resolved).length;
    const tabs = segmented([
      { value: "open", label: T().open, badge: openN },
      { value: "resolved", label: T().resolved, badge: all.length - openN },
      { value: "all", label: T().all }
    ], state.tab, (v) => { state.tab = v; paint(); }, { label: T().queue });
    const reasons = h("div", { class: "chip-row" }, ["all", ...REASONS].map((r) => h("button", {
      type: "button", class: `chip${state.reason === r ? " on" : ""}`, onclick: () => { state.reason = r; paint(); }
    }, r === "all" ? T().all : reasonLabel(r))));

    const queue = h("ul", { class: "flag-queue", role: "listbox" }, list.length ? list.map((f) => h("li", {},
      h("button", {
        type: "button", class: `flag-row${f.id === state.selectedId ? " on" : ""}${f.resolved ? " done" : ""}`, role: "option",
        "aria-selected": String(f.id === state.selectedId), onclick: () => { state.selectedId = f.id; paint(); }
      },
      h("span", { class: `reason-dot r-${f.reason}` }),
      h("span", { class: "fr-text" }, f.promptText || f.replyPreview || "—"),
      h("span", { class: "fr-meta num" }, reasonLabel(f.reason), " · ", when(f.createdAt))))) : h("li", { class: "muted empty" }, state.tab === "open" ? T().inboxZero : T().noFlags));

    const detail = sel ? h("div", { class: "flag-detail" },
      h("div", { class: "fd-badges" },
        h("span", { class: `chip r-${sel.reason}` }, reasonLabel(sel.reason)),
        sel.courseTitle ? h("span", { class: "chip" }, sel.courseTitle) : null,
        sel.turnStage ? h("span", { class: "chip num" }, T().stages[sel.turnStage] || sel.turnStage) : null,
        sel.hintLevel != null ? h("span", { class: "chip num" }, T().hintN(sel.hintLevel)) : null,
        sel.model ? h("span", { class: "chip num" }, sel.model) : null,
        h("span", { class: "chip num" }, new Date(Number(sel.createdAt) || 0).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))),
      eyebrow(T().student), h("blockquote", { class: "fd-student" }, sel.promptText || "—"),
      eyebrow(T().profHoo), h("blockquote", { class: "fd-reply" }, sel.replyPreview || "—"),
      sel.note ? h("div", {}, eyebrow(T().note), h("p", { class: "fd-note" }, sel.note)) : null,
      h("div", { class: "row-actions" },
        sel.resolved
          ? h("button", { type: "button", class: "btn", onclick: () => setResolved(sel, false) }, T().reopen)
          : h("button", { type: "button", class: "btn primary instrument", onclick: () => setResolved(sel, true) }, T().resolve)))
      : h("div", { class: "flag-detail empty" }, h("p", { class: "muted" }, T().pickFlag));

    return h("section", { class: "lt-card inspector" },
      h("div", { class: "card-head" }, eyebrow(T().inspector), tabs,
        state.hotspotFilter ? h("button", { type: "button", class: "chip on", onclick: () => { state.hotspotFilter = null; paint(); } }, `${state.hotspotFilter} ×`) : null),
      reasons,
      h("div", { class: "split" }, queue, detail));
  }

  function paint() {
    if (!state.data && !state.error) {
      root.replaceChildren(h("div", { class: "faculty-loading" }, led("cobalt", true), " ", T().loading));
      return;
    }
    root.replaceChildren(...[
      header(),
      state.error ? h("p", { class: "view-error" }, explainError(state.error)) : null,
      kpis(),
      h("div", { class: "faculty-grid" },
        h("div", { class: "fg-main" }, inspector(), hotspots()),
        h("aside", { class: "fg-side" }, killSwitchCard(), funnel()))
    ].filter(Boolean));
  }

  paint();
  load().then(schedule);
  return root;
}
