// Key status panel: polls GET /api/keys/status and shows each key's state.
import { accessHeaders } from "./access.js";
import { createUsageView } from "./usage.js";
import { S } from "./strings.js";

const POLL_MS = 4000;

export class KeyPanel {
  constructor(root, { toggle, onNotices = () => {} } = {}) {
    this.root = root;
    this.list = root.querySelector("[data-keys]");
    this.noticeEl = root.querySelector("[data-notices]");
    this.eventEl = root.querySelector("[data-event]");
    this.totalEl = root.querySelector("[data-total]");
    this.rolesEl = root.querySelector("[data-roles]");
    this.toggle = toggle;
    this.dot = toggle.querySelector("[data-status-dot]");
    this.onNotices = onNotices;
    this.status = null;
    this.clockOffset = 0;
    this.lastEventAt = 0;

    toggle.addEventListener("click", () => this.setOpen(root.hidden));
    document.addEventListener("pointerdown", (e) => {
      if (!root.hidden && !root.contains(e.target) && !toggle.contains(e.target)) this.setOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.setOpen(false);
    });

    // Tabs: Keys (live status) and Usage (token and cost summary).
    const usage = createUsageView(root.querySelector('[data-tabpane="usage"]'));
    for (const tab of root.querySelectorAll("[data-tab]")) {
      tab.addEventListener("click", () => {
        for (const t of root.querySelectorAll("[data-tab]")) t.setAttribute("aria-selected", String(t === tab));
        for (const pane of root.querySelectorAll("[data-tabpane]")) pane.hidden = pane.dataset.tabpane !== tab.dataset.tab;
        if (tab.dataset.tab === "usage") usage.load();
      });
    }

    this.poll();
    setInterval(() => this.poll(), POLL_MS);
    setInterval(() => this.renderKeys(), 1000);
  }

  setOpen(open) {
    this.root.hidden = !open;
    this.toggle.setAttribute("aria-expanded", String(open));
  }

  async poll() {
    try {
      const res = await fetch("/api/keys/status", { cache: "no-store", headers: accessHeaders() });
      if (res.status === 401) {
        // Waiting for the access code; not a server problem.
        this.root.classList.remove("offline");
        this.dot.dataset.state = "warn";
        this.noticeEl.textContent = S.keyPanel.needCode;
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.status = await res.json();
      this.clockOffset = this.status.now - Date.now();
      this.root.classList.remove("offline");
      this.render();
    } catch {
      this.root.classList.add("offline");
      this.dot.dataset.state = "error";
      this.noticeEl.textContent = S.keyPanel.offline;
    }
  }

  // Green when a key can be used, amber when all are cooling down, red when none work.
  updateDot() {
    const keys = this.status?.keys || [];
    let state = "error";
    if (keys.some((k) => k.state === "active" || k.state === "ready")) state = "ok";
    else if (keys.some((k) => k.state === "exhausted")) state = "warn";
    this.dot.dataset.state = state;
  }

  render() {
    const s = this.status;
    if (!s) return;
    this.noticeEl.textContent = s.notices.join("\n");
    this.onNotices(s.notices);

    const latest = s.events[s.events.length - 1];
    if (latest && latest.at > this.lastEventAt) {
      this.lastEventAt = latest.at;
      this.showEvent(latest.text);
    }
    this.renderKeys();
  }

  renderKeys() {
    const s = this.status;
    if (!s) return;
    this.updateDot();
    const now = Date.now() + this.clockOffset;
    this.list.replaceChildren(
      ...s.keys.map((k) => {
        const li = document.createElement("li");
        li.className = `key state-${k.state.replace(/\s+/g, "-")}`;
        const name = document.createElement("span");
        name.className = "key-name";
        name.textContent = S.keyPanel.key(k.providerLabel, k.number);
        const state = document.createElement("span");
        state.className = "key-state";
        let text = k.state;
        if (k.state === "exhausted" && k.availableAt) {
          const left = k.availableAt - now;
          text = left > 0 ? S.keyPanel.rateLimited(formatRemaining(left)) : "ready";
        }
        state.textContent = text;
        const head = document.createElement("div");
        head.className = "key-row";
        head.append(name, state);
        const model = document.createElement("div");
        model.className = "key-model";
        model.textContent = k.model ? S.keyPanel.model(k.model) : S.keyPanel.noModel;
        li.append(head, model);
        for (const l of k.limited || []) {
          const lim = document.createElement("div");
          lim.className = "key-model";
          lim.textContent = S.keyPanel.limitedModel(l.model, formatRemaining(Math.max(0, l.remainingSeconds * 1000 - (now - this.status.now))));
          li.append(lim);
        }
        li.append(usageLine(k.usage));
        return li;
      })
    );
    if (!s.keys.length) {
      const li = document.createElement("li");
      li.className = "key empty";
      li.textContent = S.keyPanel.none;
      this.list.append(li);
    }
    this.renderTotal(s.keys);
  }

  renderTotal(keys) {
    const sum = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    for (const k of keys) for (const f of Object.keys(sum)) sum[f] += k.usage?.[f] || 0;
    this.totalEl.textContent = keys.length
      ? S.keyPanel.total(fmt(sum.totalTokens), String(sum.requests))
      : "";
  }

  showEvent(text) {
    this.eventEl.textContent = text;
    this.eventEl.hidden = false;
  }

  // Called with response meta after each tutor request.
  showSwitches(meta) {
    if (meta?.switches?.length) {
      this.showEvent(meta.switches[meta.switches.length - 1]);
    }
    this.poll();
  }
}

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

// "1,234 tokens · 900 in · 334 out · 3 requests", as reported by the provider.
function usageLine(u) {
  const el = document.createElement("div");
  el.className = "key-usage";
  if (!u || !u.requests) {
    el.textContent = S.keyPanel.noTokens;
    return el;
  }
  const total = document.createElement("strong");
  total.textContent = `${fmt(u.totalTokens)} tokens`;
  const parts = [`${fmt(u.promptTokens)} in`, `${fmt(u.completionTokens)} out`, `${fmt(u.requests)} ${u.requests === 1 ? "request" : "requests"}`];
  el.append(total, ` · ${parts.join(" · ")}`);
  if (u.unreported) {
    el.title = S.keyPanel.unreported(u.unreported);
    el.append(" *");
  }
  return el;
}

function formatRemaining(ms) {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${String(sec).padStart(2, "0")} s`;
  return `${sec} s`;
}
