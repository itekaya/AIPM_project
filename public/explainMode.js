// Guided Feynman Studio (Explain mode): live understanding badge, covered topic progress chips,
// wrap_up nudge bar, searchable topic picker with mastery indicators, and a rich post-session
// Feynman Mastery Scorecard with 1-click "Generate Flashcards for Gaps".
import { api } from "./api.js";
import { S } from "./strings.js";
import { h, ring, eyebrow, led, masteryTone, flash } from "./ui.js";

const B = () => S.lt.board;
const emptyProgress = () => ({
  understanding: 0,
  covered: [],
  openGapsCount: 0,
  openErrorsCount: 0,
  turns: 0,
  readyToFinish: false
});

export function createExplainMode({ pickerEl, finishBtn, promptEl, getPageId, getCourseId, showMessage, defaultPlaceholder, onChange }) {
  let active = false;
  let session = null;
  let liveProgress = null;
  let scorecard = null;     // { topicText, topicId, score, topicsToReview, covered, turns }
  let switchingTopic = false;
  let cachedTopics = [];
  let cachedMastery = new Map();
  let loadToken = 0;

  function pctOf(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n <= 1 ? n * 100 : n)));
  }

  function syncFinishBtn() {
    const show = Boolean(active && session);
    finishBtn.hidden = !show;
    if (!show) return;
    const turns = Number(liveProgress?.turns ?? session?.turns ?? 0);
    const ready = Boolean(liveProgress?.readyToFinish);
    finishBtn.disabled = turns < 1;
    finishBtn.title = turns < 1 ? "Explain at least one idea first" : (ready ? "All key concepts covered — click to get your scorecard" : "");
    finishBtn.classList.toggle("primary", ready);
    finishBtn.classList.toggle("fy-finish-ready", ready);
    finishBtn.textContent = ready ? B().readyToFinish : S.explainFinish;
  }

  function renderSessionHeader() {
    const p = liveProgress || emptyProgress();
    const pct = pctOf(p.understanding);
    const tone = p.turns > 0 ? masteryTone(pct / 100) : "unassessed";
    const covered = Array.isArray(p.covered) ? p.covered : [];

    pickerEl.className = "explain-picker fy-session-header";
    pickerEl.replaceChildren(
      h("div", { class: "fy-head-top" },
        h("div", { class: "fy-head-topic" },
          eyebrow("TEACHING PROF HOO"),
          h("strong", { class: "fy-topic-name" }, session.topicText)),
        h("div", { class: "fy-head-badges" },
          h("span", { class: `fy-understanding-badge tone-${tone} mono` },
            led(tone === "strong" ? "emerald" : tone === "review" ? "ochre" : tone === "weak" ? "vermilion" : "cobalt", p.turns > 0 && !p.readyToFinish),
            B().understanding(pct)),
          h("button", {
            type: "button",
            class: "btn small ghost fy-switch-btn",
            onclick: async () => {
              switchingTopic = true;
              await loadTopics();
              render();
            }
          }, S.explainNewTopic))),
      p.readyToFinish
        ? h("div", { class: "fy-wrapup-nudge", role: "status" },
          led("emerald"),
          h("span", {}, "Core ideas covered — press "),
          h("strong", {}, B().readyToFinish),
          h("span", {}, " to get your Feynman Mastery Scorecard."))
        : null,
      covered.length
        ? h("div", { class: "fy-covered-row" },
          h("span", { class: "fy-covered-label mono" }, "COVERED"),
          covered.slice(0, 8).map((c) => h("span", { class: "fy-covered-chip" }, "✓ ", String(c.name || c.label || c))))
        : null);
  }

  function renderScorecard() {
    const sc = scorecard;
    const courseId = getCourseId();
    const hasScore = sc.score != null && Number.isFinite(Number(sc.score));
    const pct = hasScore ? pctOf(sc.score) : 0;
    const tone = masteryTone(sc.score, { assessed: hasScore });
    const gaps = Array.isArray(sc.topicsToReview) ? sc.topicsToReview.filter(Boolean) : [];
    const covered = Array.isArray(sc.covered) ? sc.covered : [];
    const cardMsg = h("span", { class: "fy-cards-msg card-sub" });

    // Match topicsToReview names to course topicIds for targeted gap flashcards
    const norm = (x) => String(x || "").toLowerCase().trim();
    const matchedIds = new Set();
    for (const g of gaps) {
      const gName = norm(g.name || g);
      const hit = cachedTopics.find((t) => norm(t.name) === gName || norm(t.name).includes(gName) || gName.includes(norm(t.name)));
      if (hit) matchedIds.add(hit.id);
    }
    if (!matchedIds.size && sc.topicId) matchedIds.add(sc.topicId);

    const genCardsBtn = h("button", {
      type: "button",
      class: "btn small primary fy-gap-cards-btn",
      onclick: async () => {
        if (!courseId) return;
        genCardsBtn.disabled = true;
        try {
          const body = matchedIds.size ? { topicIds: [...matchedIds] } : { fromMistakes: true };
          await api(`/api/courses/${courseId}/cards/generate`, { method: "POST", body });
          flash(S.lt.map.cardsMade);
          cardMsg.replaceChildren(
            "Flashcards queued ✓ ",
            h("a", { class: "fy-review-link", href: `review.html#c=${courseId}${sc.topicId ? `&topicId=${encodeURIComponent(sc.topicId)}` : ""}` }, S.lt.map.openReview));
        } catch (e) {
          genCardsBtn.disabled = false;
          showMessage(e.message, "error");
        }
      }
    }, "Generate Flashcards for Gaps");

    const anotherBtn = h("button", {
      type: "button",
      class: "btn small",
      onclick: async () => {
        scorecard = null;
        await loadTopics();
        render();
      }
    }, S.explainNewTopic);

    pickerEl.className = "explain-picker fy-scorecard";
    pickerEl.replaceChildren(
      h("div", { class: "fy-score-body" },
        ring({
          pct,
          size: 76,
          stroke: 7,
          tone,
          label: hasScore ? `${pct}%` : "—",
          sub: hasScore ? "SCORE" : null,
          className: "fy-score-ring"
        }),
        h("div", { class: "fy-score-details" },
          eyebrow(B().scoreTitle),
          h("strong", { class: "fy-score-topic" }, sc.topicText),
          covered.length
            ? h("div", { class: "fy-covered-row" },
              covered.slice(0, 6).map((c) => h("span", { class: "fy-covered-chip" }, "✓ ", String(c.name || c.label || c))))
            : null,
          gaps.length
            ? h("div", { class: "fy-gaps-block" },
              h("span", { class: "fy-gaps-label mono" }, `${B().reviewNext.toUpperCase()}:`),
              h("div", { class: "fy-gaps-chips" },
                gaps.map((g) => h("span", { class: "fy-gap-pill" }, String(g.name || g)))))
            : h("p", { class: "card-sub" }, "No remaining conceptual gaps flagged."),
          h("div", { class: "fy-score-actions" }, genCardsBtn, anotherBtn, cardMsg))));
  }

  function renderTopicPicker() {
    const filterInput = h("input", {
      type: "search",
      class: "fy-topic-filter",
      placeholder: S.explainTopicPlaceholder,
      "aria-label": S.explainPickTopic,
      maxlength: "200"
    });
    const chipsWrap = h("div", { class: "topic-chips" });

    const paintChips = (q = "") => {
      const needle = q.trim().toLowerCase();
      const visible = needle
        ? cachedTopics.filter((t) => String(t.name || "").toLowerCase().includes(needle))
        : cachedTopics;
      chipsWrap.replaceChildren(...visible.map((t) => {
        const m = cachedMastery.get(t.id);
        const assessed = m !== undefined && Number.isFinite(Number(m));
        const tone = masteryTone(m, { assessed });
        return h("button", {
          type: "button",
          class: `source-chip fy-topic-chip tone-${tone}`,
          onclick: () => start(t.name, t.id)
        },
        h("span", {}, t.name),
        assessed ? h("span", { class: "fy-chip-pct mono" }, `${Math.round(m * 100)}%`) : null);
      }));
    };

    filterInput.addEventListener("input", () => paintChips(filterInput.value));
    filterInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && filterInput.value.trim()) start(filterInput.value.trim(), null);
    });
    paintChips("");

    const cancelSwitch = switchingTopic && session
      ? h("button", { type: "button", class: "btn small ghost", onclick: () => { switchingTopic = false; render(); } }, S.cancel)
      : null;

    pickerEl.className = "explain-picker";
    pickerEl.replaceChildren(
      h("div", { class: "fy-picker-head" }, h("strong", {}, S.explainPickTopic), cancelSwitch),
      h("p", { class: "card-sub" }, S.explainTagline),
      cachedTopics.length ? chipsWrap : null,
      h("div", { class: "search-row" },
        filterInput,
        h("button", { type: "button", class: "btn primary", onclick: () => filterInput.value.trim() && start(filterInput.value.trim(), null) }, S.explainStart)));
  }

  function render() {
    if (!active) {
      pickerEl.hidden = true;
      finishBtn.hidden = true;
      promptEl.placeholder = defaultPlaceholder;
      onChange?.();
      return;
    }

    if (session && !switchingTopic) {
      pickerEl.hidden = false;
      renderSessionHeader();
      promptEl.placeholder = S.explainPlaceholder(session.topicText);
    } else if (scorecard && !switchingTopic) {
      pickerEl.hidden = false;
      renderScorecard();
      promptEl.placeholder = S.explainPickPlaceholder;
    } else {
      pickerEl.hidden = false;
      renderTopicPicker();
      promptEl.placeholder = S.explainPickPlaceholder;
    }

    syncFinishBtn();
    onChange?.();
  }

  async function loadTopics() {
    const courseId = getCourseId();
    if (!courseId) {
      cachedTopics = [];
      cachedMastery = new Map();
      return;
    }
    try {
      const [mapRes, masteryRes] = await Promise.all([
        api(`/api/courses/${courseId}/map`),
        api(`/api/courses/${courseId}/mastery`).catch(() => ({ topics: [] }))
      ]);
      cachedMastery = new Map((masteryRes.topics || []).map((t) => [t.topicId, t.score]));
      cachedTopics = [...(mapRes.map?.topics || [])].sort(
        (a, b) => (cachedMastery.get(a.id) ?? 0.5) - (cachedMastery.get(b.id) ?? 0.5)
      );
    } catch {
      cachedTopics = [];
      cachedMastery = new Map();
    }
  }

  async function start(topicText, topicId = null) {
    const clean = String(topicText || "").trim();
    if (!clean) return;
    try {
      const out = await api("/api/explain/sessions", {
        method: "POST",
        body: { pageId: getPageId(), topicText: clean, topicId }
      });
      session = out.session;
      liveProgress = out.progress || out.session?.progress || emptyProgress();
      scorecard = null;
      switchingTopic = false;
      render();
      promptEl?.focus();
    } catch (e) {
      showMessage(e.message, "error");
    }
  }

  async function startTopic(topicId, topicName = "") {
    if (!active) active = true;
    let name = String(topicName || "").trim();
    if (!name && topicId) {
      if (!cachedTopics.length) await loadTopics();
      name = cachedTopics.find((t) => t.id === topicId)?.name || "";
    }
    if (name) await start(name, topicId || null);
  }

  return {
    // Switches the mode on or off for the current page and loads its active session.
    async setActive(on) {
      const tok = ++loadToken;
      active = Boolean(on);
      session = null;
      liveProgress = null;
      switchingTopic = false;
      if (!active) scorecard = null;

      if (active) {
        const pageId = getPageId();
        try {
          const res = await api(`/api/explain/sessions?pageId=${encodeURIComponent(pageId)}`);
          if (tok !== loadToken) return;
          session = res.session || null;
          liveProgress = session ? (session.progress || { ...emptyProgress(), turns: session.turns || 0 }) : null;
        } catch {
          if (tok !== loadToken) return;
          session = null;
          liveProgress = null;
        }
        await loadTopics();
        if (tok !== loadToken) return;
      }
      render();
    },

    isActive: () => active,
    hasSession: () => Boolean(session),
    sessionId: () => session?.id || null,
    progress: () => (active && session ? (liveProgress || emptyProgress()) : null),

    setProgress(next) {
      liveProgress = next ? { ...emptyProgress(), ...next } : null;
      if (active && session) render();
      else onChange?.();
    },

    startTopic,

    // Finishes the active session, renders the Feynman Mastery Scorecard, and returns { reply, score, topicsToReview }.
    async finish() {
      if (!session) throw new Error("No active Explain session to finish.");
      const prevTopic = session.topicText;
      const prevTopicId = session.topicId;
      const prevCovered = liveProgress?.covered || [];
      const prevTurns = liveProgress?.turns || 0;

      const out = await api(`/api/explain/${session.id}/finish`, { method: "POST" });
      session = null;
      liveProgress = null;
      switchingTopic = false;
      scorecard = {
        topicText: prevTopic,
        topicId: prevTopicId,
        score: out.score ?? null,
        topicsToReview: Array.isArray(out.topicsToReview) ? out.topicsToReview : [],
        covered: prevCovered,
        turns: prevTurns
      };
      await loadTopics();
      render();
      return {
        ...(out.result || {}),
        score: out.score ?? null,
        topicsToReview: scorecard.topicsToReview
      };
    }
  };
}
