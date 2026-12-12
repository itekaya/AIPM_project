// Deterministic math & physics verified diagram popover.
// Calls POST /api/diagrams/render and inserts verified specs directly onto the canvas.
import { api } from "./api.js";

const STYLE_ID = "lt-diagram-popover-styles";

const PRESETS = [
  {
    template: "function_graph",
    tabLabel: "f(x) Graph",
    defaultTitle: "Function Graph",
    fields: [
      { key: "fn", label: "Function f(x)", type: "text", default: "sin(x) + 0.5*x", placeholder: "sin(x) + 0.5*x", full: true, required: true },
      { key: "xmin", label: "x min", type: "number", default: -6, step: "any" },
      { key: "xmax", label: "x max", type: "number", default: 6, step: "any" },
      { key: "tangentAt", label: "Tangent at x (opt.)", type: "number", default: "", placeholder: "e.g. 0", step: "any", optional: true },
      { key: "label", label: "Curve label (opt.)", type: "text", default: "f(x)", placeholder: "f(x)", optional: true }
    ],
    validate(p) {
      if (!String(p.fn || "").trim()) return "Enter a function expression such as sin(x) + 0.5*x.";
      if (!Number.isFinite(p.xmin) || !Number.isFinite(p.xmax)) return "x min and x max must be valid numbers.";
      if (p.xmin >= p.xmax) return "x min must be strictly less than x max.";
      if (p.tangentAt !== undefined && (!Number.isFinite(p.tangentAt) || p.tangentAt < p.xmin || p.tangentAt > p.xmax)) {
        return "Tangent x must lie inside [x min, x max].";
      }
      return null;
    },
    toApiParams(p) {
      const out = {
        fn: p.fn,
        xRange: [p.xmin, p.xmax],
        grid: true
      };
      if (p.label) out.fnLabel = p.label;
      if (p.tangentAt !== undefined && Number.isFinite(p.tangentAt)) out.tangentAt = p.tangentAt;
      return out;
    },
    buildTitle(p) {
      const fn = String(p.fn || "").trim();
      const shortFn = fn.length > 26 ? `${fn.slice(0, 23)}…` : fn;
      return shortFn ? `Function Graph · ${shortFn}` : "Function Graph";
    },
    summarizeMeta(meta) {
      const parts = [];
      if (meta?.fn && Array.isArray(meta?.xRange)) parts.push(`y = ${meta.fn} on [${meta.xRange[0]}, ${meta.xRange[1]}]`);
      if (meta?.tangent) parts.push(`tangent slope m = ${Number(meta.tangent.slope).toFixed(2)} at x = ${meta.tangent.x0}`);
      return parts.join(" · ");
    }
  },
  {
    template: "projectile",
    tabLabel: "Projectile",
    defaultTitle: "Projectile Motion",
    fields: [
      { key: "v0", label: "v₀ (m/s)", type: "number", default: 20, step: "any", min: 0.1 },
      { key: "angleDeg", label: "Angle (°)", type: "number", default: 45, step: "any", min: 2, max: 88 },
      { key: "g", label: "g (m/s²)", type: "number", default: 9.81, step: "any", min: 0.1 }
    ],
    validate(p) {
      if (!Number.isFinite(p.v0) || p.v0 <= 0) return "Initial speed v₀ must be greater than 0.";
      if (!Number.isFinite(p.angleDeg) || p.angleDeg <= 1 || p.angleDeg >= 89) return "Launch angle must be strictly between 1° and 89°.";
      if (!Number.isFinite(p.g) || p.g <= 0) return "Gravity g must be greater than 0.";
      return null;
    },
    toApiParams(p) {
      return { v0: p.v0, angleDeg: p.angleDeg, g: p.g };
    },
    buildTitle(p) {
      return `Projectile Motion (v₀=${p.v0} m/s, ${p.angleDeg}°)`;
    },
    summarizeMeta(meta) {
      if (!Number.isFinite(meta?.Hmax)) return "";
      return `Peak H = ${meta.Hmax.toFixed(2)} m · Range R = ${meta.range.toFixed(2)} m · T = ${meta.tFlight.toFixed(2)} s`;
    }
  },
  {
    template: "inclined_plane",
    tabLabel: "Inclined Plane",
    defaultTitle: "Inclined Plane FBD",
    fields: [
      { key: "angleDeg", label: "Angle (°)", type: "number", default: 30, step: "any", min: 5, max: 75 },
      { key: "massKg", label: "Mass (kg)", type: "number", default: 5, step: "any", min: 0.1 },
      { key: "mu", label: "Friction μ", type: "number", default: 0.2, step: "any", min: 0, max: 5 }
    ],
    validate(p) {
      if (!Number.isFinite(p.angleDeg) || p.angleDeg < 5 || p.angleDeg > 75) return "Incline angle must be between 5° and 75°.";
      if (!Number.isFinite(p.massKg) || p.massKg <= 0) return "Mass must be greater than 0 kg.";
      if (!Number.isFinite(p.mu) || p.mu < 0 || p.mu > 5) return "Friction coefficient μ must be between 0 and 5.";
      return null;
    },
    toApiParams(p) {
      return { angleDeg: p.angleDeg, massKg: p.massKg, mu: p.mu, showComponents: true };
    },
    buildTitle(p) {
      return `Inclined Plane FBD (${p.angleDeg}°, ${p.massKg} kg)`;
    },
    summarizeMeta(meta) {
      if (!Number.isFinite(meta?.normalN)) return "";
      const motion = meta.sliding ? `slides (a = ${meta.accelMs2.toFixed(2)} m/s²)` : "static equilibrium (a = 0)";
      return `N = ${meta.normalN.toFixed(1)} N · f = ${meta.frictionN.toFixed(1)} N · ${motion}`;
    }
  },
  {
    template: "vector_sum",
    tabLabel: "Vector Sum",
    defaultTitle: "Vector Sum",
    fields: [
      { key: "ax", label: "aₓ", type: "number", default: 3, step: "any" },
      { key: "ay", label: "aᵧ", type: "number", default: 1, step: "any" },
      { key: "bx", label: "bₓ", type: "number", default: 1, step: "any" },
      { key: "by", label: "bᵧ", type: "number", default: 3, step: "any" }
    ],
    validate(p) {
      if (![p.ax, p.ay, p.bx, p.by].every(Number.isFinite)) return "All vector components must be valid numbers.";
      if (p.ax === 0 && p.ay === 0 && p.bx === 0 && p.by === 0) return "At least one vector component must be non-zero.";
      return null;
    },
    toApiParams(p) {
      return {
        vectors: [
          { name: "a", dx: p.ax, dy: p.ay, color: "blue" },
          { name: "b", dx: p.bx, dy: p.by, color: "green" }
        ]
      };
    },
    buildTitle(p) {
      return `Vector Sum (${p.ax}, ${p.ay}) + (${p.bx}, ${p.by})`;
    },
    summarizeMeta(meta) {
      const r = meta?.resultant;
      if (!r || !Number.isFinite(r.magnitude)) return "";
      return `R = (${r.dx.toFixed(2)}, ${r.dy.toFixed(2)}) · |R| = ${r.magnitude.toFixed(2)} · θ = ${r.angleDeg.toFixed(1)}°`;
    }
  }
];

function ensureBaseStyles() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  // Zero-specificity :where() defaults prepended to <head> so styles.css always overrides cleanly.
  style.textContent = `
:where(.diagram-popover) {
  position: fixed;
  top: 68px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 42;
  width: min(392px, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
  background: #fcfbf8;
  color: #262626;
  border: 1px solid rgba(38, 38, 38, 0.12);
  border-radius: 16px;
  box-shadow: 0 14px 36px rgba(15, 15, 30, 0.14), 0 2px 6px rgba(15, 15, 30, 0.06);
}
:where(.diagram-popover[hidden]) {
  display: none;
}
:where(.diagram-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
:where(.diagram-head-left) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
:where(.diagram-title) {
  margin: 0;
  font-family: "Fraunces", Georgia, serif;
  font-size: 16px;
  font-weight: 600;
  color: #262626;
}
:where(.diagram-verified-pill) {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: #edf9f2;
  border: 1px solid rgba(22, 138, 87, 0.28);
  color: #168a57;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
:where(.diagram-close) {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  line-height: 1;
  color: #52525b;
  cursor: pointer;
}
:where(.diagram-close:hover) {
  background: rgba(38, 38, 38, 0.07);
  color: #262626;
}
:where(.diagram-tabs) {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: 11px;
  background: rgba(38, 38, 38, 0.055);
}
:where(.diagram-tab) {
  padding: 6px 4px;
  border-radius: 8px;
  font-size: 11.5px;
  font-weight: 500;
  color: #52525b;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background 120ms ease, color 120ms ease;
}
:where(.diagram-tab:hover) {
  color: #262626;
}
:where(.diagram-tab[aria-selected="true"]) {
  background: #ffffff;
  color: #e60000;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 15, 30, 0.1);
}
:where(.diagram-form) {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
:where(.diagram-fields) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
:where(.diagram-field) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
:where(.diagram-field-full) {
  grid-column: 1 / -1;
}
:where(.diagram-label) {
  font-size: 11.5px;
  font-weight: 600;
  color: #52525b;
}
:where(.diagram-input) {
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid rgba(38, 38, 38, 0.16);
  border-radius: 9px;
  background: #ffffff;
  color: #262626;
  font: inherit;
  font-size: 13.5px;
  outline: none;
  -webkit-user-select: text;
  user-select: text;
}
:where(.diagram-input:focus) {
  border-color: #e60000;
  box-shadow: 0 0 0 3px rgba(230, 0, 0, 0.12);
}
:where(.diagram-error) {
  margin: 0;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(217, 45, 32, 0.08);
  border: 1px solid rgba(217, 45, 32, 0.28);
  color: #b42318;
  font-size: 12.5px;
  line-height: 1.4;
}
:where(.diagram-error[hidden]) {
  display: none;
}
:where(.diagram-submit) {
  width: 100%;
  min-height: 38px;
  border-radius: 10px;
  background: #e60000;
  border-color: transparent;
  color: #ffffff;
  font-size: 13.5px;
  font-weight: 600;
}
:where(.diagram-submit:hover:not(:disabled)) {
  background: #c80000;
}
:where(.diagram-submit:disabled) {
  opacity: 0.65;
  cursor: wait;
}
`;
  document.head.prepend(style);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createDiagramPopover({ triggerBtn, popoverEl, onInsertDiagram, onError } = {}) {
  ensureBaseStyles();

  // Keep user-edited values per preset across tab switches.
  const valuesByTemplate = new Map(
    PRESETS.map((preset) => [
      preset.template,
      Object.fromEntries(preset.fields.map((f) => [f.key, String(f.default)]))
    ])
  );

  let activeTemplate = PRESETS[0].template;
  let busy = false;
  let tabButtons = [];
  let fieldsEl = null;
  let errorEl = null;
  let submitBtn = null;

  const currentPreset = () => PRESETS.find((p) => p.template === activeTemplate) || PRESETS[0];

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

  function renderFields() {
    if (!fieldsEl) return;
    const preset = currentPreset();
    const state = valuesByTemplate.get(preset.template);
    const nodes = [];

    for (const field of preset.fields) {
      const wrap = el("label", `diagram-field${field.full ? " diagram-field-full" : ""}`);
      const lbl = el("span", "diagram-label", field.label);
      const input = document.createElement("input");
      input.className = "diagram-input";
      input.type = field.type;
      input.name = field.key;
      input.value = state[field.key] ?? "";
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.step !== undefined) input.step = String(field.step);
      if (field.min !== undefined) input.min = String(field.min);
      if (field.max !== undefined) input.max = String(field.max);
      if (field.required) input.required = true;
      input.disabled = busy;
      input.addEventListener("input", () => {
        state[field.key] = input.value;
        clearError();
      });
      wrap.append(lbl, input);
      nodes.push(wrap);
    }

    fieldsEl.replaceChildren(...nodes);
  }

  function selectPreset(template) {
    if (busy) return;
    activeTemplate = template;
    for (const btn of tabButtons) {
      btn.setAttribute("aria-selected", String(btn.dataset.template === activeTemplate));
    }
    clearError();
    renderFields();
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    if (submitBtn) {
      submitBtn.disabled = busy;
      submitBtn.textContent = busy ? "Verifying math…" : "Insert Verified Diagram";
    }
    if (fieldsEl) {
      for (const inp of fieldsEl.querySelectorAll("input")) inp.disabled = busy;
    }
    for (const btn of tabButtons) btn.disabled = busy;
  }

  function buildParams(preset) {
    const raw = valuesByTemplate.get(preset.template) || {};
    const params = {};
    for (const field of preset.fields) {
      const val = String(raw[field.key] ?? "").trim();
      if (field.type === "number") {
        if (field.optional && val === "") continue;
        params[field.key] = val === "" ? NaN : Number(val);
      } else if (field.optional) {
        if (val) params[field.key] = val;
      } else {
        params[field.key] = val;
      }
    }
    return params;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (busy) return;

    const preset = currentPreset();
    const formParams = buildParams(preset);
    const validationError = preset.validate(formParams);
    if (validationError) {
      showError(validationError);
      return;
    }

    const apiParams = preset.toApiParams ? preset.toApiParams(formParams) : formParams;

    clearError();
    setBusy(true);
    try {
      const res = await api("/api/diagrams/render", {
        method: "POST",
        body: { template: preset.template, params: apiParams }
      });
      const diagram = res?.diagram;
      if (!diagram || !Array.isArray(diagram.elements) || diagram.elements.length === 0) {
        throw new Error("The server returned an empty diagram specification.");
      }
      const assertionsPassed = res?.assertionsPassed !== false;
      const rawMeta = res?.meta && typeof res.meta === "object" ? res.meta : {};
      const summary = rawMeta.summary || preset.summarizeMeta?.(rawMeta) || "";
      const meta = summary ? { ...rawMeta, summary } : rawMeta;
      const title = rawMeta.title || preset.buildTitle(formParams);

      onInsertDiagram?.({
        diagram,
        assertionsPassed,
        meta,
        title,
        template: preset.template
      });
      close();
    } catch (err) {
      const msg = err?.message || "Could not render verified diagram. Please check your inputs.";
      showError(msg);
      onError?.(msg);
    } finally {
      setBusy(false);
    }
  }

  function buildPopoverContent() {
    if (!popoverEl) return;

    const head = el("div", "diagram-head");
    const headLeft = el("div", "diagram-head-left");
    headLeft.append(
      el("h3", "diagram-title", "Verified Diagram"),
      el("span", "diagram-verified-pill", "✓ Math-checked")
    );
    const closeBtn = el("button", "icon-btn small diagram-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.addEventListener("click", close);
    head.append(headLeft, closeBtn);

    const tabs = el("div", "diagram-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Diagram presets");
    tabButtons = PRESETS.map((preset) => {
      const btn = el("button", "diagram-tab", preset.tabLabel);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.dataset.template = preset.template;
      btn.setAttribute("aria-selected", String(preset.template === activeTemplate));
      btn.addEventListener("click", () => selectPreset(preset.template));
      return btn;
    });
    tabs.append(...tabButtons);

    const form = el("form", "diagram-form");
    form.setAttribute("novalidate", "");
    form.addEventListener("submit", handleSubmit);

    fieldsEl = el("div", "diagram-fields");
    errorEl = el("p", "diagram-error");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;

    submitBtn = el("button", "btn primary diagram-submit", "Insert Verified Diagram");
    submitBtn.type = "submit";

    form.append(fieldsEl, errorEl, submitBtn);
    popoverEl.replaceChildren(head, tabs, form);
    renderFields();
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

  function open() {
    if (!popoverEl) return;
    clearError();
    popoverEl.hidden = false;
    triggerBtn?.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutsidePointerDown);
    document.addEventListener("keydown", onKeyDown);
    const firstInput = popoverEl.querySelector("input");
    if (firstInput && !firstInput.disabled) firstInput.focus();
  }

  function close() {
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
