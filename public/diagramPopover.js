// Live Parametric STEM Diagram Lab: exposes all 5 deterministic, assertion-verified backend
// templates (Function Graph with multi-curve & shaded Simpson integral, Projectile, Inclined Plane,
// Vector Sum, and Free Body) with synchronized tactile range sliders, live verified <canvas> preview,
// and real-time physics/calculus telemetry readouts before inserting onto the whiteboard.
import { api } from "./api.js";
import { layoutVerifiedDiagram, drawTutorItem } from "./render.js";
import { h, led } from "./ui.js";

const STYLE_ID = "lt-diagram-popover-styles";
const PREVIEW_DEBOUNCE_MS = 140;
const SERIES_COLORS = ["blue", "green", "orange", "red", "black"];
const COLOR_HEX = {
  blue: "#2546a6",
  green: "#2a7b5b",
  orange: "#b36b12",
  red: "#c82323",
  black: "#141413"
};

const fmt = (n, d = 2) => (Number.isFinite(Number(n)) ? Number(n).toFixed(d) : "—");

function createInitialState() {
  return {
    function_graph: {
      fn: "sin(x) + 0.4*x",
      fn2: "",
      xmin: -6,
      xmax: 6,
      fnLabel: "f(x)",
      showTangent: false,
      tangentAt: 0,
      shadeIntegral: false,
      shadeFrom: 0,
      shadeTo: 3,
      shadeBetween: true
    },
    projectile: {
      v0: 22,
      angleDeg: 45,
      g: 9.81
    },
    inclined_plane: {
      angleDeg: 30,
      massKg: 5,
      mu: 0.2,
      showComponents: true
    },
    vector_sum: {
      vectors: [
        { name: "a", dx: 4, dy: 1.5, color: "blue" },
        { name: "b", dx: 1.5, dy: 3.5, color: "green" }
      ]
    },
    free_body: {
      massLabel: "m",
      showNetForce: true,
      forces: [
        { name: "N", magnitude: 49, angleDeg: 90, color: "blue" },
        { name: "mg", magnitude: 49, angleDeg: 270, color: "red" },
        { name: "F", magnitude: 32, angleDeg: 25, color: "green" },
        { name: "f", magnitude: 14, angleDeg: 180, color: "orange" }
      ]
    }
  };
}

const TEMPLATES = [
  {
    template: "function_graph",
    tabLabel: "Function Graph",
    quickPresets: [
      { label: "∫₀² x² dx", apply: (s) => Object.assign(s, { fn: "x^2", fn2: "", xmin: -2, xmax: 4, fnLabel: "x²", showTangent: false, shadeIntegral: true, shadeFrom: 0, shadeTo: 2 }) },
      { label: "sin(x) & Tangent", apply: (s) => Object.assign(s, { fn: "sin(x) + 0.3*x", fn2: "", xmin: -6, xmax: 6, fnLabel: "f(x)", showTangent: true, tangentAt: 1, shadeIntegral: false }) },
      { label: "Area: x vs x²", apply: (s) => Object.assign(s, { fn: "x", fn2: "x^2", xmin: -0.5, xmax: 1.6, fnLabel: "y = x", showTangent: false, shadeIntegral: true, shadeFrom: 0, shadeTo: 1, shadeBetween: true }) }
    ],
    validate(s) {
      if (!String(s.fn || "").trim()) return "Enter a function expression such as sin(x) + 0.4*x.";
      if (!Number.isFinite(Number(s.xmin)) || !Number.isFinite(Number(s.xmax))) return "x min and x max must be valid numbers.";
      if (Number(s.xmin) >= Number(s.xmax)) return "x min must be strictly less than x max.";
      if (s.showTangent) {
        const x0 = Number(s.tangentAt);
        if (!Number.isFinite(x0) || x0 < Number(s.xmin) || x0 > Number(s.xmax)) return "Tangent x₀ must lie inside [x min, x max].";
      }
      if (s.shadeIntegral) {
        const a = Number(s.shadeFrom);
        const b = Number(s.shadeTo);
        if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return "Integral bounds must satisfy a < b.";
      }
      return null;
    },
    toApiParams(s) {
      const fn = String(s.fn || "").trim();
      const fn2 = String(s.fn2 || "").trim();
      const out = {
        fn,
        xRange: [Number(s.xmin), Number(s.xmax)],
        grid: true
      };
      if (String(s.fnLabel || "").trim()) out.fnLabel = String(s.fnLabel).trim();
      if (fn2) out.fns = [{ fn: fn2, color: "green", label: `g(x) = ${fn2}` }];
      if (s.showTangent && Number.isFinite(Number(s.tangentAt))) out.tangentAt = Number(s.tangentAt);
      if (s.shadeIntegral) {
        out.shadedArea = {
          from: Number(s.shadeFrom),
          to: Number(s.shadeTo),
          fn,
          color: "teal"
        };
        if (fn2 && s.shadeBetween) out.shadedArea.fn2 = fn2;
      }
      return out;
    },
    buildTitle(s) {
      const fn = String(s.fn || "").trim();
      const shortFn = fn.length > 24 ? `${fn.slice(0, 21)}…` : fn;
      return shortFn ? `Function Graph · ${shortFn}` : "Function Graph";
    },
    summarizeMeta(meta) {
      const parts = [];
      if (meta?.fn && Array.isArray(meta?.xRange)) parts.push(`y = ${meta.fn} on [${meta.xRange[0]}, ${meta.xRange[1]}]`);
      if (meta?.tangent) parts.push(`m = ${fmt(meta.tangent.slope, 2)} at x₀ = ${fmt(meta.tangent.x0, 2)}`);
      if (meta?.shadedArea) parts.push(`∫[${meta.shadedArea.from}, ${meta.shadedArea.to}] ≈ ${fmt(meta.shadedArea.approx, 4)}`);
      return parts.join(" · ");
    },
    metrics(meta) {
      const list = [];
      if (Array.isArray(meta?.xRange)) list.push({ label: "Domain", value: `[${fmt(meta.xRange[0], 1)}, ${fmt(meta.xRange[1], 1)}]` });
      if (meta?.tangent) list.push({ label: "Tangent m", value: fmt(meta.tangent.slope, 3), tone: "cobalt" });
      if (meta?.shadedArea) list.push({ label: "Integral ∫", value: fmt(meta.shadedArea.approx, 4), tone: "strong" });
      if (!list.length && meta?.fn) list.push({ label: "Curve", value: meta.fn });
      return list;
    }
  },
  {
    template: "projectile",
    tabLabel: "Projectile",
    quickPresets: [
      { label: "45° Optimal", apply: (s) => Object.assign(s, { v0: 22, angleDeg: 45, g: 9.81 }) },
      { label: "High Arc 70°", apply: (s) => Object.assign(s, { v0: 28, angleDeg: 70, g: 9.81 }) },
      { label: "Moon (g=1.62)", apply: (s) => Object.assign(s, { v0: 15, angleDeg: 45, g: 1.62 }) }
    ],
    validate(s) {
      const v0 = Number(s.v0);
      const ang = Number(s.angleDeg);
      const g = Number(s.g);
      if (!Number.isFinite(v0) || v0 <= 0) return "Initial speed v₀ must be greater than 0.";
      if (!Number.isFinite(ang) || ang <= 1 || ang >= 89) return "Launch angle θ must be strictly between 1° and 89°.";
      if (!Number.isFinite(g) || g <= 0) return "Gravity g must be greater than 0.";
      return null;
    },
    toApiParams(s) {
      return { v0: Number(s.v0), angleDeg: Number(s.angleDeg), g: Number(s.g) };
    },
    buildTitle(s) {
      return `Projectile (v₀=${s.v0} m/s, θ=${s.angleDeg}°)`;
    },
    summarizeMeta(meta) {
      if (!Number.isFinite(meta?.Hmax)) return "";
      return `Range R = ${fmt(meta.range, 2)} m · Peak H = ${fmt(meta.Hmax, 2)} m · Flight t = ${fmt(meta.tFlight, 2)} s`;
    },
    metrics(meta) {
      if (!Number.isFinite(meta?.range)) return [];
      return [
        { label: "Range R", value: `${fmt(meta.range, 2)} m`, tone: "strong" },
        { label: "Peak H", value: `${fmt(meta.Hmax, 2)} m`, tone: "cobalt" },
        { label: "Flight t", value: `${fmt(meta.tFlight, 2)} s` },
        { label: "Peak t", value: `${fmt(meta.tPeak, 2)} s` }
      ];
    }
  },
  {
    template: "inclined_plane",
    tabLabel: "Inclined Plane",
    quickPresets: [
      { label: "Sliding 30°", apply: (s) => Object.assign(s, { angleDeg: 30, massKg: 5, mu: 0.2, showComponents: true }) },
      { label: "Static Equil.", apply: (s) => Object.assign(s, { angleDeg: 20, massKg: 6, mu: 0.55, showComponents: true }) },
      { label: "Frictionless 45°", apply: (s) => Object.assign(s, { angleDeg: 45, massKg: 4, mu: 0, showComponents: true }) }
    ],
    validate(s) {
      const ang = Number(s.angleDeg);
      const m = Number(s.massKg);
      const mu = Number(s.mu);
      if (!Number.isFinite(ang) || ang < 5 || ang > 75) return "Incline angle θ must be between 5° and 75°.";
      if (!Number.isFinite(m) || m <= 0) return "Mass must be greater than 0 kg.";
      if (!Number.isFinite(mu) || mu < 0 || mu > 5) return "Friction μ must be between 0 and 5.";
      return null;
    },
    toApiParams(s) {
      return { angleDeg: Number(s.angleDeg), massKg: Number(s.massKg), mu: Number(s.mu), showComponents: Boolean(s.showComponents) };
    },
    buildTitle(s) {
      return `Inclined Plane (θ=${s.angleDeg}°, m=${s.massKg} kg, μ=${s.mu})`;
    },
    summarizeMeta(meta) {
      if (!Number.isFinite(meta?.normalN)) return "";
      const state = meta.sliding ? `slides (a = ${fmt(meta.accelMs2, 2)} m/s²)` : "static equilibrium (a = 0)";
      return `N = ${fmt(meta.normalN, 1)} N · f = ${fmt(meta.frictionN, 1)} N · ${state}`;
    },
    metrics(meta) {
      if (!Number.isFinite(meta?.normalN)) return [];
      return [
        { label: "Normal N", value: `${fmt(meta.normalN, 1)} N`, tone: "cobalt" },
        { label: "Friction f", value: `${fmt(meta.frictionN, 1)} N` },
        { label: "mg sin θ", value: `${fmt(meta.parallelN, 1)} N` },
        { label: meta.sliding ? "Sliding" : "Equilibrium", value: meta.sliding ? `a = ${fmt(meta.accelMs2, 2)} m/s²` : "a = 0 m/s²", tone: meta.sliding ? "review" : "strong" }
      ];
    }
  },
  {
    template: "vector_sum",
    tabLabel: "Vector Sum",
    quickPresets: [
      { label: "2 Vectors", apply: (s) => { s.vectors = [{ name: "a", dx: 4, dy: 1.5, color: "blue" }, { name: "b", dx: 1.5, dy: 3.5, color: "green" }]; } },
      { label: "3-Vector Chain", apply: (s) => { s.vectors = [{ name: "u", dx: 3, dy: 2, color: "blue" }, { name: "v", dx: -1.5, dy: 3, color: "green" }, { name: "w", dx: 2.5, dy: -1, color: "orange" }]; } },
      { label: "Closed Loop", apply: (s) => { s.vectors = [{ name: "a", dx: 4, dy: 0, color: "blue" }, { name: "b", dx: -2, dy: 3.5, color: "green" }, { name: "c", dx: -2, dy: -3.5, color: "orange" }]; } }
    ],
    validate(s) {
      const list = s.vectors || [];
      if (!list.length) return "Add at least one vector.";
      for (const v of list) {
        if (!Number.isFinite(Number(v.dx)) || !Number.isFinite(Number(v.dy))) return "All vector components must be finite numbers.";
      }
      if (list.every((v) => Number(v.dx) === 0 && Number(v.dy) === 0)) return "At least one vector must be non-zero.";
      return null;
    },
    toApiParams(s) {
      return {
        vectors: (s.vectors || []).map((v, i) => ({
          name: String(v.name || `v_${i + 1}`).trim() || `v_${i + 1}`,
          dx: Number(v.dx),
          dy: Number(v.dy),
          color: v.color || SERIES_COLORS[i % SERIES_COLORS.length]
        }))
      };
    },
    buildTitle(s) {
      return `Vector Sum (${(s.vectors || []).length} vectors)`;
    },
    summarizeMeta(meta) {
      const r = meta?.resultant;
      if (!r || !Number.isFinite(r.magnitude)) return "";
      return `R = (${fmt(r.dx, 2)}, ${fmt(r.dy, 2)}) · |R| = ${fmt(r.magnitude, 2)} · θ = ${fmt(r.angleDeg, 1)}°`;
    },
    metrics(meta) {
      const r = meta?.resultant;
      if (!r) return [];
      return [
        { label: "Resultant R", value: `(${fmt(r.dx, 2)}, ${fmt(r.dy, 2)})`, tone: "cobalt" },
        { label: "|R|", value: fmt(r.magnitude, 2), tone: "strong" },
        { label: "Angle θ", value: `${fmt(r.angleDeg, 1)}°` }
      ];
    }
  },
  {
    template: "free_body",
    tabLabel: "Free Body",
    quickPresets: [
      {
        label: "Equilibrium ΣF=0",
        apply: (s) => {
          s.massLabel = "m";
          s.showNetForce = true;
          s.forces = [
            { name: "N", magnitude: 50, angleDeg: 90, color: "blue" },
            { name: "mg", magnitude: 50, angleDeg: 270, color: "red" },
            { name: "T", magnitude: 25, angleDeg: 0, color: "green" },
            { name: "f", magnitude: 25, angleDeg: 180, color: "orange" }
          ];
        }
      },
      {
        label: "Net Acceleration",
        apply: (s) => {
          s.massLabel = "m";
          s.showNetForce = true;
          s.forces = [
            { name: "N", magnitude: 49, angleDeg: 90, color: "blue" },
            { name: "mg", magnitude: 49, angleDeg: 270, color: "red" },
            { name: "F", magnitude: 36, angleDeg: 30, color: "green" },
            { name: "f", magnitude: 12, angleDeg: 180, color: "orange" }
          ];
        }
      },
      {
        label: "3-Cable Tension",
        apply: (s) => {
          s.massLabel = "M";
          s.showNetForce = true;
          s.forces = [
            { name: "T₁", magnitude: 40, angleDeg: 40, color: "blue" },
            { name: "T₂", magnitude: 40, angleDeg: 140, color: "green" },
            { name: "Mg", magnitude: 51.4, angleDeg: 270, color: "red" }
          ];
        }
      }
    ],
    validate(s) {
      const list = s.forces || [];
      if (!list.length) return "Add at least one force.";
      for (const f of list) {
        if (!Number.isFinite(Number(f.magnitude)) || Number(f.magnitude) <= 0) return `Force "${f.name || "F"}" magnitude must be positive.`;
        if (!Number.isFinite(Number(f.angleDeg))) return `Force "${f.name || "F"}" angle must be a finite number.`;
      }
      return null;
    },
    toApiParams(s) {
      return {
        massLabel: String(s.massLabel || "m").trim() || "m",
        showNetForce: Boolean(s.showNetForce),
        forces: (s.forces || []).map((f, i) => ({
          name: String(f.name || `F_${i + 1}`).trim() || `F_${i + 1}`,
          magnitude: Number(f.magnitude),
          angleDeg: Number(f.angleDeg),
          color: f.color || SERIES_COLORS[i % SERIES_COLORS.length]
        }))
      };
    },
    buildTitle(s) {
      return `Free-Body Diagram (${(s.forces || []).length} forces)`;
    },
    summarizeMeta(meta) {
      const nf = meta?.netForce;
      if (!nf) return "";
      if (nf.equilibrium) return "ΣF = 0 N (static equilibrium)";
      return `|F_net| = ${fmt(nf.magnitude, 2)} N at ${fmt(nf.angleDeg, 1)}° · ΣFx = ${fmt(nf.fx, 1)} N, ΣFy = ${fmt(nf.fy, 1)} N`;
    },
    metrics(meta) {
      const nf = meta?.netForce;
      if (!nf) return [];
      return [
        { label: "Net |F|", value: nf.equilibrium ? "0 N" : `${fmt(nf.magnitude, 2)} N`, tone: nf.equilibrium ? "strong" : "cobalt" },
        { label: "ΣFₓ", value: `${fmt(nf.fx, 1)} N` },
        { label: "ΣFᵧ", value: `${fmt(nf.fy, 1)} N` },
        { label: nf.equilibrium ? "Status" : "Direction", value: nf.equilibrium ? "ΣF = 0 ✓" : `${fmt(nf.angleDeg, 1)}°`, tone: nf.equilibrium ? "strong" : "review" }
      ];
    }
  }
];

function ensureBaseStyles() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
:where(.diagram-popover) {
  position: fixed;
  top: 66px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 42;
  width: min(780px, calc(100vw - 24px));
  max-height: calc(100vh - 86px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px 18px;
  background: #ffffff;
  color: #141413;
  border: 1px solid rgba(20, 20, 19, 0.14);
  border-radius: 14px;
  box-shadow: 0 18px 48px -14px rgba(15, 23, 42, 0.24), 0 2px 6px rgba(15, 23, 42, 0.08);
}
:where(.diagram-popover[hidden]) { display: none; }
:where(.diagram-head) { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
:where(.diagram-head-left) { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
:where(.diagram-title) { margin: 0; font-family: "Newsreader", Georgia, serif; font-size: 19px; font-weight: 500; }
:where(.diagram-verified-pill) {
  display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 6px;
  border: 1px solid rgba(42, 123, 91, 0.28); background: rgba(42, 123, 91, 0.07);
  color: #2a7b5b; font-family: "JetBrains Mono", monospace; font-size: 10.5px; font-weight: 500;
}
:where(.diagram-verified-pill.warn) { border-color: rgba(179, 107, 18, 0.35); background: rgba(179, 107, 18, 0.08); color: #b36b12; }
:where(.diagram-tabs) {
  display: flex; flex-wrap: nowrap; align-items: center; gap: 3px; padding: 3px;
  border-radius: 10px; background: #f1efea; overflow-x: auto; scrollbar-width: none;
}
:where(.diagram-tab) {
  flex: 1 0 auto; padding: 6px 11px; border-radius: 7px; font-size: 12px; font-weight: 500;
  color: #575652; white-space: nowrap; overflow: visible; text-overflow: clip;
  transition: background 120ms ease, color 120ms ease;
}
:where(.diagram-tab[aria-selected="true"]) {
  background: #ffffff; color: #141413; font-weight: 600;
  box-shadow: 0 0 0 1px rgba(20, 20, 19, 0.1), 0 1px 2px rgba(20, 20, 19, 0.08);
}
:where(.diagram-lab-grid) {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; align-items: start;
}
:where(.diagram-controls-col),
:where(.diagram-preview-col) { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
:where(.diagram-presets) { display: flex; flex-wrap: wrap; gap: 5px; }
:where(.diagram-preset-chip) {
  padding: 3px 9px; border-radius: 6px; border: 1px solid rgba(20, 20, 19, 0.14);
  background: #faf9f6; font-family: "JetBrains Mono", monospace; font-size: 11px; color: #575652;
}
:where(.diagram-preset-chip:hover) { border-color: #2546a6; color: #2546a6; background: rgba(37, 70, 166, 0.06); }
:where(.diagram-sliders) { display: flex; flex-direction: column; gap: 9px; }
:where(.diagram-slider-row) { display: flex; flex-direction: column; gap: 4px; }
:where(.diagram-slider-head) { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
:where(.diagram-label) { font-family: "JetBrains Mono", monospace; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #575652; }
:where(.diagram-num-wrap) { display: inline-flex; align-items: center; gap: 4px; }
:where(.diagram-num-input) {
  width: 68px; height: 26px; padding: 2px 6px; border: 1px solid rgba(20, 20, 19, 0.16);
  border-radius: 6px; background: #fff; font-family: "JetBrains Mono", monospace; font-size: 12px; text-align: right;
}
:where(.diagram-unit) { font-family: "JetBrains Mono", monospace; font-size: 10.5px; color: #8c8a84; }
:where(.diagram-range) { width: 100%; accent-color: #2546a6; cursor: pointer; margin: 0; }
:where(.diagram-input) {
  width: 100%; min-height: 32px; padding: 5px 9px; border: 1px solid rgba(20, 20, 19, 0.16);
  border-radius: 7px; background: #fff; font-family: "JetBrains Mono", monospace; font-size: 12.5px;
}
:where(.diagram-toggle-row) {
  display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; color: #141413; cursor: pointer;
}
:where(.diagram-subbox) {
  display: flex; flex-direction: column; gap: 8px; padding: 9px 10px; border-radius: 9px;
  background: #faf9f6; border: 1px solid rgba(20, 20, 19, 0.08);
}
:where(.diagram-item-list) { display: flex; flex-direction: column; gap: 8px; max-height: 230px; overflow-y: auto; padding-right: 2px; }
:where(.diagram-item-card) {
  display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 8px;
  background: #faf9f6; border: 1px solid rgba(20, 20, 19, 0.1);
}
:where(.diagram-item-head) { display: flex; align-items: center; gap: 6px; }
:where(.diagram-color-dot) { width: 9px; height: 9px; border-radius: 50%; flex: none; }
:where(.diagram-name-input) {
  width: 64px; height: 24px; padding: 2px 6px; border: 1px solid rgba(20, 20, 19, 0.14);
  border-radius: 5px; background: #fff; font-family: "JetBrains Mono", monospace; font-size: 11.5px;
}
:where(.diagram-preview-stage) {
  position: relative; min-height: 240px; border-radius: 10px; background: #f7f6f2;
  border: 1px solid rgba(20, 20, 19, 0.1); display: flex; align-items: center; justify-content: center;
  padding: 8px; overflow: hidden;
}
:where(.diagram-preview-canvas) { display: block; max-width: 100%; height: auto; border-radius: 8px; }
:where(.diagram-metrics) { display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 6px; }
:where(.diagram-metric) {
  display: flex; flex-direction: column; gap: 2px; padding: 7px 9px; border-radius: 8px;
  background: #faf9f6; border: 1px solid rgba(20, 20, 19, 0.09);
}
:where(.diagram-metric-label) { font-family: "JetBrains Mono", monospace; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; color: #8c8a84; }
:where(.diagram-metric-val) { font-family: "JetBrains Mono", monospace; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: #141413; }
:where(.diagram-metric.tone-strong .diagram-metric-val) { color: #2a7b5b; }
:where(.diagram-metric.tone-cobalt .diagram-metric-val) { color: #2546a6; }
:where(.diagram-metric.tone-review .diagram-metric-val) { color: #b36b12; }
:where(.diagram-error) {
  margin: 0; padding: 8px 10px; border-radius: 8px; background: rgba(200, 35, 35, 0.07);
  border: 1px solid rgba(200, 35, 35, 0.25); color: #b42318; font-size: 12px;
}
:where(.diagram-error[hidden]) { display: none; }
:where(.diagram-submit) { width: 100%; min-height: 38px; border-radius: 9px; font-weight: 600; }
`;
  document.head.prepend(style);
}

export function createDiagramPopover({ triggerBtn, popoverEl, onInsertDiagram, onError, onOpen = null } = {}) {
  ensureBaseStyles();

  const stateByTemplate = createInitialState();
  let activeTemplate = TEMPLATES[0].template;
  let submitting = false;
  let previewTimer = 0;
  let previewSeq = 0;
  let latestVerified = null; // { key, template, diagram, assertionsPassed, meta, title }

  let tabButtons = [];
  let controlsEl = null;
  let previewCanvas = null;
  let metricsEl = null;
  let statusPillEl = null;
  let errorEl = null;
  let submitBtn = null;

  const currentTpl = () => TEMPLATES.find((t) => t.template === activeTemplate) || TEMPLATES[0];
  const currentState = () => stateByTemplate[activeTemplate];

  function clearError() {
    if (!errorEl) return;
    errorEl.textContent = "";
    errorEl.hidden = true;
  }

  function showError(msg) {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  function setStatus(kind, text) {
    if (!statusPillEl) return;
    statusPillEl.className = `diagram-verified-pill${kind === "warn" ? " warn" : ""}`;
    statusPillEl.replaceChildren(led(kind === "ok" ? "emerald" : kind === "busy" ? "cobalt" : "ochre", kind === "busy"), " ", text);
  }

  // Synchronized range slider + numeric input helper
  function sliderControl({ label, value, min, max, step = 1, unit = "", onChange }) {
    const numInput = h("input", {
      type: "number",
      class: "diagram-num-input",
      value: String(value),
      step: "any",
      "aria-label": label
    });
    const rangeInput = h("input", {
      type: "range",
      class: "diagram-range",
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(Math.max(min, Math.min(max, Number(value) || 0))),
      "aria-label": label
    });
    rangeInput.addEventListener("input", () => {
      const v = Number(rangeInput.value);
      numInput.value = String(v);
      onChange(v);
      schedulePreview();
    });
    numInput.addEventListener("input", () => {
      const v = Number(numInput.value);
      if (Number.isFinite(v)) {
        rangeInput.value = String(Math.max(min, Math.min(max, v)));
        onChange(v);
        schedulePreview();
      }
    });
    return h("div", { class: "diagram-slider-row" },
      h("div", { class: "diagram-slider-head" },
        h("span", { class: "diagram-label" }, label),
        h("span", { class: "diagram-num-wrap" }, numInput, unit ? h("span", { class: "diagram-unit" }, unit) : null)),
      rangeInput);
  }

  function renderControls() {
    if (!controlsEl) return;
    const tpl = currentTpl();
    const s = currentState();
    const parts = [];

    // Quick EPFL presets row
    if (tpl.quickPresets?.length) {
      parts.push(h("div", { class: "diagram-presets" },
        tpl.quickPresets.map((p) => h("button", {
          type: "button",
          class: "diagram-preset-chip",
          onclick: () => {
            p.apply(s);
            renderControls();
            schedulePreview(true);
          }
        }, p.label))));
    }

    const body = h("div", { class: "diagram-sliders" });

    if (activeTemplate === "function_graph") {
      const fnInput = h("input", {
        type: "text",
        class: "diagram-input",
        value: s.fn,
        placeholder: "sin(x) + 0.4*x",
        "aria-label": "Function f(x)",
        oninput: (e) => { s.fn = e.target.value; schedulePreview(); }
      });
      const fn2Input = h("input", {
        type: "text",
        class: "diagram-input",
        value: s.fn2,
        placeholder: "Optional second curve g(x), e.g. x^2",
        "aria-label": "Second function g(x)",
        oninput: (e) => { s.fn2 = e.target.value; schedulePreview(); }
      });
      body.append(
        h("label", { class: "diagram-slider-row" }, h("span", { class: "diagram-label" }, "Primary f(x)"), fnInput),
        h("label", { class: "diagram-slider-row" }, h("span", { class: "diagram-label" }, "Second curve g(x) (optional)"), fn2Input),
        sliderControl({ label: "x min", value: s.xmin, min: -12, max: 0, step: 0.5, onChange: (v) => { s.xmin = v; } }),
        sliderControl({ label: "x max", value: s.xmax, min: 1, max: 12, step: 0.5, onChange: (v) => { s.xmax = v; } })
      );

      // Optional Tangent line toggle + slider
      const tangCheck = h("input", {
        type: "checkbox",
        checked: s.showTangent,
        onchange: (e) => { s.showTangent = e.target.checked; renderControls(); schedulePreview(true); }
      });
      body.append(h("label", { class: "diagram-toggle-row" }, tangCheck, "Show tangent line at x₀"));
      if (s.showTangent) {
        const lo = Math.min(Number(s.xmin) || -6, Number(s.xmax) - 0.5 || 5);
        const hi = Math.max(lo + 0.5, Number(s.xmax) || 6);
        body.append(h("div", { class: "diagram-subbox" },
          sliderControl({ label: "Tangent x₀", value: s.tangentAt, min: lo, max: hi, step: 0.1, onChange: (v) => { s.tangentAt = v; } })));
      }

      // Optional Shaded Integral toggle + [a, b] sliders
      const shadeCheck = h("input", {
        type: "checkbox",
        checked: s.shadeIntegral,
        onchange: (e) => { s.shadeIntegral = e.target.checked; renderControls(); schedulePreview(true); }
      });
      body.append(h("label", { class: "diagram-toggle-row" }, shadeCheck, "Shade Integral ∫[a, b]"));
      if (s.shadeIntegral) {
        const lo = Number(s.xmin) || -6;
        const hi = Number(s.xmax) || 6;
        const sub = h("div", { class: "diagram-subbox" },
          sliderControl({ label: "Lower bound a", value: s.shadeFrom, min: lo, max: hi, step: 0.1, onChange: (v) => { s.shadeFrom = v; } }),
          sliderControl({ label: "Upper bound b", value: s.shadeTo, min: lo, max: hi, step: 0.1, onChange: (v) => { s.shadeTo = v; } }));
        if (String(s.fn2 || "").trim()) {
          sub.append(h("label", { class: "diagram-toggle-row" },
            h("input", { type: "checkbox", checked: s.shadeBetween, onchange: (e) => { s.shadeBetween = e.target.checked; schedulePreview(true); } }),
            "Shade between f(x) and g(x)"));
        }
        body.append(sub);
      }
    } else if (activeTemplate === "projectile") {
      body.append(
        sliderControl({ label: "Initial speed v₀", value: s.v0, min: 2, max: 60, step: 0.5, unit: "m/s", onChange: (v) => { s.v0 = v; } }),
        sliderControl({ label: "Launch angle θ", value: s.angleDeg, min: 5, max: 85, step: 1, unit: "°", onChange: (v) => { s.angleDeg = v; } }),
        sliderControl({ label: "Gravity g", value: s.g, min: 1, max: 25, step: 0.01, unit: "m/s²", onChange: (v) => { s.g = v; } })
      );
    } else if (activeTemplate === "inclined_plane") {
      body.append(
        sliderControl({ label: "Incline angle θ", value: s.angleDeg, min: 5, max: 75, step: 1, unit: "°", onChange: (v) => { s.angleDeg = v; } }),
        sliderControl({ label: "Block mass m", value: s.massKg, min: 0.5, max: 50, step: 0.5, unit: "kg", onChange: (v) => { s.massKg = v; } }),
        sliderControl({ label: "Friction μ", value: s.mu, min: 0, max: 1.5, step: 0.02, onChange: (v) => { s.mu = v; } }),
        h("label", { class: "diagram-toggle-row" },
          h("input", { type: "checkbox", checked: s.showComponents, onchange: (e) => { s.showComponents = e.target.checked; schedulePreview(true); } }),
          "Decompose mg cos θ & mg sin θ")
      );
    } else if (activeTemplate === "vector_sum") {
      const list = h("div", { class: "diagram-item-list" });
      s.vectors.forEach((v, idx) => {
        const nameInp = h("input", {
          type: "text", class: "diagram-name-input", value: v.name, maxlength: "12", "aria-label": `Vector ${idx + 1} name`,
          oninput: (e) => { v.name = e.target.value; schedulePreview(); }
        });
        const rm = s.vectors.length > 1
          ? h("button", { type: "button", class: "icon-btn small", "aria-label": "Remove vector", onclick: () => { s.vectors.splice(idx, 1); renderControls(); schedulePreview(true); } }, "×")
          : null;
        list.append(h("div", { class: "diagram-item-card" },
          h("div", { class: "diagram-item-head" },
            h("span", { class: "diagram-color-dot", style: `background:${COLOR_HEX[v.color] || COLOR_HEX.blue}` }),
            nameInp,
            h("span", { style: "margin-left:auto" }),
            rm),
          sliderControl({ label: "Δx", value: v.dx, min: -8, max: 8, step: 0.5, onChange: (val) => { v.dx = val; } }),
          sliderControl({ label: "Δy", value: v.dy, min: -8, max: 8, step: 0.5, onChange: (val) => { v.dy = val; } })));
      });
      body.append(list);
      if (s.vectors.length < 6) {
        body.append(h("button", {
          type: "button", class: "btn small",
          onclick: () => {
            const idx = s.vectors.length;
            s.vectors.push({ name: `v_${idx + 1}`, dx: 2, dy: 2, color: SERIES_COLORS[idx % SERIES_COLORS.length] });
            renderControls();
            schedulePreview(true);
          }
        }, "+ Add vector"));
      }
    } else if (activeTemplate === "free_body") {
      body.append(
        h("div", { class: "diagram-item-head" },
          h("span", { class: "diagram-label" }, "Body label"),
          h("input", {
            type: "text", class: "diagram-name-input", value: s.massLabel, maxlength: "8", "aria-label": "Body mass label",
            oninput: (e) => { s.massLabel = e.target.value; schedulePreview(); }
          }),
          h("label", { class: "diagram-toggle-row", style: "margin-left:auto" },
            h("input", { type: "checkbox", checked: s.showNetForce, onchange: (e) => { s.showNetForce = e.target.checked; schedulePreview(true); } }),
            "Show F_net"))
      );
      const list = h("div", { class: "diagram-item-list" });
      s.forces.forEach((f, idx) => {
        const nameInp = h("input", {
          type: "text", class: "diagram-name-input", value: f.name, maxlength: "12", "aria-label": `Force ${idx + 1} name`,
          oninput: (e) => { f.name = e.target.value; schedulePreview(); }
        });
        const rm = s.forces.length > 1
          ? h("button", { type: "button", class: "icon-btn small", "aria-label": "Remove force", onclick: () => { s.forces.splice(idx, 1); renderControls(); schedulePreview(true); } }, "×")
          : null;
        list.append(h("div", { class: "diagram-item-card" },
          h("div", { class: "diagram-item-head" },
            h("span", { class: "diagram-color-dot", style: `background:${COLOR_HEX[f.color] || COLOR_HEX.blue}` }),
            nameInp,
            h("span", { style: "margin-left:auto" }),
            rm),
          sliderControl({ label: "Magnitude", value: f.magnitude, min: 1, max: 100, step: 1, unit: "N", onChange: (val) => { f.magnitude = val; } }),
          sliderControl({ label: "Angle θ", value: f.angleDeg, min: 0, max: 360, step: 1, unit: "°", onChange: (val) => { f.angleDeg = val; } })));
      });
      body.append(list);
      if (s.forces.length < 6) {
        body.append(h("button", {
          type: "button", class: "btn small",
          onclick: () => {
            const idx = s.forces.length;
            s.forces.push({ name: `F_${idx + 1}`, magnitude: 25, angleDeg: 45, color: SERIES_COLORS[idx % SERIES_COLORS.length] });
            renderControls();
            schedulePreview(true);
          }
        }, "+ Add force"));
      }
    }

    parts.push(body);
    controlsEl.replaceChildren(...parts);
  }

  function renderMetrics(tpl, meta) {
    if (!metricsEl) return;
    const cards = tpl.metrics?.(meta) || [];
    metricsEl.replaceChildren(...cards.map((m) =>
      h("div", { class: `diagram-metric${m.tone ? ` tone-${m.tone}` : ""}` },
        h("span", { class: "diagram-metric-label" }, m.label),
        h("span", { class: "diagram-metric-val" }, m.value))));
  }

  function paintPreviewCanvas(diagram, { title, assertionsPassed, meta }) {
    if (!previewCanvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const ctx = previewCanvas.getContext("2d");
    const layout = layoutVerifiedDiagram(ctx, diagram, {
      title,
      assertionsPassed,
      meta,
      maxWidth: 420,
      maxHeight: 265,
      seed: 42
    });
    previewCanvas.width = Math.max(1, Math.round(layout.w * dpr));
    previewCanvas.height = Math.max(1, Math.round(layout.h * dpr));
    previewCanvas.style.width = `${layout.w}px`;
    previewCanvas.style.height = `${layout.h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, layout.w, layout.h);
    drawTutorItem(ctx, { x: 0, y: 0, ops: layout.ops }, Infinity);
  }

  function schedulePreview(immediate = false) {
    clearTimeout(previewTimer);
    if (!isOpen()) return;
    previewTimer = setTimeout(runPreview, immediate ? 10 : PREVIEW_DEBOUNCE_MS);
  }

  async function runPreview() {
    if (!isOpen()) return;
    const tpl = currentTpl();
    const s = currentState();
    const err = tpl.validate(s);
    if (err) {
      latestVerified = null;
      setStatus("warn", "Check inputs");
      showError(err);
      return;
    }
    clearError();
    const apiParams = tpl.toApiParams(s);
    const key = `${tpl.template}:${JSON.stringify(apiParams)}`;
    const seq = ++previewSeq;
    setStatus("busy", "Verifying…");
    try {
      const res = await api("/api/diagrams/render", {
        method: "POST",
        body: { template: tpl.template, params: apiParams }
      });
      if (seq !== previewSeq || !isOpen()) return;
      const diagram = res?.diagram;
      if (!diagram || !Array.isArray(diagram.elements) || !diagram.elements.length) {
        throw new Error("Server returned an empty diagram.");
      }
      const assertionsPassed = res?.assertionsPassed !== false;
      const rawMeta = res?.meta && typeof res.meta === "object" ? res.meta : {};
      const summary = rawMeta.summary || tpl.summarizeMeta?.(rawMeta) || "";
      const meta = summary ? { ...rawMeta, summary } : rawMeta;
      const title = rawMeta.title || tpl.buildTitle(s);
      latestVerified = { key, template: tpl.template, diagram, assertionsPassed, meta, title };
      setStatus("ok", "✓ Math-verified");
      paintPreviewCanvas(diagram, { title, assertionsPassed, meta });
      renderMetrics(tpl, meta);
    } catch (e) {
      if (seq !== previewSeq) return;
      latestVerified = null;
      setStatus("warn", "Invalid math");
      showError(e?.message || "Could not verify diagram parameters.");
    }
  }

  function selectTemplate(template) {
    if (submitting) return;
    activeTemplate = template;
    for (const btn of tabButtons) {
      btn.setAttribute("aria-selected", String(btn.dataset.template === activeTemplate));
    }
    clearError();
    renderControls();
    schedulePreview(true);
  }

  async function handleInsert(e) {
    e.preventDefault();
    if (submitting) return;
    const tpl = currentTpl();
    const s = currentState();
    const err = tpl.validate(s);
    if (err) {
      showError(err);
      return;
    }
    const apiParams = tpl.toApiParams(s);
    const key = `${tpl.template}:${JSON.stringify(apiParams)}`;
    if (latestVerified && latestVerified.key === key) {
      onInsertDiagram?.({
        diagram: latestVerified.diagram,
        assertionsPassed: latestVerified.assertionsPassed,
        meta: latestVerified.meta,
        title: latestVerified.title,
        template: latestVerified.template
      });
      close();
      return;
    }

    submitting = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Verifying math…";
    }
    try {
      const res = await api("/api/diagrams/render", {
        method: "POST",
        body: { template: tpl.template, params: apiParams }
      });
      const diagram = res?.diagram;
      if (!diagram || !Array.isArray(diagram.elements) || !diagram.elements.length) {
        throw new Error("The server returned an empty diagram specification.");
      }
      const assertionsPassed = res?.assertionsPassed !== false;
      const rawMeta = res?.meta && typeof res.meta === "object" ? res.meta : {};
      const summary = rawMeta.summary || tpl.summarizeMeta?.(rawMeta) || "";
      const meta = summary ? { ...rawMeta, summary } : rawMeta;
      const title = rawMeta.title || tpl.buildTitle(s);
      onInsertDiagram?.({ diagram, assertionsPassed, meta, title, template: tpl.template });
      close();
    } catch (err2) {
      const msg = err2?.message || "Could not render verified diagram.";
      showError(msg);
      onError?.(msg);
    } finally {
      submitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Insert onto Canvas";
      }
    }
  }

  function buildPopoverContent() {
    if (!popoverEl) return;
    popoverEl.classList.add("diagram-lab");

    statusPillEl = h("span", { class: "diagram-verified-pill" }, led("emerald"), " ✓ Math-verified");
    const closeBtn = h("button", { type: "button", class: "icon-btn small diagram-close", "aria-label": "Close", onclick: close }, "×");
    const head = h("div", { class: "diagram-head" },
      h("div", { class: "diagram-head-left" }, h("h3", { class: "diagram-title" }, "Parametric Diagram Lab"), statusPillEl),
      closeBtn);

    tabButtons = TEMPLATES.map((t) => h("button", {
      type: "button",
      class: "diagram-tab",
      role: "tab",
      "data-template": t.template,
      "aria-selected": String(t.template === activeTemplate),
      onclick: () => selectTemplate(t.template)
    }, t.tabLabel));
    const tabs = h("div", { class: "diagram-tabs", role: "tablist", "aria-label": "Diagram templates" }, tabButtons);

    controlsEl = h("div", { class: "diagram-controls-col" });
    previewCanvas = h("canvas", { class: "diagram-preview-canvas", "aria-label": "Live verified diagram preview" });
    metricsEl = h("div", { class: "diagram-metrics" });
    errorEl = h("p", { class: "diagram-error", role: "alert", hidden: true });
    submitBtn = h("button", { type: "submit", class: "btn primary diagram-submit" }, "Insert onto Canvas");

    const previewCol = h("div", { class: "diagram-preview-col" },
      h("div", { class: "diagram-preview-stage" }, previewCanvas),
      metricsEl);

    const footer = h("div", { class: "diagram-footer" }, errorEl, submitBtn);

    const form = h("form", { class: "diagram-form", novalidate: true, onsubmit: handleInsert },
      h("div", { class: "diagram-lab-grid" }, controlsEl, previewCol),
      footer);

    popoverEl.replaceChildren(head, tabs, form);
    renderControls();
  }

  function onOutsidePointerDown(e) {
    if (!isOpen()) return;
    if (popoverEl?.contains(e.target)) return;
    if (triggerBtn?.contains(e.target)) return;
    close();
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && isOpen()) {
      e.preventDefault();
      close();
      triggerBtn?.focus();
    }
  }

  function isOpen() {
    return Boolean(popoverEl && !popoverEl.hidden);
  }

  function open(template = null) {
    if (!popoverEl) return;
    onOpen?.();
    clearError();
    popoverEl.hidden = false;
    triggerBtn?.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutsidePointerDown);
    document.addEventListener("keydown", onKeyDown);
    if (template && TEMPLATES.some((t) => t.template === template)) {
      selectTemplate(template);
    } else {
      schedulePreview(true);
    }
    const firstInput = popoverEl.querySelector("input[type='text'], input[type='number'], input[type='range']");
    if (firstInput && !firstInput.disabled) firstInput.focus();
  }

  function close() {
    clearTimeout(previewTimer);
    previewSeq++;
    if (!popoverEl) return;
    popoverEl.hidden = true;
    triggerBtn?.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutsidePointerDown);
    document.removeEventListener("keydown", onKeyDown);
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  buildPopoverContent();
  triggerBtn?.setAttribute("aria-expanded", "false");
  triggerBtn?.addEventListener("click", (e) => {
    if (triggerBtn.disabled) return;
    e.stopPropagation();
    toggle();
  });

  return { open, close, toggle, isOpen };
}
