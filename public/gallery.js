// Gallery viewer: draws saved gallery runs (scripts/gallery.js) with the app's own renderer,
// one column per run so models and prompt versions can be compared side by side.
import * as R from "./render.js";

const runsEl = document.querySelector("#runs");
const filtersEl = document.querySelector("#filters");
const mainEl = document.querySelector("#main");

const state = { index: [], runs: new Map(), selected: new Set(), group: "all" };

async function getJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) node.append(c);
  return node;
}

function drawResult(r) {
  const dpr = window.devicePixelRatio || 1;
  const measure = document.createElement("canvas").getContext("2d");
  const seed = [...r.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
  const art = r.drawing || r.diagram;
  if (!art) return null;
  const d = r.drawing ? R.buildDrawing(measure, art, 440, 340, seed) : R.buildDiagram(measure, art, 320, 240, seed);
  const pad = 14;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((d.w + 2 * pad) * dpr);
  canvas.height = Math.ceil((d.h + 2 * pad) * dpr);
  canvas.style.width = `${d.w + 2 * pad}px`;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  R.drawTutorItem(ctx, { x: pad, y: pad, ops: d.ops }, performance.now());
  return canvas;
}

function cell(run, r) {
  const head = el("div", { className: "head" }, el("span", { textContent: run.label }));
  const wrap = el("div", { className: "cell" }, head);
  if (!r) {
    wrap.append(el("div", { className: "none", textContent: "not in this run" }));
    return wrap;
  }
  if (!r.ok) {
    head.append(el("span", { className: "bad", textContent: "failed" }));
    wrap.append(el("div", { className: "none bad", textContent: r.error }));
    return wrap;
  }
  const bits = [`${r.seconds} s`];
  if (r.usage) bits.push(`${r.usage.completionTokens} tok out`);
  if (r.drawing) bits.push(`${r.drawing.shapes.length} shapes, ${r.drawing.texts.length} labels`);
  head.append(el("span", { textContent: bits.join(" · ") }));
  const canvas = drawResult(r);
  if (canvas) wrap.append(canvas);
  else wrap.append(el("div", { className: `none${r.drawing_error ? " bad" : ""}`, textContent: r.drawing_error || "no drawing" }));
  wrap.append(el("div", { className: "reply", textContent: r.text }));
  return wrap;
}

function render() {
  const runs = state.index.filter((r) => state.selected.has(r.id)).map((r) => state.runs.get(r.id)).filter(Boolean);
  mainEl.replaceChildren();
  if (!runs.length) {
    mainEl.append(el("div", { className: "empty" }, state.index.length ? "Select at least one run above." : "No runs yet. Start the server, then run: "), ...(state.index.length ? [] : [el("code", { textContent: "node scripts/gallery.js --label my-model" })]));
    return;
  }
  const ids = [];
  for (const run of runs) for (const r of run.results) if (!ids.includes(r.id)) ids.push(r.id);
  for (const id of ids) {
    const sample = runs.map((run) => run.results.find((r) => r.id === id)).find(Boolean);
    if (state.group !== "all" && sample.group !== state.group) continue;
    const row = el("section", { className: "row" }, el("h2", { textContent: id }), el("p", { className: "q", textContent: sample.prompt }));
    const cols = el("div", { className: "cols" });
    cols.style.setProperty("--n", String(runs.length));
    for (const run of runs) cols.append(cell(run, run.results.find((r) => r.id === id)));
    row.append(cols);
    mainEl.append(row);
  }
}

function renderControls() {
  runsEl.replaceChildren();
  for (const run of state.index) {
    const box = el("input", { type: "checkbox", checked: state.selected.has(run.id) });
    box.addEventListener("change", async () => {
      if (box.checked) {
        state.selected.add(run.id);
        await load(run.id);
      } else state.selected.delete(run.id);
      render();
    });
    runsEl.append(el("label", {}, box, el("span", { textContent: run.label }), el("small", { textContent: `${run.model} · ${new Date(run.createdAt).toLocaleString()}` })));
  }
  const groups = new Set(["all"]);
  for (const run of state.runs.values()) for (const r of run.results) groups.add(r.group);
  filtersEl.replaceChildren();
  for (const g of groups) {
    const b = el("button", { type: "button", textContent: g });
    b.setAttribute("aria-pressed", String(state.group === g));
    b.addEventListener("click", () => {
      state.group = g;
      renderControls();
      render();
    });
    filtersEl.append(b);
  }
}

async function load(id) {
  if (!state.runs.has(id)) state.runs.set(id, await getJson(`gallery-data/${id}.json`));
}

async function start() {
  try {
    state.index = (await getJson("gallery-data/index.json")).reverse();
  } catch {
    state.index = [];
  }
  const params = new URLSearchParams(location.search);
  const wanted = params.get("runs") ? params.get("runs").split(",") : state.index.slice(0, 1).map((r) => r.id);
  for (const id of wanted) if (state.index.some((r) => r.id === id)) state.selected.add(id);
  await Promise.all([...state.selected].map(load));
  renderControls();
  render();
  document.fonts?.ready.then(render);
}

start();
