// Interactive mind map of a course: the course in the middle, one bubble per topic, arrows for "learn this first".
//   bubble size  = how much the topic matters (share of past-exam questions, exercises and slides)
//   bubble color = the student's mastery (grey until practised)
// Mouse wheel (or the + / - buttons) zooms, dragging the background pans, dragging a bubble moves it, a click opens its details.
import { api } from "./api.js";
import { explainError } from "./errors.js";
import { latexToPlain } from "./latex.js";

const NS = "http://www.w3.org/2000/svg";
// Muted mastery inks shared with the rest of the design system (sage / ochre / vermilion / stone).
const COLORS = { none: "#a8a59e", low: "#c82323", mid: "#b36b12", high: "#2a7b5b" };
const masteryLevel = (score) => (score === undefined ? "none" : score < 0.4 ? "low" : score < 0.7 ? "mid" : "high");
const MASTERY_WORDS = { none: "not practised yet", low: "weak", mid: "getting there", high: "solid" };

function h(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

function s(tag, attrs = {}, ...children) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  for (const c of children) if (c) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

// Up to two short lines for a node label.
function wrap(text, max = 17) {
  const words = String(text).split(/\s+/);
  const lines = [""];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (cur && (cur + " " + w).length > max) {
      if (lines.length === 2) {
        lines[1] = `${lines[1].slice(0, max - 1)}…`;
        break;
      }
      lines.push(w);
    } else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  return lines.map((l) => (l.length > max + 2 ? `${l.slice(0, max)}…` : l));
}

const pct = (x) => `${Math.round(x * 100)}%`;
const pageText = (r) => `p. ${r.pageFrom}${r.pageTo > r.pageFrom ? `–${r.pageTo}` : ""}`;

// A modal with one page image of a course document, with previous/next.
function showPage(documentId, page, title, count) {
  let n = page;
  const img = h("img", { alt: "" });
  const label = h("strong", {});
  const prev = h("button", { type: "button", class: "btn small", onclick: () => go(n - 1) }, "‹");
  const next = h("button", { type: "button", class: "btn small", onclick: () => go(n + 1) }, "›");
  const body = h("div", { class: "viewer-body" }, img);
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e) => e.key === "Escape" && close();
  const overlay = h("div", { class: "modal-backdrop", onclick: (e) => e.target === overlay && close() },
    h("div", { class: "modal viewer", role: "dialog" },
      h("div", { class: "viewer-head" }, label, h("span", { class: "viewer-actions" }, prev, next, h("button", { type: "button", class: "icon-btn small", "aria-label": "Close", onclick: close }, "×"))),
      body));
  async function go(to) {
    n = to;
    label.textContent = `${title} · p. ${n}`;
    prev.disabled = n <= 1;
    next.disabled = count ? n >= count : false;
    try {
      const d = await api(`/api/documents/${documentId}/pages/${n}`);
      img.src = d.imageUrl;
      body.replaceChildren(img);
    } catch (e) {
      body.textContent = explainError(e);
    }
  }
  document.body.append(overlay);
  document.addEventListener("keydown", onKey);
  go(page);
}

// opts: { courseId, courseTitle, map, stats, mastery: Map(topicId -> score), titles: Map(docId -> title), counts: Map(docId -> pages), showLecture(docId) }
export function renderMindMap(opts) {
  const { courseId, courseTitle, map, stats, mastery, titles, counts, showLecture } = opts;
  const topics = map.topics;
  const byId = new Map(topics.map((t) => [t.id, t]));
  const prereqs = new Map(topics.map((t) => [t.id, (t.prerequisites || []).filter((p) => byId.has(p) && p !== t.id)]));
  const dependents = new Map(topics.map((t) => [t.id, []]));
  for (const [id, ps] of prereqs) for (const p of ps) dependents.get(p).push(id);
  const maxWeight = Math.max(0.0001, ...topics.map((t) => t.weight || 0));

  // ---- depth = how many topics must be learned first (longest chain)
  const depth = new Map();
  const visiting = new Set();
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) return 0;   // a cycle: stop here
    visiting.add(id);
    const d = prereqs.get(id).length ? 1 + Math.max(...prereqs.get(id).map(depthOf)) : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  topics.forEach((t) => depthOf(t.id));

  // ---- nodes and edges
  const nodes = [{ id: "_root", root: true, r: 38, x: 0, y: 0, fixed: true }];
  for (const t of topics) nodes.push({ id: t.id, topic: t, r: 14 + 34 * Math.sqrt((t.weight || 0) / maxWeight), x: 0, y: 0 });
  const node = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];   // {from, to, kind: "prereq" | "start"}
  for (const t of topics) {
    if (!prereqs.get(t.id).length) edges.push({ from: "_root", to: t.id, kind: "start" });
    for (const p of prereqs.get(t.id)) edges.push({ from: p, to: t.id, kind: "prereq" });
  }

  function layout() {
    const rings = new Map();
    for (const t of topics) {
      const d = depth.get(t.id);
      if (!rings.has(d)) rings.set(d, []);
      rings.get(d).push(t.id);
    }
    const ringR = (d) => 200 + d * 170;
    for (const [d, ids] of rings) {
      ids.forEach((id, i) => {
        const a = (2 * Math.PI * (i + 0.5)) / ids.length + d * 0.5;
        const n = node.get(id);
        n.x = Math.cos(a) * ringR(d);
        n.y = Math.sin(a) * ringR(d);
        n.vx = 0;
        n.vy = 0;
      });
    }
    const list = nodes;
    for (let it = 0; it < 320; it++) {
      const alpha = 1 - it / 320;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) {
            dx = Math.cos(i + j);
            dy = Math.sin(i + j);
            d2 = 1;
          }
          const d = Math.sqrt(d2);
          const min = a.r + b.r + 46;
          const f = (min * min * 1.2) / d2 + (d < min ? (min - d) * 0.15 : 0);
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          if (!a.fixed) {
            a.vx -= fx;
            a.vy -= fy;
          }
          if (!b.fixed) {
            b.vx += fx;
            b.vy += fy;
          }
        }
      }
      for (const e of edges) {
        const a = node.get(e.from);
        const b = node.get(e.to);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const rest = a.r + b.r + (e.kind === "start" ? 150 : 90);
        const f = (d - rest) * 0.02;
        if (!a.fixed) {
          a.vx += (dx / d) * f;
          a.vy += (dy / d) * f;
        }
        b.vx -= (dx / d) * f;
        b.vy -= (dy / d) * f;
      }
      for (const n of list) {
        if (n.fixed) continue;
        const want = ringR(depth.get(n.id));
        const d = Math.hypot(n.x, n.y) || 1;
        n.vx += (n.x / d) * (want - d) * 0.012;
        n.vy += (n.y / d) * (want - d) * 0.012;
        n.x += n.vx * (0.15 + alpha * 0.35);
        n.y += n.vy * (0.15 + alpha * 0.35);
        n.vx *= 0.6;
        n.vy *= 0.6;
      }
    }
  }
  layout();

  // ---- SVG
  const defs = s("defs", {},
    s("marker", { id: "mm-arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto-start-reverse" }, s("path", { d: "M0 1L10 5L0 9z", fill: "#8c8a84" })),
    s("marker", { id: "mm-arrow-hi", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto-start-reverse" }, s("path", { d: "M0 1L10 5L0 9z", fill: "#2546a6" })));
  const edgeLayer = s("g", {});
  const nodeLayer = s("g", {});
  const view = s("g", {}, edgeLayer, nodeLayer);
  const svg = s("svg", { class: "mm-svg", role: "img", "aria-label": `Mind map of ${courseTitle}` }, defs, view);
  let tx = 0;
  let ty = 0;
  let k = 1;
  const applyView = () => view.setAttribute("transform", `translate(${tx} ${ty}) scale(${k})`);

  const edgeEls = edges.map((e) => {
    const line = s("line", { class: `mm-edge ${e.kind}`, "marker-end": e.kind === "prereq" ? "url(#mm-arrow)" : "" });
    edgeLayer.append(line);
    return { e, line };
  });
  function placeEdges() {
    for (const { e, line } of edgeEls) {
      const a = node.get(e.from);
      const b = node.get(e.to);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      line.setAttribute("x1", a.x + (dx / d) * a.r);
      line.setAttribute("y1", a.y + (dy / d) * a.r);
      line.setAttribute("x2", b.x - (dx / d) * (b.r + 3));
      line.setAttribute("y2", b.y - (dy / d) * (b.r + 3));
    }
  }

  for (const n of nodes) {
    const g = s("g", { class: `mm-node${n.root ? " root" : ""}`, "data-id": n.id, tabindex: 0, role: "button" });
    if (n.root) {
      g.append(s("circle", { r: n.r, class: "mm-root-circle" }));
      wrap(courseTitle, 14).forEach((line, i, all) => g.append(s("text", {
        class: "mm-root-text",
        fill: "#FFFFFF",
        stroke: "none",
        y: (i - (all.length - 1) / 2) * 13 + 4,
        "text-anchor": "middle"
      }, line)));
      g.append(s("title", {}, `${courseTitle}: ${topics.length} topics. Click for how to read this map.`));
    } else {
      const t = n.topic;
      const level = masteryLevel(mastery.get(t.id));
      g.append(s("circle", { r: n.r, class: "mm-bubble", fill: COLORS[level], "fill-opacity": 0.09, stroke: COLORS[level] }));
      if (n.r >= 22) g.append(s("text", { class: "mm-pct", stroke: "none", "text-anchor": "middle", y: 4 }, pct(t.weight || 0)));
      wrap(t.name).forEach((line, i) => g.append(s("text", { class: "mm-label", "text-anchor": "middle", y: n.r + 14 + i * 13 }, line)));
      const m = mastery.get(t.id);
      g.append(s("title", {}, `${t.name}: ${pct(t.weight || 0)} of the course weight, ${m === undefined ? "not practised yet" : `mastery ${pct(m)}`}. Click for details.`));
    }
    n.el = g;
    nodeLayer.append(g);
  }
  function placeNodes() {
    for (const n of nodes) n.el.setAttribute("transform", `translate(${n.x} ${n.y})`);
    placeEdges();
  }
  placeNodes();

  // ---- selection and dimming
  let selected = null;
  function select(id) {
    selected = id;
    const near = new Set();
    if (id && id !== "_root") {
      near.add(id);
      prereqs.get(id).forEach((p) => near.add(p));
      dependents.get(id).forEach((d) => near.add(d));
    }
    for (const n of nodes) {
      n.el.classList.toggle("selected", n.id === id);
      n.el.classList.toggle("dim", Boolean(id) && id !== "_root" && !near.has(n.id));
    }
    for (const { e, line } of edgeEls) {
      const on = id && id !== "_root" && (e.from === id || e.to === id);
      line.classList.toggle("hi", Boolean(on));
      line.classList.toggle("dim", Boolean(id) && id !== "_root" && !on);
      if (e.kind === "prereq") line.setAttribute("marker-end", on ? "url(#mm-arrow-hi)" : "url(#mm-arrow)");
    }
    drawSide();
  }

  // ---- pan, zoom, drag
  const stage = h("div", { class: "mm-stage" }, svg);
  function fit() {
    const w = stage.clientWidth || 700;
    const hgt = stage.clientHeight || 560;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - n.r - 44);
      maxX = Math.max(maxX, n.x + n.r + 44);
      minY = Math.min(minY, n.y - n.r - 48);
      maxY = Math.max(maxY, n.y + n.r + 74);
    }
    const padTop = 64;
    const padBottom = 42;
    const padSide = 38;
    const availW = Math.max(120, w - padSide * 2);
    const availH = Math.max(120, hgt - padTop - padBottom);
    k = Math.min(availW / (maxX - minX), availH / (maxY - minY), 1.25);
    tx = padSide + availW / 2 - ((minX + maxX) / 2) * k;
    ty = padTop + availH / 2 - ((minY + maxY) / 2) * k;
    applyView();
  }
  const zoomAt = (px, py, factor) => {
    const nk = Math.min(3, Math.max(0.25, k * factor));
    tx = px - ((px - tx) / k) * nk;
    ty = py - ((py - ty) / k) * nk;
    k = nk;
    applyView();
  };
  const local = (e) => {
    const r = svg.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [x, y] = local(e);
    zoomAt(x, y, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  let drag = null;
  svg.addEventListener("pointerdown", (e) => {
    const g = e.target.closest?.(".mm-node");
    const [x, y] = local(e);
    drag = { id: g?.dataset.id ?? null, x0: x, y0: y, tx0: tx, ty0: ty, moved: false, n: g ? node.get(g.dataset.id) : null };
    if (drag.n) {
      drag.nx0 = drag.n.x;
      drag.ny0 = drag.n.y;
    }
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const [x, y] = local(e);
    const dx = x - drag.x0;
    const dy = y - drag.y0;
    if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.n && !drag.n.root) {
      drag.n.x = drag.nx0 + dx / k;
      drag.n.y = drag.ny0 + dy / k;
      placeNodes();
    } else {
      tx = drag.tx0 + dx;
      ty = drag.ty0 + dy;
      applyView();
    }
  });
  const endDrag = () => {
    if (drag && !drag.moved) select(drag.id && drag.id === selected ? null : drag.id);
    drag = null;
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", () => (drag = null));
  svg.addEventListener("keydown", (e) => {
    const g = e.target.closest?.(".mm-node");
    if (g && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      select(g.dataset.id);
    }
  });

  const controls = h("div", { class: "mm-controls" },
    h("button", { type: "button", class: "btn small", "aria-label": "Zoom in", onclick: () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.25) }, "+"),
    h("button", { type: "button", class: "btn small", "aria-label": "Zoom out", onclick: () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.25) }, "−"),
    h("button", { type: "button", class: "btn small", onclick: fit }, "Fit"),
    h("button", { type: "button", class: "btn small", title: "Put the bubbles back where the map placed them", onclick: () => { layout(); placeNodes(); fit(); } }, "Re-arrange"));
  stage.append(controls);
  const stageWrap = h("div", { class: "mm-stage-wrap" },
    stage,
    h("div", { class: "mm-footer" }, "Scroll to zoom, drag to move, click a bubble for details"));

  // ---- side panel
  const side = h("aside", { class: "mm-side" });
  // replaceChildren does not flatten arrays or skip null, so build the list first.
  const fill = (...items) => side.replaceChildren(...items.flat(Infinity).filter(Boolean));
  const chip = (id) => h("button", { type: "button", class: "mm-chip", onclick: () => select(id) }, byId.get(id).name);
  const docTitle = (id) => titles.get(id) || "Lecture";

  function legend() {
    const row = (swatch, text) => h("li", {}, swatch, h("span", {}, text));
    const dot = (c) => h("i", { class: "mm-dot", style: `background:${c}` });
    return h("ul", { class: "mm-legend" },
      row(h("i", { class: "mm-dot size" }), "Bubble size and the % inside: how much the topic matters for the course. It is its share of the exam questions, exercises and slides, and all shares add up to 100%."),
      row(h("span", { class: "mm-dots" }, dot(COLORS.high), dot(COLORS.mid), dot(COLORS.low), dot(COLORS.none)), "Colour: your mastery. Green solid, ochre getting there, red weak, grey not practised yet. It fills in as you take quizzes, explain topics and review cards."),
      row(h("i", { class: "mm-arrow-sample" }, "→"), "Arrow A → B: learn A before B."),
      row(h("i", { class: "mm-dash-sample" }), "Dashed line from the course: a topic you can start with."));
  }

  function overview() {
    const top = [...topics].sort((a, b) => (b.weight || 0) - (a.weight || 0)).slice(0, 5);
    const weak = topics.filter((t) => mastery.has(t.id) && mastery.get(t.id) < 0.6).sort((a, b) => mastery.get(a.id) - mastery.get(b.id)).slice(0, 5);
    fill(
      h("h3", {}, courseTitle),
      h("p", { class: "card-sub" }, `${topics.length} topics, ${edges.filter((e) => e.kind === "prereq").length} "learn first" links. Click a bubble to see its details.`),
      h("h4", {}, "How to read the map"), legend(),
      h("h4", {}, "Matter most"), h("div", { class: "mm-chips" }, top.map((t) => chip(t.id))),
      weak.length ? [h("h4", {}, "To work on"), h("div", { class: "mm-chips" }, weak.map((t) => chip(t.id)))] : null);
  }

  function weightExplanation(t) {
    const st = stats?.byTopic?.[t.id] || { pastExam: 0, exercises: 0, slidePages: 0 };
    const tot = stats?.totals || { pastExam: 0, exercises: 0, slidePages: 0 };
    const lines = [];
    if (stats?.basis === "past_exams") {
      lines.push(`Past-exam questions: ${st.pastExam} of ${tot.pastExam} (counts for 60%)`);
      lines.push(`Exercises: ${st.exercises} of ${tot.exercises} (30%)`);
      lines.push(`Slide pages: ${st.slidePages} of ${tot.slidePages} (10%)`);
    } else if (stats?.basis === "exercises") {
      lines.push("No past exams were found, so the weight comes from the exercises and slides.");
      lines.push(`Exercises: ${st.exercises} of ${tot.exercises} (75%)`);
      lines.push(`Slide pages: ${st.slidePages} of ${tot.slidePages} (25%)`);
    } else lines.push(`No exams or exercises were found, so the weight is its share of the slides (${st.slidePages} of ${tot.slidePages} pages).`);
    return lines;
  }

  function note(text, bad = false) {
    return h("p", { class: bad ? "view-error" : "card-sub" }, text);
  }

  function detail(id) {
    const t = byId.get(id);
    const m = mastery.get(t.id);
    const level = masteryLevel(m);
    const msg = h("div", {});
    const formulas = (map.formulas || []).filter((f) => f.topicId === t.id);
    const terms = (map.glossary || []).filter((g) => g.topicId === t.id);
    const refs = t.slideRefs || [];
    const act = (label, run, doneText) => h("button", {
      type: "button", class: "btn small", onclick: async (ev) => {
        ev.target.disabled = true;
        try {
          await run();
          msg.replaceChildren(note(doneText));
        } catch (e) {
          msg.replaceChildren(note(explainError(e), true));
        }
        ev.target.disabled = false;
      }
    }, label);

    fill(
      h("button", { type: "button", class: "btn small link", onclick: () => select(null) }, "← Back to the overview"),
      h("h3", {}, t.name),
      h("p", { class: "mm-mastery" }, h("i", { class: "mm-dot", style: `background:${COLORS[level]}` }), m === undefined ? " Not practised yet" : ` Mastery ${pct(m)}: ${MASTERY_WORDS[level]}`),
      t.summary ? h("p", {}, t.summary) : null,

      h("h4", {}, "How much it matters"),
      h("div", { class: "mm-weight" }, h("span", { style: `width:${Math.max(3, Math.round(((t.weight || 0) / maxWeight) * 100))}%` })),
      h("p", {}, h("strong", {}, `${pct(t.weight || 0)} of the course`), " (the bar compares it with the biggest topic)."),
      h("ul", { class: "mm-calc" }, weightExplanation(t).map((l) => h("li", {}, l))),

      m === undefined ? note("Take a quiz or review flashcards on this topic and your mastery shows up here and in the bubble colour.") : null,

      prereqs.get(t.id).length ? [h("h4", {}, "Learn first"), h("div", { class: "mm-chips" }, prereqs.get(t.id).map(chip))] : null,
      dependents.get(t.id).length ? [h("h4", {}, "Leads to"), h("div", { class: "mm-chips" }, dependents.get(t.id).map(chip))] : null,

      refs.length ? [h("h4", {}, "Where it is taught"), h("ul", { class: "mm-refs" }, refs.map((r) => h("li", {},
        h("button", { type: "button", class: "btn small", onclick: () => showPage(r.documentId, r.pageFrom, docTitle(r.documentId), counts.get(r.documentId)) }, `${docTitle(r.documentId)} · ${pageText(r)}`))))] : null,
      t.docs?.length ? h("div", { class: "mm-chips" }, t.docs.map((d) => h("button", { type: "button", class: "btn small", onclick: () => showLecture(d) }, `Lecture notes: ${docTitle(d)}`))) : null,

      formulas.length ? [h("h4", {}, `Formulas (${formulas.length})`), h("ul", { class: "mm-formulas" }, formulas.map((f) => h("li", {}, h("strong", {}, f.name), h("code", { title: f.latex }, latexToPlain(f.latex)))))] : null,
      terms.length ? [h("h4", {}, `Key terms (${terms.length})`), h("dl", {}, terms.flatMap((g) => [h("dt", {}, g.term), h("dd", {}, g.definition)]))] : null,

      h("h4", {}, "Practise this topic"),
      h("div", { class: "mm-actions" },
        act("Make flashcards", () => api(`/api/courses/${courseId}/cards/generate`, { method: "POST", body: { topicIds: [t.id] } }), "Creating flashcards. Follow the progress in the box at the bottom left."),
        act("Quick quiz", () => api(`/api/courses/${courseId}/exams`, { method: "POST", body: { preset: "topic", topicId: t.id, difficulty: "exam", minutes: null } }), "Writing a mock exam on this topic. Find it in the Practice tab when it is done.")),
      msg);
  }

  function drawSide() {
    side.scrollTop = 0;
    if (selected && selected !== "_root") detail(selected);
    else overview();
  }

  const root = h("div", { class: "mm" }, stageWrap, side);
  // Fit once the map is on screen and has a size.
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    if (stage.clientWidth > 0 && !root._fitted) {
      root._fitted = true;
      fit();
    }
  }) : null;
  ro?.observe(stage);
  applyView();
  select(null);
  return root;
}
