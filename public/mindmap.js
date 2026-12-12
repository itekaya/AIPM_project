// Living Knowledge Atlas: interactive course topic graph with Constellation, DAG, and By-Week layouts,
// live Spotlight search, dual-BFS transitive Exam Study Path tracing, Architectural Medallion nodes,
// a 4-way Study Launchpad drawer, and zero-404 Course Reader integration for slides & Moodle notes.
import { api } from "./api.js";
import { explainError } from "./errors.js";
import { S } from "./strings.js";
import { renderTex } from "./markdown.js";
import { createCourseReader } from "./courseReader.js";
import { h, svg as s, segmented, masteryTone, launchWhiteboard, flash, eyebrow, led } from "./ui.js";

const M = () => S.lt.map;

const TONE_HEX = {
  strong: "#2a7b5b",
  review: "#b36b12",
  weak: "#c82323",
  unassessed: "#64748b",
  cobalt: "#2546a6"
};

const MASTERY_WORDS = {
  unassessed: "Not yet assessed",
  weak: "Needs work",
  review: "Getting there",
  strong: "Solid"
};

// Up to two concise lines for an SVG medallion label.
function wrap(text, max = 18) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines = [""];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (cur && (cur + " " + w).length > max) {
      if (lines.length === 2) {
        lines[1] = `${lines[1].slice(0, Math.max(1, max - 1))}…`;
        break;
      }
      lines.push(w);
    } else {
      lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
    }
  }
  return lines.map((l) => (l.length > max + 2 ? `${l.slice(0, max)}…` : l));
}

const pct = (x) => `${Math.round((Number(x) || 0) * 100)}%`;
const pageText = (r) => `p. ${r.pageFrom}${r.pageTo > r.pageFrom ? `–${r.pageTo}` : ""}`;
const norm = (str) => String(str || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const tokensOf = (str) => norm(str).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);

// Opens a slide or Moodle lecture note inside the shared zero-404 Course Reader modal.
function openReaderModal({ courseId, ref, openWhiteboard, go }) {
  let overlay = null;
  let reader = null;
  const close = () => {
    overlay?.remove();
    overlay = null;
    reader = null;
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e) => {
    if (!overlay) return;
    if (e.key === "Escape") { e.stopPropagation(); close(); }
    else if (e.key === "ArrowRight") reader?.next();
    else if (e.key === "ArrowLeft") reader?.prev();
  };
  reader = createCourseReader({
    getCourseId: () => courseId,
    onAsk: (r) => {
      close();
      const where = r.kind === "slide" ? `${r.documentTitle || "slide"} (p. ${r.page})` : (r.documentTitle || "these lecture notes");
      launchWhiteboard({
        courseId,
        prompt: `Help me understand the key ideas in ${where} step by step.`,
        mode: "ask",
        from: "map-reader",
        openWhiteboard,
        go
      });
    },
    onClose: close
  });
  overlay = h("div", { class: "modal-backdrop", onclick: (e) => e.target === overlay && close() },
    h("div", { class: "modal viewer reader-modal", role: "dialog", "aria-label": S.openSlide }, reader.el));
  document.body.append(overlay);
  document.addEventListener("keydown", onKey, true);
  reader.open(ref);
}

// Dual-direction BFS: returns { set: Set<id>, order: Array<{ id, dist }> } excluding startId.
function bfsReachable(startId, adj) {
  const visited = new Set([startId]);
  const order = [];
  const queue = [{ id: startId, dist: 0 }];
  while (queue.length) {
    const { id, dist } = queue.shift();
    for (const next of adj.get(id) || []) {
      if (visited.has(next)) continue;
      visited.add(next);
      order.push({ id: next, dist: dist + 1 });
      queue.push({ id: next, dist: dist + 1 });
    }
  }
  visited.delete(startId);
  return { set: visited, order };
}

// opts: { courseId, courseTitle, map, stats, mastery, masteryEvidence, titles, counts, studyPlan, cards, go, openWhiteboard, selectTab }
export function renderMindMap(opts) {
  const {
    courseId,
    courseTitle = "Course",
    map,
    stats,
    mastery = new Map(),
    masteryEvidence = new Map(),
    titles = new Map(),
    studyPlan = null,
    cards = [],
    go = null,
    openWhiteboard = null,
    selectTab = null
  } = opts;

  const topics = Array.isArray(map?.topics) ? map.topics : [];
  const byId = new Map(topics.map((t) => [t.id, t]));
  const prereqs = new Map(topics.map((t) => [t.id, (t.prerequisites || []).filter((p) => byId.has(p) && p !== t.id)]));
  const dependents = new Map(topics.map((t) => [t.id, []]));
  for (const [id, ps] of prereqs) for (const p of ps) dependents.get(p).push(id);
  const maxWeight = Math.max(0.0001, ...topics.map((t) => t.weight || 0));

  // Count due / total cards per topic for medallion micro-badges and launchpad smart state.
  const now = Date.now();
  const dueByTopic = new Map();
  const totalCardsByTopic = new Map();
  for (const c of cards || []) {
    if (!c?.topicId || c.suspended) continue;
    totalCardsByTopic.set(c.topicId, (totalCardsByTopic.get(c.topicId) || 0) + 1);
    if (!c.dueAt || c.dueAt <= now) {
      dueByTopic.set(c.topicId, (dueByTopic.get(c.topicId) || 0) + 1);
    }
  }

  // Topics featured in Today's Focus get a subtle pulsing halo.
  const focusTokens = (studyPlan?.todayFocus || []).map((it) => norm(it.title));
  const focusTopicIds = new Set();
  for (const t of topics) {
    const tn = norm(t.name);
    if (tn && focusTokens.some((ft) => ft.includes(tn))) focusTopicIds.add(t.id);
  }

  // Topological depth (cycle-safe longest prerequisite chain).
  const depth = new Map();
  const visiting = new Set();
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ps = prereqs.get(id) || [];
    const d = ps.length ? 1 + Math.max(...ps.map(depthOf)) : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  topics.forEach((t) => depthOf(t.id));
  const maxDepth = Math.max(0, ...topics.map((t) => depth.get(t.id) || 0));

  // Map topics to weeks for the "By Week" swimlane layout.
  function assignWeeks() {
    const spWeeks = Array.isArray(studyPlan?.weeks) && studyPlan.weeks.length ? studyPlan.weeks : [];
    const lanes = [];
    const topicWeek = new Map();

    if (spWeeks.length) {
      const weekDefs = spWeeks.map((w) => ({
        key: `w${w.weekNum}`,
        weekNum: w.weekNum,
        label: M().week(w.weekNum),
        sub: String(w.title || "").replace(/^Week\s+\d+\s*[:·-]\s*/i, "").trim(),
        topicNorms: (w.topics || []).map(norm),
        tokens: new Set(tokensOf(`${w.title || ""} ${(w.topics || []).join(" ")}`))
      }));
      for (const t of topics) {
        if (Number.isFinite(t.weekNum)) {
          const hit = weekDefs.find((w) => w.weekNum === t.weekNum);
          if (hit) { topicWeek.set(t.id, hit.key); continue; }
        }
        const tn = norm(t.name);
        const tToks = tokensOf(t.name);
        let best = null;
        let bestScore = 0;
        for (const w of weekDefs) {
          let sc = 0;
          if (w.topicNorms.some((wn) => wn && (wn === tn || wn.includes(tn) || tn.includes(wn)))) sc += 10;
          for (const tk of tToks) if (w.tokens.has(tk)) sc += 2;
          if (sc > bestScore) { bestScore = sc; best = w; }
        }
        if (best) topicWeek.set(t.id, best.key);
      }
      for (const w of weekDefs) {
        lanes.push({ key: w.key, label: w.label, sub: w.sub, ids: topics.filter((t) => topicWeek.get(t.id) === w.key).map((t) => t.id) });
      }
      const unscheduled = topics.filter((t) => !topicWeek.has(t.id)).map((t) => t.id);
      if (unscheduled.length) lanes.push({ key: "_unscheduled", label: M().noWeek, sub: "", ids: unscheduled });
      return lanes.filter((l) => l.ids.length > 0);
    }

    // Fallback: group by topological depth so By Week is always useful even without Moodle weeks.
    const sorted = [...topics].sort((a, b) => (depth.get(a.id) - depth.get(b.id)) || ((b.weight || 0) - (a.weight || 0)));
    const perWeek = Math.max(2, Math.ceil(sorted.length / Math.min(6, Math.max(2, maxDepth + 1))));
    for (let i = 0; i < sorted.length; i += perWeek) {
      const wn = Math.floor(i / perWeek) + 1;
      lanes.push({ key: `w${wn}`, label: M().week(wn), sub: "", ids: sorted.slice(i, i + perWeek).map((t) => t.id) });
    }
    return lanes;
  }

  // ---- nodes and edges ----
  const nodes = [{ id: "_root", root: true, r: 38, x: 0, y: 0, fixed: true }];
  for (const t of topics) {
    const r = Math.round(24 + 14 * Math.sqrt((t.weight || 0) / maxWeight));
    nodes.push({ id: t.id, topic: t, r, x: 0, y: 0 });
  }
  const node = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  for (const t of topics) {
    if (!prereqs.get(t.id).length) edges.push({ from: "_root", to: t.id, kind: "start" });
    for (const p of prereqs.get(t.id)) edges.push({ from: p, to: t.id, kind: "prereq" });
  }

  let layoutMode = "dag"; // "constellation" | "dag" | "week"
  let activeLanes = [];
  let selected = null;
  let traceMode = false;
  let spotlightQuery = "";

  // ---- layout engines ----
  function layoutConstellation() {
    activeLanes = [];
    const rootNode = node.get("_root");
    rootNode.x = 0;
    rootNode.y = 0;

    // Compact bounded rings (no exploding ringR = 200 + d * 170 on linear chains!).
    const isSparseChain = maxDepth >= 4 && topics.length <= maxDepth + 3;
    const rings = new Map();
    for (const t of topics) {
      const d = depth.get(t.id);
      if (!rings.has(d)) rings.set(d, []);
      rings.get(d).push(t.id);
    }

    if (isSparseChain) {
      const ordered = [...topics].sort((a, b) => depth.get(a.id) - depth.get(b.id));
      ordered.forEach((t, idx) => {
        const n = node.get(t.id);
        const rad = 124 + Math.sqrt(idx + 1) * 74;
        const ang = idx * 2.3999632 - Math.PI / 2;
        n.x = Math.cos(ang) * rad;
        n.y = Math.sin(ang) * rad;
        n.vx = 0;
        n.vy = 0;
      });
    } else {
      const ringR = (d) => 142 + Math.min(d, 3) * 98 + Math.max(0, d - 3) * 52;
      for (const [d, ids] of rings) {
        ids.forEach((id, i) => {
          const a = (2 * Math.PI * (i + 0.5)) / ids.length + d * 0.48 - Math.PI / 2;
          const n = node.get(id);
          n.x = Math.cos(a) * ringR(d);
          n.y = Math.sin(a) * ringR(d);
          n.vx = 0;
          n.vy = 0;
        });
      }
    }

    const maxBound = Math.min(540, 200 + Math.sqrt(Math.max(1, topics.length)) * 96);
    for (let it = 0; it < 180; it++) {
      const alpha = 1 - it / 180;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) { dx = Math.cos(i + j + 0.3); dy = Math.sin(i + j + 0.3); d2 = 1; }
          const d = Math.sqrt(d2);
          const min = a.r + b.r + 68;
          const f = (min * min * 0.92) / d2 + (d < min ? (min - d) * 0.28 : 0);
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          if (!a.fixed) { a.vx -= fx; a.vy -= fy; }
          if (!b.fixed) { b.vx += fx; b.vy += fy; }
        }
      }
      for (const e of edges) {
        const a = node.get(e.from);
        const b = node.get(e.to);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const rest = a.r + b.r + (e.kind === "start" ? 130 : 106);
        const f = (d - rest) * 0.024;
        if (!a.fixed) { a.vx += (dx / d) * f; a.vy += (dy / d) * f; }
        b.vx -= (dx / d) * f;
        b.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        if (n.fixed) continue;
        // Gentle centering pull so no node escapes the frame.
        const dist = Math.hypot(n.x, n.y) || 1;
        if (dist > maxBound) {
          n.vx -= (n.x / dist) * (dist - maxBound) * 0.08;
          n.vy -= (n.y / dist) * (dist - maxBound) * 0.08;
        }
        n.x += n.vx * (0.12 + alpha * 0.3);
        n.y += n.vy * (0.12 + alpha * 0.3);
        n.vx *= 0.58;
        n.vy *= 0.58;
      }
    }
  }

  function layoutDag() {
    activeLanes = [];
    const layers = new Map();
    for (const t of topics) {
      const d = depth.get(t.id);
      if (!layers.has(d)) layers.set(d, []);
      layers.get(d).push(t.id);
    }
    const maxL = Math.max(0, ...layers.keys());
    const maxLayerSize = Math.max(1, ...[...layers.values()].map((ids) => ids.length));
    const staggerChain = topics.length >= 4 && maxL >= 3 && maxLayerSize <= 2;
    // Gently stagger long narrow prerequisite chains vertically so medallions stay larger and fill the canvas harmoniously.
    const colGap = staggerChain
      ? (maxL >= 5 ? 154 : 168)
      : (maxL > 5 ? 168 : Math.max(175, Math.min(220, 860 / Math.max(1, maxL + 1))));
    const rowGap = 118;

    const rootNode = node.get("_root");
    rootNode.x = -colGap * 0.92;
    rootNode.y = 0;

    for (let d = 0; d <= maxL; d++) {
      const ids = layers.get(d) || [];
      // Order by barycenter of prerequisites to reduce crossings.
      ids.sort((a, b) => {
        if (d === 0) return (byId.get(b)?.weight || 0) - (byId.get(a)?.weight || 0);
        const avgY = (id) => {
          const ps = prereqs.get(id) || [];
          return ps.length ? ps.reduce((sum, p) => sum + (node.get(p)?.y || 0), 0) / ps.length : 0;
        };
        return avgY(a) - avgY(b) || (byId.get(b)?.weight || 0) - (byId.get(a)?.weight || 0);
      });
      const half = (ids.length - 1) / 2;
      ids.forEach((id, idx) => {
        const n = node.get(id);
        n.x = d * colGap;
        n.y = staggerChain && ids.length === 1
          ? (d % 2 === 0 ? -62 : 62)
          : (idx - half) * rowGap;
      });
    }
  }

  function layoutByWeek() {
    const lanes = assignWeeks();
    const colGap = 216;
    const rowGap = 118;
    const laneW = 190;
    const topY = 82;
    const maxRows = Math.max(1, ...lanes.map((l) => l.ids.length));
    const laneH = Math.max(240, topY + maxRows * rowGap + 30);

    activeLanes = lanes.map((lane, ci) => {
      const cx = ci * colGap;
      lane.ids.sort((a, b) => (depth.get(a) - depth.get(b)) || ((byId.get(b)?.weight || 0) - (byId.get(a)?.weight || 0)));
      lane.ids.forEach((id, ri) => {
        const n = node.get(id);
        n.x = cx;
        n.y = topY + ri * rowGap + 24;
      });
      return { ...lane, x: cx - laneW / 2, y: 0, w: laneW, h: laneH, cx };
    });

    const rootNode = node.get("_root");
    rootNode.x = -colGap;
    rootNode.y = laneH / 2;
  }

  function computeLayout() {
    if (layoutMode === "constellation") layoutConstellation();
    else if (layoutMode === "week") layoutByWeek();
    else layoutDag();
  }
  computeLayout();

  // ---- SVG setup ----
  const defs = s("defs", {},
    s("filter", { id: "mm-shadow", x: "-25%", y: "-25%", width: "150%", height: "150%" },
      s("feDropShadow", { dx: 0, dy: 2, stdDeviation: 3.5, "flood-color": "#141413", "flood-opacity": "0.10" })),
    s("marker", { id: "mm-arrow", viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 6.5, markerHeight: 6.5, orient: "auto-start-reverse" },
      s("path", { d: "M0 1.2L9.5 5L0 8.8z", fill: "#9c9991" })),
    s("marker", { id: "mm-arrow-hi", viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
      s("path", { d: "M0 1.2L9.5 5L0 8.8z", fill: "#2546a6" })),
    s("marker", { id: "mm-arrow-down", viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
      s("path", { d: "M0 1.2L9.5 5L0 8.8z", fill: "#2a7b5b" })));

  const laneLayer = s("g", { class: "mm-lanes" });
  const edgeLayer = s("g", { class: "mm-edges" });
  const nodeLayer = s("g", { class: "mm-nodes" });
  const view = s("g", {}, laneLayer, edgeLayer, nodeLayer);
  const svgEl = s("svg", { class: "mm-svg", role: "img", "aria-label": `Knowledge Atlas of ${courseTitle}` }, defs, view);

  let tx = 0;
  let ty = 0;
  let k = 1;
  let fitK = 1;
  let animRaf = 0;
  let userMoved = false;

  const cancelAnim = () => {
    if (animRaf) { cancelAnimationFrame(animRaf); animRaf = 0; }
  };
  const applyView = () => view.setAttribute("transform", `translate(${tx} ${ty}) scale(${k})`);

  // Swimlanes for By-Week view
  function renderLanes() {
    laneLayer.replaceChildren();
    if (layoutMode !== "week" || !activeLanes.length) return;
    for (const lane of activeLanes) {
      const g = s("g", { class: "mm-lane" });
      g.append(...[
        s("rect", { class: "mm-lane-bg", x: lane.x, y: lane.y, width: lane.w, height: lane.h, rx: 12, fill: "rgba(255,255,255,0.58)", stroke: "rgba(20,20,19,0.09)" }),
        s("text", { class: "mm-lane-head", x: lane.cx, y: lane.y + 24, "text-anchor": "middle" }, lane.label.toUpperCase()),
        lane.sub ? s("text", { class: "mm-lane-sub", x: lane.cx, y: lane.y + 42, "text-anchor": "middle" }, lane.sub.length > 22 ? `${lane.sub.slice(0, 21)}…` : lane.sub) : null
      ].filter(Boolean));
      laneLayer.append(g);
    }
  }

  // Curved Bézier edges with subtle halo for clean line crossings
  const edgeEls = edges.map((e) => {
    const halo = s("path", { class: `mm-edge-halo ${e.kind}`, fill: "none" });
    const path = s("path", { class: `mm-edge ${e.kind}`, fill: "none", "marker-end": e.kind === "prereq" ? "url(#mm-arrow)" : "" });
    edgeLayer.append(halo, path);
    return { e, path, halo };
  });

  function edgePathD(a, b, kind) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const startPad = a.r + 2;
    const endPad = b.r + (kind === "prereq" ? 7 : 3);

    if (layoutMode === "dag" || layoutMode === "week") {
      if (dx > 28) {
        const x1 = a.x + startPad;
        const y1 = a.y;
        const x2 = b.x - endPad;
        const y2 = b.y;
        const mx = x1 + (x2 - x1) * 0.5;
        return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      }
      if (Math.abs(dx) <= 28) {
        // Same column vertical/stacked prerequisite: smooth side bow.
        const sign = dy >= 0 ? 1 : -1;
        const x1 = a.x + startPad * 0.72;
        const y1 = a.y + sign * startPad * 0.68;
        const x2 = b.x + endPad * 0.72;
        const y2 = b.y - sign * endPad * 0.68;
        const bow = Math.max(48, Math.min(92, Math.abs(dy) * 0.42));
        return `M ${x1} ${y1} C ${a.x + bow} ${y1}, ${b.x + bow} ${y2}, ${x2} ${y2}`;
      }
      // Backward cross-week / feedback edge: gentle overhead arch.
      const x1 = a.x;
      const y1 = a.y - startPad;
      const x2 = b.x;
      const y2 = b.y - endPad;
      const archY = Math.min(y1, y2) - Math.max(46, Math.min(110, Math.abs(dx) * 0.22));
      return `M ${x1} ${y1} C ${x1} ${archY}, ${x2} ${archY}, ${x2} ${y2}`;
    }

    // Constellation: gentle quadratic curve bowed perpendicular to chord.
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;
    const bow = kind === "start" ? 10 : Math.min(28, dist * 0.12);
    const x1 = a.x + ux * startPad;
    const y1 = a.y + uy * startPad;
    const x2 = b.x - ux * endPad;
    const y2 = b.y - uy * endPad;
    const cx = (x1 + x2) / 2 + nx * bow;
    const cy = (y1 + y2) / 2 + ny * bow;
    return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
  }

  function placeEdges() {
    const hideRoot = layoutMode === "week";
    for (const { e, path, halo } of edgeEls) {
      const hidden = hideRoot && e.kind === "start";
      path.style.display = hidden ? "none" : "";
      halo.style.display = hidden ? "none" : "";
      if (hidden) continue;
      const d = edgePathD(node.get(e.from), node.get(e.to), e.kind);
      path.setAttribute("d", d);
      halo.setAttribute("d", d);
    }
  }

  // ---- Architectural Medallion nodes ----
  for (const n of nodes) {
    const g = s("g", { class: `mm-node${n.root ? " root" : ""}`, "data-id": n.id, tabindex: 0, role: "button" });
    if (n.root) {
      g.append(s("circle", { r: n.r, class: "mm-root-circle", fill: "#141413", filter: "url(#mm-shadow)" }));
      wrap(courseTitle, 13).forEach((line, i, all) => g.append(s("text", {
        class: "mm-root-text",
        fill: "#FFFFFF",
        stroke: "none",
        y: (i - (all.length - 1) / 2) * 13 + 4,
        "text-anchor": "middle"
      }, line)));
      g.append(s("title", {}, `${courseTitle}: ${topics.length} topics. Click for overview.`));
    } else {
      const t = n.topic;
      const m = mastery.get(t.id);
      const assessed = m !== undefined && Number.isFinite(Number(m));
      const score = assessed ? Math.max(0, Math.min(1, Number(m))) : 0;
      const tone = masteryTone(m, { assessed });
      const toneColor = TONE_HEX[tone] || TONE_HEX.unassessed;
      const evidence = Number(masteryEvidence.get(t.id) || (assessed ? 1 : 0));
      const circ = 2 * Math.PI * n.r;

      if (focusTopicIds.has(t.id)) {
        g.append(s("circle", { r: n.r + 7, class: "mm-focus-halo", fill: "none", stroke: "#2546a6", "stroke-width": 1.5, "stroke-opacity": 0.35 }));
      }
      // Crisp white architectural medallion surface
      g.append(s("circle", { r: n.r, class: `mm-bubble mm-medallion tone-${tone}`, fill: "#FFFFFF", stroke: "rgba(20,20,19,0.09)", "stroke-width": 1, filter: "url(#mm-shadow)" }));
      // Outer radial mastery SVG arc (calm slate dashed ring when unassessed — never red!)
      g.append(s("circle", { r: n.r, class: "mm-arc-track", fill: "none", stroke: "rgba(20,20,19,0.08)", "stroke-width": 3 }));
      if (!assessed) {
        g.append(s("circle", {
          r: n.r, class: "mm-arc mm-arc-unassessed", fill: "none",
          stroke: TONE_HEX.unassessed, "stroke-width": 2.4, "stroke-dasharray": "4 4"
        }));
      } else {
        g.append(s("circle", {
          r: n.r, class: `mm-arc mm-arc-${tone}`, fill: "none",
          stroke: toneColor, "stroke-width": 3.5, "stroke-linecap": "round",
          "stroke-dasharray": `${(circ * Math.max(0.06, score)).toFixed(2)} ${circ.toFixed(2)}`,
          transform: "rotate(-90)"
        }));
      }

      // Inner numeric readout (mastery % if assessed, else exam weight %)
      g.append(s("text", { class: "mm-pct", stroke: "none", "text-anchor": "middle", y: n.r >= 28 ? 2 : 4 }, assessed ? pct(score) : pct(t.weight || 0)));

      // Evidence confidence pips (3 tiny pips inside bottom rim)
      if (n.r >= 26) {
        const pipY = n.r - 10;
        const filled = Math.min(3, Math.max(0, Math.round(evidence)));
        for (let pi = 0; pi < 3; pi++) {
          const px = (pi - 1) * 6;
          g.append(s("circle", {
            class: `mm-ev-pip${pi < filled ? " on" : ""}`,
            cx: px, cy: pipY, r: 1.8,
            fill: pi < filled ? toneColor : "rgba(20,20,19,0.14)",
            stroke: "none"
          }));
        }
      }

      // Compact cobalt due-cards badge at top-right when flashcards are due
      const dueCnt = dueByTopic.get(t.id) || 0;
      if (dueCnt > 0) {
        const bx = n.r * 0.72;
        const by = -n.r * 0.72;
        const badgeText = dueCnt > 9 ? "9+" : String(dueCnt);
        g.append(
          s("circle", { class: "mm-due-dot", cx: bx, cy: by, r: 9, fill: "#2546a6", stroke: "#ffffff", "stroke-width": 1.5 }),
          s("text", { class: "mm-due-num", x: bx, y: by + 3.2, "text-anchor": "middle", fill: "#ffffff", stroke: "none", "font-size": 9, "font-weight": 600 }, badgeText)
        );
      }

      wrap(t.name, 19).forEach((line, i) => g.append(s("text", {
        class: "mm-label",
        "text-anchor": "middle",
        y: n.r + 16 + i * 13
      }, line)));

      g.append(s("title", {}, `${t.name}: ${pct(t.weight || 0)} course weight, ${assessed ? `mastery ${pct(score)}` : M().unassessed}. Click for study launchpad.`));
    }
    n.el = g;
    nodeLayer.append(g);
  }

  function placeNodes() {
    const hideRoot = layoutMode === "week";
    for (const n of nodes) {
      if (n.root) n.el.style.display = hideRoot ? "none" : "";
      n.el.setAttribute("transform", `translate(${n.x} ${n.y})`);
    }
    renderLanes();
    placeEdges();
  }
  placeNodes();

  // ---- spotlight search index ----
  const searchBlob = new Map();
  for (const t of topics) {
    const fText = (map.formulas || []).filter((f) => f.topicId === t.id).map((f) => `${f.name} ${f.latex}`).join(" ");
    const gText = (map.glossary || []).filter((g) => g.topicId === t.id).map((g) => `${g.term} ${g.definition}`).join(" ");
    searchBlob.set(t.id, norm(`${t.name} ${t.summary || ""} ${fText} ${gText}`));
  }

  // ---- selection, spotlight & dual-BFS study path visuals ----
  function refreshVisualState() {
    const q = norm(spotlightQuery.trim());
    const matches = q ? new Set(topics.filter((t) => searchBlob.get(t.id).includes(q)).map((t) => t.id)) : null;

    let upSet = null;
    let downSet = null;
    const nearSet = new Set();

    if (selected && selected !== "_root") {
      nearSet.add(selected);
      if (traceMode) {
        upSet = bfsReachable(selected, prereqs).set;
        downSet = bfsReachable(selected, dependents).set;
        upSet.forEach((x) => nearSet.add(x));
        downSet.forEach((x) => nearSet.add(x));
      } else {
        (prereqs.get(selected) || []).forEach((p) => nearSet.add(p));
        (dependents.get(selected) || []).forEach((d) => nearSet.add(d));
      }
    }

    const hasFocus = Boolean(selected && selected !== "_root");

    for (const n of nodes) {
      const isSel = n.id === selected;
      const isUp = Boolean(upSet && upSet.has(n.id));
      const isDown = Boolean(downSet && downSet.has(n.id));
      const isMatch = Boolean(matches && !n.root && matches.has(n.id));

      let dim = false;
      if (matches) {
        dim = n.root ? true : !isMatch;
      } else if (hasFocus) {
        dim = !nearSet.has(n.id);
      }

      n.el.classList.toggle("selected", isSel);
      n.el.classList.toggle("trace-up", isUp);
      n.el.classList.toggle("trace-down", isDown);
      n.el.classList.toggle("spotlight-match", isMatch);
      n.el.classList.toggle("dim", dim);
    }

    for (const { e, path, halo } of edgeEls) {
      let hiUp = false;
      let hiDown = false;
      let hiDirect = false;
      if (hasFocus) {
        if (traceMode) {
          const inUp = (id) => id === selected || upSet.has(id);
          const inDown = (id) => id === selected || downSet.has(id);
          // Edge lies on upstream chain into selected: both endpoints in (upSet U {selected}) and target != upSet-only outside chain.
          if (e.kind === "prereq" && upSet.has(e.from) && inUp(e.to)) hiUp = true;
          else if (e.kind === "prereq" && inDown(e.from) && downSet.has(e.to)) hiDown = true;
        } else if (e.from === selected || e.to === selected) {
          hiDirect = true;
        }
      }
      const on = hiUp || hiDown || hiDirect;
      const dim = matches
        ? !(matches.has(e.from) || matches.has(e.to))
        : (hasFocus && !on);

      path.classList.toggle("hi", on);
      path.classList.toggle("trace-up", hiUp);
      path.classList.toggle("trace-down", hiDown);
      path.classList.toggle("dim", dim);
      halo.classList.toggle("dim", dim);
      if (e.kind === "prereq") {
        path.setAttribute("marker-end", hiDown ? "url(#mm-arrow-down)" : (hiUp || hiDirect) ? "url(#mm-arrow-hi)" : "url(#mm-arrow)");
      }
    }

    traceBtn.setAttribute("aria-pressed", String(traceMode));
    traceBtn.classList.toggle("active", traceMode);
    traceBtn.textContent = traceMode ? M().traceOff : M().trace;
    if (spotlightMeta) {
      spotlightMeta.hidden = !matches;
      if (matches) spotlightMeta.textContent = `${matches.size}/${topics.length}`;
    }
    traceLegend.hidden = !(traceMode && hasFocus);
  }

  function select(id, { pan = false } = {}) {
    selected = id;
    refreshVisualState();
    drawSide();
    if (pan && id && node.has(id)) panToNode(node.get(id));
  }

  // ---- pan, zoom, drag, smooth camera ----
  const stage = h("div", { class: "mm-stage" }, svgEl);

  function visibleNodes() {
    return layoutMode === "week" ? nodes.filter((n) => !n.root) : nodes;
  }

  function fit() {
    cancelAnim();
    const w = stage.clientWidth || 720;
    const hgt = stage.clientHeight || 560;
    const list = visibleNodes();
    if (!list.length) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x - n.r - 58);
      maxX = Math.max(maxX, n.x + n.r + 58);
      minY = Math.min(minY, n.y - n.r - 54);
      maxY = Math.max(maxY, n.y + n.r + 74);
    }
    if (layoutMode === "week" && activeLanes.length) {
      for (const l of activeLanes) {
        minX = Math.min(minX, l.x - 16);
        maxX = Math.max(maxX, l.x + l.w + 16);
        minY = Math.min(minY, l.y - 14);
        maxY = Math.max(maxY, l.y + l.h + 16);
      }
    }
    const padTop = 54;
    const padBottom = 54;
    const padSide = 44;
    const availW = Math.max(160, w - padSide * 2);
    const availH = Math.max(160, hgt - padTop - padBottom);
    const rawK = Math.min(availW / Math.max(1, maxX - minX), availH / Math.max(1, maxY - minY));
    k = Math.max(0.45, Math.min(1.25, rawK));
    fitK = k;
    tx = padSide + availW / 2 - ((minX + maxX) / 2) * k;
    ty = padTop + availH / 2 - ((minY + maxY) / 2) * k;
    userMoved = false;
    applyView();
  }

  function panToNode(n) {
    cancelAnim();
    userMoved = true;
    const w = stage.clientWidth || 720;
    const hgt = stage.clientHeight || 560;
    const targetK = Math.max(0.75, Math.min(1.35, k));
    const targetTx = w / 2 - n.x * targetK;
    const targetTy = hgt / 2 - n.y * targetK;
    const x0 = tx;
    const y0 = ty;
    const k0 = k;
    const t0 = performance.now();
    const dur = 280;
    const step = (nowTs) => {
      const u = Math.min(1, (nowTs - t0) / dur);
      const ease = 1 - Math.pow(1 - u, 3);
      tx = x0 + (targetTx - x0) * ease;
      ty = y0 + (targetTy - y0) * ease;
      k = k0 + (targetK - k0) * ease;
      applyView();
      if (u < 1) animRaf = requestAnimationFrame(step);
      else animRaf = 0;
    };
    animRaf = requestAnimationFrame(step);
  }

  // Fixed zoomAt clamp: never snaps inward on zoom out!
  const zoomAt = (px, py, factor) => {
    cancelAnim();
    userMoved = true;
    const minK = Math.min(0.45, fitK * 0.8);
    const nk = Math.max(minK, Math.min(2.6, k * factor));
    tx = px - ((px - tx) / k) * nk;
    ty = py - ((py - ty) / k) * nk;
    k = nk;
    applyView();
  };

  const local = (e) => {
    const r = svgEl.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  svgEl.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [x, y] = local(e);
    zoomAt(x, y, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  let drag = null;
  svgEl.addEventListener("pointerdown", (e) => {
    cancelAnim();
    const g = e.target.closest?.(".mm-node");
    const [x, y] = local(e);
    drag = { id: g?.dataset.id ?? null, x0: x, y0: y, tx0: tx, ty0: ty, moved: false, n: g ? node.get(g.dataset.id) : null };
    if (drag.n) { drag.nx0 = drag.n.x; drag.ny0 = drag.n.y; }
    svgEl.setPointerCapture(e.pointerId);
  });
  svgEl.addEventListener("pointermove", (e) => {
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
      userMoved = true;
      tx = drag.tx0 + dx;
      ty = drag.ty0 + dy;
      applyView();
    }
  });
  const endDrag = () => {
    if (drag && !drag.moved) {
      const nextId = drag.id && drag.id === selected ? null : drag.id;
      if (!nextId) traceMode = false;
      select(nextId);
    }
    drag = null;
  };
  svgEl.addEventListener("pointerup", endDrag);
  svgEl.addEventListener("pointercancel", () => (drag = null));
  svgEl.addEventListener("keydown", (e) => {
    const g = e.target.closest?.(".mm-node");
    if (g && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      select(g.dataset.id, { pan: true });
    }
  });

  // ---- Atlas Cockpit Toolbar ----
  const layoutSwitch = segmented([
    { value: "constellation", label: M().layouts.constellation },
    { value: "dag", label: "DAG" },
    { value: "week", label: M().layouts.week }
  ], layoutMode, (next) => {
    layoutMode = next;
    computeLayout();
    placeNodes();
    fit();
  }, { label: M().layoutLabel, className: "mm-layout-switch" });

  const spotlightMeta = h("span", { class: "mm-spotlight-count mono", hidden: true });
  const spotlightInput = h("input", {
    type: "search",
    class: "mm-spotlight",
    placeholder: M().spotlight,
    "aria-label": M().spotlight,
    oninput: (e) => {
      spotlightQuery = e.target.value;
      refreshVisualState();
    },
    onkeydown: (e) => {
      if (e.key === "Escape") {
        spotlightInput.value = "";
        spotlightQuery = "";
        refreshVisualState();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const q = norm(spotlightQuery.trim());
        const first = q ? topics.find((t) => searchBlob.get(t.id).includes(q)) : null;
        if (first) select(first.id, { pan: true });
      }
    }
  });

  function pickDefaultTraceTarget() {
    // Prefer weakest assessed topic, else highest-weight topic that has prerequisites, else top-weight topic.
    const assessedWeak = topics.filter((t) => mastery.has(t.id)).sort((a, b) => mastery.get(a.id) - mastery.get(b.id));
    if (assessedWeak.length) return assessedWeak[0].id;
    const withPrereqs = topics.filter((t) => (prereqs.get(t.id) || []).length > 0).sort((a, b) => (b.weight || 0) - (a.weight || 0));
    if (withPrereqs.length) return withPrereqs[0].id;
    return topics[0]?.id || null;
  }

  const traceBtn = h("button", {
    type: "button",
    class: "btn small mm-trace-btn",
    "aria-pressed": "false",
    onclick: () => {
      traceMode = !traceMode;
      if (traceMode && (!selected || selected === "_root")) {
        const target = pickDefaultTraceTarget();
        if (target) selected = target;
      }
      refreshVisualState();
      drawSide();
      if (traceMode && selected && node.has(selected)) panToNode(node.get(selected));
    }
  }, M().trace);

  const traceLegend = h("div", { class: "mm-trace-legend", hidden: true },
    led("cobalt"), " ", M().traceNote);

  const toolbar = h("div", { class: "mm-toolbar" },
    layoutSwitch,
    h("div", { class: "mm-spotlight-wrap" }, spotlightInput, spotlightMeta),
    traceBtn);

  const controls = h("div", { class: "mm-controls" },
    h("button", { type: "button", class: "btn small", "aria-label": "Zoom in", onclick: () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.25) }, "+"),
    h("button", { type: "button", class: "btn small", "aria-label": "Zoom out", onclick: () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.25) }, "−"),
    h("button", { type: "button", class: "btn small", onclick: fit }, "Fit"),
    h("button", { type: "button", class: "btn small", title: "Reset node positions", onclick: () => { computeLayout(); placeNodes(); fit(); } }, "Reset"));
  stage.append(controls, traceLegend);

  const stageWrap = h("div", { class: "mm-stage-wrap" },
    toolbar,
    stage,
    h("div", { class: "mm-footer" }, "Scroll to zoom · Drag to pan or arrange · Click any medallion for its 4-way Study Launchpad"));

  // ---- side launchpad drawer ----
  const side = h("aside", { class: "mm-side" });
  const fill = (...items) => side.replaceChildren(...items.flat(Infinity).filter(Boolean));
  const chip = (id, extraClass = "") => h("button", {
    type: "button",
    class: `mm-chip ${extraClass}`.trim(),
    onclick: () => select(id, { pan: true })
  }, byId.get(id)?.name || id);
  const docTitle = (id) => titles.get(id) || "Lecture";

  function legend() {
    const row = (swatch, text) => h("li", {}, swatch, h("span", {}, text));
    const dot = (c) => h("i", { class: "mm-dot", style: `background:${c}` });
    return h("ul", { class: "mm-legend" },
      row(h("i", { class: "mm-dot size" }), "Medallion radius reflects exam weight (past exams, exercises, and slides)."),
      row(h("span", { class: "mm-dots" }, dot(TONE_HEX.strong), dot(TONE_HEX.review), dot(TONE_HEX.weak), dot(TONE_HEX.unassessed)), "Outer radial arc shows mastery: emerald solid, ochre review, vermilion gap, dashed slate unassessed."),
      row(h("i", { class: "mm-arrow-sample" }, "→"), "Curved arrow A → B means master A before B. Toggle Trace Study Path to illuminate full prerequisite chains."));
  }

  function overview() {
    const top = [...topics].sort((a, b) => (b.weight || 0) - (a.weight || 0)).slice(0, 5);
    const weak = topics.filter((t) => mastery.has(t.id) && mastery.get(t.id) < 0.6).sort((a, b) => mastery.get(a.id) - mastery.get(b.id)).slice(0, 5);
    fill(
      eyebrow("KNOWLEDGE ATLAS"),
      h("h3", {}, courseTitle),
      h("p", { class: "card-sub" }, `${topics.length} topics · ${edges.filter((e) => e.kind === "prereq").length} prerequisite links. Click a medallion to open its 4-way Study Launchpad.`),
      h("h4", {}, "How to read the atlas"), legend(),
      h("h4", {}, "Highest exam weight"), h("div", { class: "mm-chips" }, top.map((t) => chip(t.id))),
      weak.length ? [h("h4", {}, "Priority review"), h("div", { class: "mm-chips" }, weak.map((t) => chip(t.id)))] : null);
  }

  function weightExplanation(t) {
    const st = stats?.byTopic?.[t.id] || { pastExam: 0, exercises: 0, slidePages: 0 };
    const tot = stats?.totals || { pastExam: 0, exercises: 0, slidePages: 0 };
    const lines = [];
    if (stats?.basis === "past_exams") {
      lines.push(`Past-exam questions: ${st.pastExam} of ${tot.pastExam} (60%)`);
      lines.push(`Exercises: ${st.exercises} of ${tot.exercises} (30%)`);
      lines.push(`Slide pages: ${st.slidePages} of ${tot.slidePages} (10%)`);
    } else if (stats?.basis === "exercises") {
      lines.push(`Exercises: ${st.exercises} of ${tot.exercises} (75%)`);
      lines.push(`Slide pages: ${st.slidePages} of ${tot.slidePages} (25%)`);
    } else {
      lines.push(`Slide coverage: ${st.slidePages} of ${tot.slidePages} pages`);
    }
    return lines;
  }

  function detail(id) {
    const t = byId.get(id);
    if (!t) return overview();
    const m = mastery.get(t.id);
    const assessed = m !== undefined && Number.isFinite(Number(m));
    const tone = masteryTone(m, { assessed });
    const ev = Number(masteryEvidence.get(t.id) || 0);
    const dueCnt = dueByTopic.get(t.id) || 0;
    const totalCards = totalCardsByTopic.get(t.id) || 0;
    const msg = h("div", { class: "mm-action-msg" });
    const formulas = (map.formulas || []).filter((f) => f.topicId === t.id);
    const terms = (map.glossary || []).filter((g) => g.topicId === t.id);
    const refs = t.slideRefs || [];

    // Transitive path preview for breadcrumb when Trace mode is active
    const up = bfsReachable(t.id, prereqs);
    const down = bfsReachable(t.id, dependents);
    const orderedUpstream = [...up.set].sort((a, b) => depth.get(a) - depth.get(b));
    const orderedDownstream = [...down.set].sort((a, b) => depth.get(a) - depth.get(b));

    const openWbBtn = h("button", {
      type: "button",
      class: "btn primary small mm-launch-btn",
      onclick: () => launchWhiteboard({
        courseId,
        prompt: M().askPrompt(t.name),
        mode: "ask",
        topicId: t.id,
        topicName: t.name,
        from: "map",
        openWhiteboard,
        go
      })
    }, "Open on Whiteboard");

    const explainBtn = h("button", {
      type: "button",
      class: "btn small mm-launch-btn",
      onclick: () => launchWhiteboard({
        courseId,
        prompt: "",
        mode: "explain",
        topicId: t.id,
        topicName: t.name,
        from: "map",
        openWhiteboard,
        go
      })
    }, "Explain to Prof Hoo");

    const cardsBtn = h("button", {
      type: "button",
      class: "btn small mm-launch-btn",
      onclick: async (evObj) => {
        const btn = evObj.currentTarget;
        btn.disabled = true;
        try {
          await api(`/api/courses/${courseId}/cards/generate`, { method: "POST", body: { topicIds: [t.id] } });
          flash(M().cardsMade);
          msg.replaceChildren(
            h("p", { class: "card-sub" }, M().cardsMade, " ",
              h("a", { class: "mm-inline-link", href: `review.html#c=${courseId}&topicId=${encodeURIComponent(t.id)}` }, M().openReview)));
        } catch (e) {
          msg.replaceChildren(h("p", { class: "view-error" }, explainError(e)));
        } finally {
          btn.disabled = false;
        }
      }
    }, totalCards > 0 ? `Make Flashcards (${totalCards})` : "Make Flashcards");

    const quizBtn = h("button", {
      type: "button",
      class: "btn small mm-launch-btn",
      onclick: async (evObj) => {
        const btn = evObj.currentTarget;
        btn.disabled = true;
        try {
          await api(`/api/courses/${courseId}/exams`, {
            method: "POST",
            body: { preset: "topic", topicId: t.id, difficulty: "exam", minutes: null }
          });
          flash(`Generating Quick Topic Quiz for ${t.name}…`);
          msg.replaceChildren(
            h("p", { class: "card-sub" }, "Generating a verified topic quiz. ",
              h("button", {
                type: "button",
                class: "btn small link mm-inline-link",
                onclick: () => (selectTab ? selectTab("practice") : go ? go(`#/c/${courseId}/practice`) : (location.hash = `#/c/${courseId}/practice`))
              }, "Open Practice Studio →")));
        } catch (e) {
          msg.replaceChildren(h("p", { class: "view-error" }, explainError(e)));
        } finally {
          btn.disabled = false;
        }
      }
    }, "Quick Topic Quiz");

    const tracePathCard = (orderedUpstream.length || orderedDownstream.length)
      ? h("div", { class: `mm-path-box${traceMode ? " active" : ""}` },
        h("div", { class: "mm-path-head" },
          eyebrow("EXAM STUDY PATH"),
          h("button", {
            type: "button",
            class: "btn small",
            onclick: () => {
              traceMode = !traceMode;
              refreshVisualState();
              drawSide();
            }
          }, traceMode ? M().traceOff : M().trace)),
        h("div", { class: "mm-path-trail" },
          orderedUpstream.map((uid) => [chip(uid, "up"), h("span", { class: "mm-path-arrow", "aria-hidden": "true" }, "→")]),
          h("span", { class: "mm-path-current" }, t.name),
          orderedDownstream.length ? [h("span", { class: "mm-path-arrow", "aria-hidden": "true" }, "→"), orderedDownstream.slice(0, 4).map((did) => chip(did, "down"))] : null))
      : null;

    const readerBtn = (label, ref) => h("button", {
      type: "button",
      class: "btn small mm-ref-btn",
      onclick: () => openReaderModal({ courseId, ref, openWhiteboard, go })
    }, label);

    fill(
      h("button", { type: "button", class: "btn small link", onclick: () => { traceMode = false; select(null); } }, "← Back to overview"),
      eyebrow(`TOPIC · ${pct(t.weight || 0)} EXAM WEIGHT`),
      h("h3", {}, t.name),
      h("p", { class: `mm-mastery tone-${tone}` },
        h("i", { class: "mm-dot", style: `background:${TONE_HEX[tone]}` }),
        assessed ? `Mastery ${pct(m)} · ${MASTERY_WORDS[tone]}${ev ? ` (${ev} check${ev === 1 ? "" : "s"})` : ""}` : M().unassessed),
      t.summary ? h("p", { class: "mm-summary" }, t.summary) : null,

      // 4-Way Study Launchpad
      h("h4", {}, "Study Launchpad"),
      h("div", { class: "mm-launchpad" }, openWbBtn, explainBtn, cardsBtn, quizBtn),
      dueCnt > 0 ? h("a", { class: "btn small mm-due-review-link", href: `review.html#c=${courseId}&topicId=${encodeURIComponent(t.id)}` },
        led("cobalt"), ` Review ${dueCnt} due card${dueCnt === 1 ? "" : "s"} →`) : null,
      msg,

      tracePathCard,

      h("h4", {}, "Exam weight"),
      h("div", { class: "mm-weight" }, h("span", { style: `width:${Math.max(4, Math.round(((t.weight || 0) / maxWeight) * 100))}%` })),
      h("ul", { class: "mm-calc" }, weightExplanation(t).map((l) => h("li", {}, l))),

      prereqs.get(t.id).length ? [h("h4", {}, "Learn first"), h("div", { class: "mm-chips" }, prereqs.get(t.id).map((pid) => chip(pid, "up")))] : null,
      dependents.get(t.id).length ? [h("h4", {}, "Unlocks next"), h("div", { class: "mm-chips" }, dependents.get(t.id).map((did) => chip(did, "down")))] : null,

      (refs.length || t.docs?.length) ? [
        h("h4", {}, "Where it is taught"),
        refs.length ? h("ul", { class: "mm-refs" }, refs.map((r) => h("li", {},
          readerBtn(`${docTitle(r.documentId)} · ${pageText(r)}`, { documentId: r.documentId, page: r.pageFrom, documentTitle: docTitle(r.documentId) })))) : null,
        t.docs?.length ? h("div", { class: "mm-chips" }, t.docs.map((d) =>
          readerBtn(`Lecture notes: ${docTitle(d)}`, { documentId: d, page: 1, documentTitle: docTitle(d) }))) : null
      ] : null,

      formulas.length ? [
        h("h4", {}, `Formulas (${formulas.length})`),
        h("ul", { class: "mm-formulas" }, formulas.map((f) => h("li", {},
          h("strong", {}, f.name),
          h("div", { class: "mm-formula-tex", title: f.latex, html: renderTex(f.latex, false) }))))
      ] : null,
      terms.length ? [
        h("h4", {}, `Key terms (${terms.length})`),
        h("dl", {}, terms.flatMap((g) => [h("dt", {}, g.term), h("dd", {}, g.definition)]))
      ] : null
    );
  }

  function drawSide() {
    side.scrollTop = 0;
    if (selected && selected !== "_root") detail(selected);
    else overview();
  }

  const root = h("div", { class: "mm" }, stageWrap, side);
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    if (stage.clientWidth > 0 && stage.clientHeight > 0 && (!root._fitted || !userMoved)) {
      root._fitted = true;
      fit();
    }
  }) : null;
  ro?.observe(stage);
  applyView();
  refreshVisualState();
  drawSide();
  return root;
}
