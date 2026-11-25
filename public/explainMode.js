// Explain mode UI: topic picker, Finish button and composer placeholder. Talks to /api/explain.
import { api } from "./api.js";
import { S } from "./strings.js";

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

export function createExplainMode({ pickerEl, finishBtn, promptEl, getPageId, getCourseId, showMessage, defaultPlaceholder, onChange }) {
  let active = false;
  let session = null;

  function render() {
    pickerEl.hidden = !(active && !session);
    finishBtn.hidden = !(active && session);
    promptEl.placeholder = active && session ? S.explainPlaceholder(session.topicText) : defaultPlaceholder;
    onChange?.();
  }

  async function buildPicker() {
    const courseId = getCourseId();
    let topics = [];
    let mastery = new Map();
    try {
      topics = (await api(`/api/courses/${courseId}/map`)).map.topics;
      mastery = new Map((await api(`/api/courses/${courseId}/mastery`)).topics.map((t) => [t.topicId, t.score]));
    } catch {
      // no course map yet: the free-text field still works
    }
    topics.sort((a, b) => (mastery.get(a.id) ?? 0.5) - (mastery.get(b.id) ?? 0.5));
    const input = h("input", { type: "text", placeholder: S.explainTopicPlaceholder, "aria-label": S.explainPickTopic, maxlength: "200" });
    const go = (text, topicId = null) => start(text, topicId);
    pickerEl.replaceChildren(
      h("strong", {}, S.explainPickTopic),
      h("p", { class: "card-sub" }, S.explainTagline),
      h("div", { class: "topic-chips" }, topics.slice(0, 12).map((t) => h("button", { type: "button", class: "source-chip", onclick: () => go(t.name, t.id) }, t.name))),
      h("div", { class: "search-row" }, input, h("button", { type: "button", class: "btn", onclick: () => input.value.trim() && go(input.value.trim()) }, S.explainStart)));
    input.addEventListener("keydown", (e) => e.key === "Enter" && input.value.trim() && go(input.value.trim()));
  }

  async function start(topicText, topicId) {
    try {
      const out = await api("/api/explain/sessions", { method: "POST", body: { pageId: getPageId(), topicText, topicId } });
      session = out.session;
      render();
    } catch (e) {
      showMessage(e.message, "error");
    }
  }

  return {
    // Switches the mode on or off for the current page and loads its active session.
    async setActive(on) {
      active = on;
      session = null;
      if (on) {
        try {
          session = (await api(`/api/explain/sessions?pageId=${getPageId()}`)).session;
        } catch {
          // no session
        }
        if (!session) await buildPicker();
      }
      render();
    },
    isActive: () => active,
    hasSession: () => Boolean(session),
    sessionId: () => session?.id,
    // Finish: the summary reply, then the picker is shown again.
    async finish() {
      const out = await api(`/api/explain/${session.id}/finish`, { method: "POST" });
      session = null;
      await buildPicker();
      render();
      return out.result;
    }
  };
}
