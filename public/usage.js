// "Usage" tab of the key panel: calls, cache savings, tokens and estimated cost per feature and per model.
import { api } from "./api.js";
import { S } from "./strings.js";

const DAY = 86400000;
const fmt = (n) => Number(n || 0).toLocaleString("en-US");
const money = (v) => (v === null || v === undefined ? S.usage.free : `$${v < 0.01 && v > 0 ? v.toFixed(4) : v.toFixed(2)}`);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function table(head, rows) {
  const t = el("table", "usage-table");
  const thead = el("thead");
  const tr = el("tr");
  for (const h of head) tr.append(el("th", "", h));
  thead.append(tr);
  const tbody = el("tbody");
  for (const r of rows) {
    const row = el("tr");
    r.forEach((c, i) => row.append(el("td", i === 0 ? "usage-name" : "", c)));
    tbody.append(row);
  }
  t.append(thead, tbody);
  return t;
}

export function createUsageView(root) {
  const windows = [["today", () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }], ["week", () => Date.now() - 7 * DAY], ["all", () => 0]];
  let active = "today";

  async function load() {
    root.replaceChildren(el("p", "view-note", "…"));
    let data;
    try {
      data = await api(`/api/usage?since=${windows.find(([k]) => k === active)[1]()}`);
    } catch (e) {
      root.replaceChildren(el("p", "view-error", e.message));
      return;
    }
    const tabs = el("div", "usage-windows");
    for (const [k] of windows) {
      const b = el("button", "key-tab", S.usage[k]);
      b.type = "button";
      b.setAttribute("aria-selected", String(k === active));
      b.addEventListener("click", () => {
        active = k;
        load();
      });
      tabs.append(b);
    }
    const t = data.totals;
    root.replaceChildren(
      tabs,
      el("p", "key-total", S.usage.summary(t.calls, t.cachedPct, t.promptTokens, t.completionTokens, money(data.estimatedCost))),
      data.byFeature.length
        ? table(S.usage.featureHead, data.byFeature.map((f) => [f.feature, fmt(f.calls), `${f.cachedPct}%`, fmt(f.promptTokens), fmt(f.completionTokens), money(f.estimatedCost)]))
        : el("p", "view-note", S.usage.none),
      data.byModel.length
        ? table(S.usage.modelHead, data.byModel.map((m) => [m.model, fmt(m.calls), fmt(m.promptTokens), fmt(m.completionTokens), money(m.estimatedCost)]))
        : el("span")
    );
  }

  return { load, root };
}
