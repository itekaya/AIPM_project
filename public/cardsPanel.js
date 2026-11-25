// Course view "Review cards" panel: due counts, links to the review page, card generation and a card browser.
import { setError } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";
import { renderMarkdown } from "./markdown.js";

const POLL_MS = 2000;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;   // conditional children: cond ? el : null
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function renderCardsPanel(courseId) {
  const root = h("section", { class: "exams-panel cards-panel" });
  const line = h("p", { class: "view-note cards-line" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const browser = h("div", { class: "card-browser", hidden: true });
  const topicSelect = h("select", { "aria-label": S.makeCards, multiple: true, size: 4 });
  const actions = h("div", { class: "exam-form" });
  let timer = null;
  let topics = [];
  let showing = false;

  const showError = (e) => {
    setError(errorEl, e);
  };

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    try {
      if (!topics.length) {
        topics = (await api(`/api/courses/${courseId}/map`).catch(() => ({ map: { topics: [] } }))).map.topics;
        topicSelect.replaceChildren(...topics.map((t) => h("option", { value: t.id }, t.name)));
      }
      const q = await api(`/api/courses/${courseId}/cards/due`);
      line.textContent = S.dueLine(q.due, q.newAvailable);
      const jobs = await api(`/api/courses/${courseId}/jobs?active=1`).catch(() => ({ jobs: [] }));
      const busy = (jobs.jobs || []).some((j) => j.kind === "cards_generate");
      if (busy) line.textContent += ` · ${S.cardsQueued}`;
      if (showing) await loadBrowser();
      if (busy) timer = setTimeout(refresh, POLL_MS);
    } catch (e) {
      showError(e);
    }
  }

  async function loadBrowser() {
    const { cards } = await api(`/api/courses/${courseId}/cards`);
    if (!cards.length) {
      browser.replaceChildren(h("p", { class: "view-note" }, S.cardsNone));
      return;
    }
    const byTopic = new Map();
    for (const c of cards) {
      const key = c.topicName || "—";
      if (!byTopic.has(key)) byTopic.set(key, []);
      byTopic.get(key).push(c);
    }
    browser.replaceChildren(...[...byTopic].map(([name, list]) => h("details", {},
      h("summary", {}, `${name} (${list.length})`),
      list.map(cardRow))));
  }

  function cardRow(c) {
    const row = h("div", { class: `card-row${c.suspended ? " suspended" : ""}` });
    const draw = () => {
      const front = h("div", { class: "md" });
      front.innerHTML = renderMarkdown(c.front);   // renderMarkdown escapes its input
      const back = h("div", { class: "md card-sub" });
      back.innerHTML = renderMarkdown(c.back);
      row.replaceChildren(front, back, h("div", { class: "card-row-actions" },
        h("button", { type: "button", class: "btn small", onclick: edit }, S.rename),
        h("button", { type: "button", class: "btn small", onclick: toggle }, c.suspended ? S.unsuspend : S.suspend),
        h("button", { type: "button", class: "btn small danger", onclick: remove }, S.delete)));
      row.classList.toggle("suspended", c.suspended);
    };
    const edit = () => {
      const f = h("textarea", { rows: 2 });
      f.value = c.front;
      const b = h("textarea", { rows: 3 });
      b.value = c.back;
      row.replaceChildren(f, b, h("button", {
        type: "button", class: "btn small primary", onclick: async () => {
          try {
            c = (await api(`/api/cards/${c.id}`, { method: "PATCH", body: { front: f.value, back: b.value } })).card;
            draw();
          } catch (e) {
            showError(e);
          }
        }
      }, S.save), h("button", { type: "button", class: "btn small", onclick: draw }, S.cancel));
    };
    const toggle = async () => {
      try {
        c = (await api(`/api/cards/${c.id}`, { method: "PATCH", body: { suspended: !c.suspended } })).card;
        draw();
      } catch (e) {
        showError(e);
      }
    };
    const remove = async () => {
      if (!confirm(S.confirmDeleteCard)) return;
      try {
        await api(`/api/cards/${c.id}`, { method: "DELETE" });
        row.remove();
        refresh();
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
      line.textContent = S.cardsQueued;
      timer = setTimeout(refresh, POLL_MS);
    } catch (e) {
      showError(e);
    }
  }

  // Review is the main action; creating cards is on demand and hidden until "Create cards…" is pressed.
  const generator = h("div", { class: "generator", hidden: true },
    topicSelect,
    h("div", { class: "exam-form" },
      h("button", { type: "button", class: "btn primary", onclick: () => generate({ topicIds: [...topicSelect.selectedOptions].map((o) => o.value) }) }, S.makeCards),
      h("button", { type: "button", class: "btn", onclick: () => generate({ fromMistakes: true }) }, S.makeCardsMistakes)));

  actions.append(
    h("a", { class: "btn primary", href: `review.html#c=${courseId}` }, S.reviewCards),
    h("a", { class: "btn", href: `review.html#c=${courseId}&mode=train` }, S.trainAudio),
    h("button", { type: "button", class: "btn", onclick: () => { generator.hidden = !generator.hidden; } }, S.makeCardsBtn),
    h("button", {
      type: "button", class: "btn", onclick: async (e) => {
        showing = !showing;
        browser.hidden = !showing;
        e.target.textContent = showing ? S.hideCards : S.cardsBrowse;
        if (showing) await loadBrowser().catch(showError);
      }
    }, S.cardsBrowse));

  root.append(h("h2", {}, S.cardsTitle), line, actions, generator, errorEl, browser);
  queueMicrotask(refresh);
  return root;
}
