// Unified Practice Studio — FSRS-5 Spaced-Repetition Deck & Audio Train launcher:
// surfaces live FSRS-5 Recall Readiness % (current retrievability + exam-day forecast),
// deck maturity bar, Review Cards + Audio Train Mode CTAs, mistake spotlight, and filterable card explorer.
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";
import { h, ring, eyebrow, led, retrievability, recallForecast, masteryTone, flash } from "./ui.js";

const POLL_MS = 2000;
const DAY_MS = 86400000;

export function renderCardsPanel(courseId) {
  const root = h("section", { class: "exams-panel cards-panel lt-card" });
  const fsrsSlot = h("div", { class: "cards-fsrs-strip" });
  const maturitySlot = h("div", { class: "cards-maturity-wrap" });
  const statusLine = h("p", { class: "view-note cards-line" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const browser = h("div", { class: "card-browser", hidden: true });
  const topicPillsWrap = h("div", { class: "cards-topic-pills" });
  const actions = h("div", { class: "exam-form cards-actions" });

  let timer = null;
  let topics = [];
  const selectedTopics = new Set();
  let allCards = [];
  let showing = false;
  let filterMode = "all"; // "all" | "due" | "mistakes" | "suspended"

  const showError = (e) => setError(errorEl, e);

  function renderTopicPills() {
    if (!topics.length) {
      topicPillsWrap.replaceChildren(h("span", { class: "card-sub" }, "All course topics will be included."));
      return;
    }
    topicPillsWrap.replaceChildren(...topics.map((t) => {
      const active = selectedTopics.has(t.id);
      return h("button", {
        type: "button",
        class: `cards-topic-pill${active ? " active" : ""}`,
        "aria-pressed": String(active),
        onclick: () => {
          if (selectedTopics.has(t.id)) selectedTopics.delete(t.id);
          else selectedTopics.add(t.id);
          renderTopicPills();
        }
      }, t.name);
    }));
  }

  function renderFsrsStrip(dueInfo, cards, examDate) {
    const now = Date.now();
    const activeCards = (cards || []).filter((c) => !c.suspended);
    const reviewed = activeCards.filter((c) => c.stability > 0 && c.lastReviewAt);
    const currentVals = reviewed
      .map((c) => retrievability(c.stability, (now - c.lastReviewAt) / DAY_MS))
      .filter((v) => v != null);
    const currentRecall = currentVals.length
      ? currentVals.reduce((a, b) => a + b, 0) / currentVals.length
      : null;
    const examForecast = examDate ? recallForecast(activeCards, examDate, now) : null;

    const assessed = currentRecall !== null;
    const pct = assessed ? Math.round(currentRecall * 100) : 0;
    const tone = masteryTone(currentRecall, { assessed });
    const inner = examForecast !== null
      ? { pct: Math.round(examForecast * 100), tone: masteryTone(examForecast) }
      : null;

    const mistakeCount = activeCards.filter((c) => c.origin === "mistake").length;
    const leechCount = activeCards.filter((c) => (c.lapses || 0) >= 3).length;

    fsrsSlot.replaceChildren(
      ring({
        pct,
        size: 68,
        stroke: 6,
        tone,
        label: assessed ? `${pct}%` : "—",
        sub: assessed ? "FSRS" : null,
        inner,
        className: "cards-fsrs-ring"
      }),
      h("div", { class: "cards-fsrs-meta" },
        eyebrow("FSRS-5 RECALL READINESS"),
        h("div", { class: "cards-fsrs-kpis" },
          h("span", { class: "cards-kpi-pill mono" }, led(dueInfo.due > 0 ? "ochre" : "emerald"), S.dueLine(dueInfo.due, dueInfo.newAvailable)),
          h("span", { class: "cards-kpi-pill mono" }, `${activeCards.length} card${activeCards.length === 1 ? "" : "s"}`),
          examForecast !== null
            ? h("span", { class: "cards-kpi-pill forecast mono" }, `Exam-day recall: ${Math.round(examForecast * 100)}%`)
            : null,
          mistakeCount > 0
            ? h("a", { class: "cards-kpi-pill mistake", href: `review.html#c=${courseId}&origin=mistake` },
              led("vermilion"), `${mistakeCount} mistake card${mistakeCount === 1 ? "" : "s"} →`)
            : null,
          leechCount > 0
            ? h("span", { class: "cards-kpi-pill mono" }, `${leechCount} leech${leechCount === 1 ? "" : "es"}`)
            : null)));

    // Compact deck maturity bar
    if (!activeCards.length) {
      maturitySlot.replaceChildren();
      return;
    }
    const mastered = activeCards.filter((c) => (c.stability || 0) >= 21).length;
    const review = activeCards.filter((c) => (c.stability || 0) >= 3 && (c.stability || 0) < 21).length;
    const learning = activeCards.filter((c) => (c.stability || 0) > 0 && (c.stability || 0) < 3).length;
    const fresh = activeCards.filter((c) => !(c.stability > 0)).length;
    const total = activeCards.length;
    const segs = [
      { key: "mastered", label: "Mastered", n: mastered, color: "#2a7b5b" },
      { key: "review", label: "Review", n: review, color: "#2546a6" },
      { key: "learning", label: "Learning", n: learning, color: "#b36b12" },
      { key: "new", label: "New", n: fresh, color: "#94a3b8" }
    ].filter((x) => x.n > 0);

    maturitySlot.replaceChildren(
      h("div", { class: "cards-maturity-bar", "aria-label": "Deck maturity" },
        segs.map((x) => h("span", {
          class: `cards-mat-seg ${x.key}`,
          style: `width:${Math.max(4, Math.round((x.n / total) * 100))}%;background:${x.color}`,
          title: `${x.label}: ${x.n}`
        }))),
      h("div", { class: "cards-maturity-legend" },
        segs.map((x) => h("span", { class: "cards-mat-item mono" },
          h("i", { style: `background:${x.color}` }), `${x.label} ${x.n}`))));
  }

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    try {
      if (!topics.length) {
        topics = (await api(`/api/courses/${courseId}/map`).catch(() => ({ map: { topics: [] } }))).map.topics || [];
        renderTopicPills();
      }
      const [q, cardsRes, jobs, plan] = await Promise.all([
        api(`/api/courses/${courseId}/cards/due`),
        api(`/api/courses/${courseId}/cards`).catch(() => ({ cards: [] })),
        api(`/api/courses/${courseId}/jobs?active=1`).catch(() => ({ jobs: [] })),
        api(`/api/courses/${courseId}/study-plan`).catch(() => null)
      ]);
      allCards = cardsRes.cards || [];
      renderFsrsStrip(q, allCards, plan?.examDate || null);

      const busy = (jobs.jobs || []).some((j) => j.kind === "cards_generate");
      statusLine.textContent = busy ? S.cardsQueued : "";
      statusLine.hidden = !busy;

      if (showing) renderBrowser();
      if (busy) timer = setTimeout(refresh, POLL_MS);
    } catch (e) {
      showError(e);
    }
  }

  function renderBrowser() {
    const now = Date.now();
    const filterBar = h("div", { class: "cards-filter-bar", role: "tablist" },
      [
        ["all", `All (${allCards.length})`],
        ["due", `Due (${allCards.filter((c) => !c.suspended && (!c.dueAt || c.dueAt <= now)).length})`],
        ["mistakes", `Mistakes (${allCards.filter((c) => c.origin === "mistake").length})`],
        ["suspended", `Suspended (${allCards.filter((c) => c.suspended).length})`]
      ].map(([key, label]) => h("button", {
        type: "button",
        class: `cards-filter-pill${filterMode === key ? " active" : ""}`,
        role: "tab",
        "aria-selected": String(filterMode === key),
        onclick: () => { filterMode = key; renderBrowser(); }
      }, label)));

    const filtered = allCards.filter((c) => {
      if (filterMode === "due") return !c.suspended && (!c.dueAt || c.dueAt <= now);
      if (filterMode === "mistakes") return c.origin === "mistake";
      if (filterMode === "suspended") return Boolean(c.suspended);
      return true;
    });

    if (!filtered.length) {
      browser.replaceChildren(filterBar, h("p", { class: "view-note" }, allCards.length ? "No cards match this filter." : S.cardsNone));
      return;
    }

    const byTopic = new Map();
    for (const c of filtered) {
      const key = c.topicName || "General";
      if (!byTopic.has(key)) byTopic.set(key, []);
      byTopic.get(key).push(c);
    }
    browser.replaceChildren(
      filterBar,
      ...[...byTopic].map(([name, list]) => h("details", { open: byTopic.size <= 3 ? true : null },
        h("summary", {}, `${name} (${list.length})`),
        list.map(cardRow))));
  }

  function cardRow(c) {
    const row = h("div", { class: `card-row${c.suspended ? " suspended" : ""}` });
    const draw = () => {
      const r = c.stability > 0 && c.lastReviewAt ? retrievability(c.stability, (Date.now() - c.lastReviewAt) / DAY_MS) : null;
      const front = h("div", { class: "md", html: renderMarkdown(c.front) });
      const back = h("div", { class: "md card-sub", html: renderMarkdown(c.back) });
      const metaBadges = h("div", { class: "card-row-meta" },
        r !== null ? h("span", { class: `card-recall-badge mono tone-${masteryTone(r)}` }, `R ${Math.round(r * 100)}%`) : h("span", { class: "card-recall-badge mono tone-unassessed" }, "NEW"),
        c.origin === "mistake" ? h("span", { class: "card-origin-badge mistake" }, "Mistake") : null,
        (c.lapses || 0) >= 3 ? h("span", { class: "card-origin-badge leech" }, "Leech") : null);

      const delWrap = h("span", {});
      const showDelBtn = () => {
        delWrap.replaceChildren(h("button", {
          type: "button", class: "btn small danger", onclick: () => {
            delWrap.replaceChildren(
              h("button", {
                type: "button", class: "btn small danger", onclick: async () => {
                  try {
                    await api(`/api/cards/${c.id}`, { method: "DELETE" });
                    allCards = allCards.filter((x) => x.id !== c.id);
                    row.remove();
                    refresh();
                  } catch (e) {
                    showError(e);
                  }
                }
              }, "Confirm"),
              " ",
              h("button", { type: "button", class: "btn small", onclick: showDelBtn }, S.cancel));
          }
        }, S.delete));
      };
      showDelBtn();

      row.replaceChildren(
        h("div", { class: "card-row-body" }, metaBadges, front, back),
        h("div", { class: "card-row-actions" },
          h("button", { type: "button", class: "btn small", onclick: edit }, "Edit"),
          h("button", { type: "button", class: "btn small", onclick: toggle }, c.suspended ? S.unsuspend : S.suspend),
          delWrap));
      row.classList.toggle("suspended", Boolean(c.suspended));
    };

    const edit = () => {
      const f = h("textarea", { rows: 2 });
      f.value = c.front;
      const b = h("textarea", { rows: 3 });
      b.value = c.back;
      row.replaceChildren(f, b,
        h("div", { class: "card-row-actions" },
          h("button", {
            type: "button", class: "btn small primary", onclick: async () => {
              try {
                c = (await api(`/api/cards/${c.id}`, { method: "PATCH", body: { front: f.value, back: b.value } })).card;
                draw();
              } catch (e) {
                showError(e);
              }
            }
          }, S.save),
          h("button", { type: "button", class: "btn small", onclick: draw }, S.cancel)));
    };

    const toggle = async () => {
      try {
        c = (await api(`/api/cards/${c.id}`, { method: "PATCH", body: { suspended: !c.suspended } })).card;
        draw();
      } catch (e) {
        showError(e);
      }
    };

    draw();
    return row;
  }

  async function generate(body) {
    errorEl.hidden = true;
    try {
      await api(`/api/courses/${courseId}/cards/generate`, { method: "POST", body });
      generator.hidden = true;
      statusLine.textContent = S.cardsQueued;
      statusLine.hidden = false;
      flash(S.cardsQueued);
      timer = setTimeout(refresh, POLL_MS);
    } catch (e) {
      showError(e);
    }
  }

  const generator = h("div", { class: "generator cards-generator", hidden: true },
    eyebrow("SELECT TOPICS (LEAVE BLANK FOR ALL)"),
    topicPillsWrap,
    h("div", { class: "exam-form" },
      h("button", {
        type: "button", class: "btn primary",
        onclick: () => generate({ topicIds: [...selectedTopics] })
      }, S.makeCards),
      h("button", {
        type: "button", class: "btn",
        onclick: () => generate({ fromMistakes: true })
      }, S.makeCardsMistakes)));

  actions.append(
    h("a", { class: "btn primary cards-review-cta", href: `review.html#c=${courseId}` }, "Review Cards"),
    h("a", { class: "btn cards-audio-cta", href: `review.html#c=${courseId}&mode=train` }, led("cobalt"), " Audio Train Mode"),
    h("button", { type: "button", class: "btn", onclick: () => { generator.hidden = !generator.hidden; } }, S.makeCardsBtn),
    h("button", {
      type: "button", class: "btn ghost", onclick: (e) => {
        showing = !showing;
        browser.hidden = !showing;
        e.currentTarget.textContent = showing ? S.hideCards : S.cardsBrowse;
        if (showing) renderBrowser();
      }
    }, S.cardsBrowse));

  root.append(
    h("div", { class: "panel-head" }, h("div", {}, eyebrow("SPACED REPETITION · FSRS-5"), h("h2", {}, S.cardsTitle))),
    fsrsSlot,
    maturitySlot,
    actions,
    statusLine,
    generator,
    errorEl,
    browser);

  queueMicrotask(refresh);
  return root;
}
