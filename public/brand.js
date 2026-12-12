// LemanThink brand identity, Prof Hoo owl mascot SVG, and EPFL Moodle 1-click sync modal.
import { api } from "./api.js";
import { explainError } from "./errors.js";

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Returns YYYY-MM-DD in local time `daysAhead` days from today.
export function defaultExamDateIso(daysAhead = 28) {
  const d = new Date();
  d.setDate(d.getDate() + Number(daysAhead || 0));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// Minimal Swiss-editorial inline SVG markup for Prof Hoo.
// Explicit inline width/height and shape fill/stroke attributes guard against the global `svg` rule in styles.css.
export function profHooMarkup(size = 32) {
  const s = Math.max(12, Math.round(Number(size) || 32));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 48 48" class="prof-hoo-svg" style="width:${s}px;height:${s}px;display:block;flex:none;" aria-hidden="true" focusable="false">` +
    `<path d="M12.5 16.5 L10.2 9.2 L17.6 12.6 C19.6 11.8 21.8 11.4 24 11.4 C26.2 11.4 28.4 11.8 30.4 12.6 L37.8 9.2 L35.5 16.5 C38.1 19.6 39.5 23.8 39.5 28.4 C39.5 37.8 33.2 44.2 24 44.2 C14.8 44.2 8.5 37.8 8.5 28.4 C8.5 23.8 9.9 19.6 12.5 16.5 Z" fill="#262626" stroke="none"/>` +
    `<path d="M24 3.2 L35.8 7.5 L24 11.4 L12.2 7.5 Z" fill="#262626" stroke="#FCFBF8" stroke-width="0.9" stroke-linejoin="round"/>` +
    `<path d="M33.2 8.6 C36.2 9.6 37.4 11.6 37.4 14.5" fill="none" stroke="#E60000" stroke-width="1.6" stroke-linecap="round"/>` +
    `<circle cx="37.4" cy="15.4" r="1.4" fill="#E60000" stroke="none"/>` +
    `<circle cx="18.2" cy="22.8" r="7.4" fill="#FCFBF8" stroke="none"/>` +
    `<circle cx="29.8" cy="22.8" r="7.4" fill="#FCFBF8" stroke="none"/>` +
    `<path d="M16 27.6 Q24 32.5 32 27.6 L30 22 L18 22 Z" fill="#FCFBF8" stroke="none"/>` +
    `<path d="M15.4 35.8 C17.6 32.2 20.6 31 24 31 C27.4 31 30.4 32.2 32.6 35.8 C30.8 40.6 27.7 42.6 24 42.6 C20.3 42.6 17.2 40.6 15.4 35.8 Z" fill="#FCFBF8" stroke="none"/>` +
    `<circle cx="18.2" cy="22.8" r="5.3" fill="#FFFFFF" stroke="#262626" stroke-width="2"/>` +
    `<circle cx="29.8" cy="22.8" r="5.3" fill="#FFFFFF" stroke="#262626" stroke-width="2"/>` +
    `<path d="M23.4 22.4 Q24 21.5 24.6 22.4" fill="none" stroke="#262626" stroke-width="2" stroke-linecap="round"/>` +
    `<circle cx="18.5" cy="22.9" r="2.1" fill="#262626" stroke="none"/>` +
    `<circle cx="19.3" cy="22.0" r="0.8" fill="#FFFFFF" stroke="none"/>` +
    `<circle cx="29.5" cy="22.9" r="2.1" fill="#262626" stroke="none"/>` +
    `<circle cx="30.3" cy="22.0" r="0.8" fill="#FFFFFF" stroke="none"/>` +
    `<path d="M21.9 26.5 L24 30.4 L26.1 26.5 Q24 25.6 21.9 26.5 Z" fill="#D97706" stroke="none"/>` +
    `<path d="M19.1 33.4 L24 35.7 L19.1 38.0 Z" fill="#E60000" stroke="none"/>` +
    `<path d="M28.9 33.4 L24 35.7 L28.9 38.0 Z" fill="#E60000" stroke="none"/>` +
    `<circle cx="24" cy="35.7" r="1.45" fill="#B80000" stroke="none"/>` +
    `<ellipse cx="19.6" cy="44.2" rx="2.4" ry="1.2" fill="#D97706" stroke="none"/>` +
    `<ellipse cx="28.4" cy="44.2" rx="2.4" ry="1.2" fill="#D97706" stroke="none"/>` +
    `</svg>`;
}

// Returns a DOM span wrapping Prof Hoo's inline SVG cleanly.
export function profHooSvg(size = 32) {
  const badge = document.createElement("span");
  badge.className = "prof-hoo-badge";
  badge.setAttribute("aria-hidden", "true");
  badge.innerHTML = profHooMarkup(size);
  return badge;
}

// Brand lockup: Prof Hoo badge + Fraunces wordmark + optional Caveat subtitle.
export function createBrandLockup({ compact = false, subtitle = "with Prof Hoo" } = {}) {
  return h(
    "div",
    { class: compact ? "brand-lockup compact" : "brand-lockup" },
    profHooSvg(compact ? 28 : 38),
    h("span", { class: "brand-wordmark" }, "LemanThink"),
    subtitle ? h("span", { class: "brand-sub" }, subtitle) : null
  );
}

// Rich, PII-free EPFL BA1 demo course payload for POST /api/moodle/import.
export const DEMO_MOODLE_PAYLOAD = {
  courseTitle: "Analysis I & Physics I — EPFL Demo Course",
  moodleUrl: "/moodle-demo.html",
  examDate: defaultExamDateIso(28),
  weeks: [
    {
      weekNum: 1,
      title: "Limits, Continuity & ε–δ Proofs",
      topics: ["Epsilon-Delta Limits", "Continuity & IVT", "Squeeze Theorem"],
      items: [
        {
          title: "Week 1 Slides — Formal Limits & Continuity",
          type: "slides",
          url: "/moodle-demo.html#week-1",
          contentText:
            "Definition (ε–δ limit): lim_{x->a} f(x) = L iff for every ε > 0 there exists δ > 0 such that 0 < |x - a| < δ implies |f(x) - L| < ε. Continuity at a requires lim_{x->a} f(x) = f(a). Intermediate Value Theorem (IVT): if f is continuous on [a, b] and y lies between f(a) and f(b), then there exists c in [a, b] with f(c) = y."
        },
        {
          title: "Série 1 — ε–δ Proofs & Squeeze Theorem Exercises",
          type: "exercises",
          url: "/moodle-demo.html#week-1",
          contentText:
            "Ex 1.1: Prove directly via ε–δ that lim_{x->2} (3x - 1) = 5 and lim_{x->3} x^2 = 9 (choose δ = min(1, ε/7)). Ex 1.2: Use the Squeeze Theorem to evaluate lim_{x->0} x^2 sin(1/x) = 0. Ex 1.3: Show x^3 + x - 1 = 0 has a unique root in (0, 1) using IVT and strict monotonicity."
        },
        {
          title: "Week 1 Summary Notes — Common ε–δ Pitfalls",
          type: "notes",
          url: "/moodle-demo.html#week-1",
          contentText:
            "Key exam strategy: bound the extra factor |x + a| first by restricting δ <= 1 so |x - a| < 1 gives |x + a| <= 2|a| + 1. Never let δ depend on x; δ may depend only on ε and a. For Squeeze Theorem, verify both bounding functions converge to the same limit."
        }
      ]
    },
    {
      weekNum: 2,
      title: "Differentiation, Taylor Expansions & L'Hôpital",
      topics: ["Chain & Implicit Differentiation", "Taylor Polynomials", "L'Hôpital's Rule"],
      items: [
        {
          title: "Week 2 Slides — Derivatives & Taylor's Theorem",
          type: "slides",
          url: "/moodle-demo.html#week-2",
          contentText:
            "Chain rule: (f o g)'(x) = f'(g(x)) g'(x). Taylor expansion of order n around a: f(x) = sum_{k=0}^n f^{(k)}(a)/k! (x - a)^k + R_n(x), with Peano remainder o((x-a)^n) or Lagrange remainder f^{(n+1)}(c)/(n+1)! (x-a)^{n+1}. Standard Maclaurin series: e^x = 1 + x + x^2/2 + ..., sin(x) = x - x^3/6 + ..., cos(x) = 1 - x^2/2 + x^4/24 - ..., ln(1+x) = x - x^2/2 + x^3/3 - ...."
        },
        {
          title: "Série 2 — Taylor Expansions & Indeterminate Limits",
          type: "exercises",
          url: "/moodle-demo.html#week-2",
          contentText:
            "Ex 2.1: Compute lim_{x->0} (sin(x) - x + x^3/6) / x^5 via order-5 Taylor expansion (answer: 1/120). Ex 2.2: Find dy/dx on the curve x^3 + y^3 = 6xy using implicit differentiation. Ex 2.3: Verify hypotheses before applying L'Hôpital's Rule to lim_{x->0+} x ln(x)."
        },
        {
          title: "Week 2 Summary Notes — When Taylor Beats L'Hôpital",
          type: "notes",
          url: "/moodle-demo.html#week-2",
          contentText:
            "For rational combinations of sin, cos, exp, and ln near 0, Taylor expansions avoid repeated quotient-rule algebra and cleanly expose the leading non-cancelling power. Always track the Peano order o(x^n) carefully across products and compositions."
        }
      ]
    },
    {
      weekNum: 3,
      title: "Integration Techniques & Improper Integrals",
      topics: ["Integration by Parts", "Trigonometric Substitution", "Improper Integral Convergence"],
      items: [
        {
          title: "Week 3 Slides — Primitives & Improper Integrals",
          type: "slides",
          url: "/moodle-demo.html#week-3",
          contentText:
            "Integration by parts: integral u dv = u v - integral v du. Trigonometric substitutions: sqrt(a^2 - x^2) -> x = a sin(t), sqrt(a^2 + x^2) -> x = a tan(t), sqrt(x^2 - a^2) -> x = a sec(t). Improper integral p-test: integral_1^infty x^{-p} dx converges iff p > 1; integral_0^1 x^{-p} dx converges iff p < 1."
        },
        {
          title: "Série 3 — Integration & Convergence Tests",
          type: "exercises",
          url: "/moodle-demo.html#week-3",
          contentText:
            "Ex 3.1: Evaluate integral x^2 e^{-x} dx and integral e^x cos(x) dx using repeated integration by parts. Ex 3.2: Compute integral dx / (x^2 + 4)^{3/2} via x = 2 tan(t). Ex 3.3: Determine convergence of integral_1^infty ln(x) / x^2 dx and integral_0^infty sin(x)/x dx."
        },
        {
          title: "Week 3 Summary Notes — Splitting Improper Integrals",
          type: "notes",
          url: "/moodle-demo.html#week-3",
          contentText:
            "When an integrand has singularities both near 0 and at infinity (e.g., integral_0^infty x^{-p}/(1+x) dx), split at x = 1 and test each piece separately. Compare asymptotic behavior as x -> 0+ and x -> infty against benchmark p-integrals."
        }
      ]
    },
    {
      weekNum: 4,
      title: "Kinematics, Projectile Motion & Reference Frames",
      topics: ["2D Projectile Trajectories", "Relative Velocity", "Circular Acceleration"],
      items: [
        {
          title: "Week 4 Slides — 2D Kinematics & Circular Motion",
          type: "slides",
          url: "/moodle-demo.html#week-4",
          contentText:
            "Projectile motion with initial speed v_0 at angle theta: x(t) = v_0 cos(theta) t, y(t) = y_0 + v_0 sin(theta) t - (1/2) g t^2. Horizontal range on level ground: R = (v_0^2 / g) sin(2 theta), maximized at theta = 45 deg. Polar/Frenet acceleration on radius R: a = a_t e_t + (v^2 / R) e_n. Galilean velocity addition: v_{A/C} = v_{A/B} + v_{B/C}."
        },
        {
          title: "Série 4 — Projectiles, Boat Crossing & Banked Curves",
          type: "exercises",
          url: "/moodle-demo.html#week-4",
          contentText:
            "Ex 4.1: A ball is launched from height h = 15 m at v_0 = 20 m/s and theta = 30 deg; find flight time, impact speed, and impact angle. Ex 4.2: A swimmer crosses a 60 m river flowing at 1.2 m/s with still-water speed 2.0 m/s; find upstream heading for straight crossing. Ex 4.3: Compute total acceleration magnitude for a car accelerating tangentially at 1.5 m/s^2 on a 40 m radius curve at 12 m/s."
        },
        {
          title: "Week 4 Summary Notes — Reference Frame Sign Checks",
          type: "notes",
          url: "/moodle-demo.html#week-4",
          contentText:
            "Always draw axes and explicitly state positive x and y directions before writing kinematic equations. For circular motion, never confuse constant speed with zero acceleration: centripetal acceleration v^2/R always points radially inward."
        }
      ]
    },
    {
      weekNum: 5,
      title: "Newton's Laws, Inclined Planes & Free-Body Diagrams",
      topics: ["Free-Body Diagrams", "Static & Kinetic Friction", "Inclined Plane Equilibrium"],
      items: [
        {
          title: "Week 5 Slides — Dynamics, Friction & Coupled Blocks",
          type: "slides",
          url: "/moodle-demo.html#week-5",
          contentText:
            "Newton's Second Law in an inertial frame: sum F = m a. On an incline of angle theta, decompose weight into m g sin(theta) parallel and m g cos(theta) perpendicular to the slope. Static friction satisfies 0 <= f_s <= mu_s N (direction opposes impending slip); kinetic friction obeys f_k = mu_k N opposing relative motion."
        },
        {
          title: "Série 5 — Free-Body Diagrams & Pulley Systems",
          type: "exercises",
          url: "/moodle-demo.html#week-5",
          contentText:
            "Ex 5.1: A 4 kg block sits on a 30 deg incline (mu_s = 0.45, mu_k = 0.30); determine whether it slides and compute acceleration if pushed. Ex 5.2: Two masses m_1 and m_2 connected over a massless frictionless pulley on a rough incline; draw separate FBDs and solve for tension T and acceleration a."
        },
        {
          title: "Week 5 Summary Notes — FBD Discipline",
          type: "notes",
          url: "/moodle-demo.html#week-5",
          contentText:
            "Isolate each body in its own Free-Body Diagram. Never assume N = m g on an incline or when an angled external force acts; solve sum F_perp = 0 for N first. Check static friction threshold mu_s N before assuming the block moves."
        }
      ]
    },
    {
      weekNum: 6,
      title: "Work, Conservation of Energy & Collisions",
      topics: ["Work-Energy Theorem", "Potential Energy Wells", "Elastic & Inelastic Collisions"],
      items: [
        {
          title: "Week 6 Slides — Energy Conservation & Momentum",
          type: "slides",
          url: "/moodle-demo.html#week-6",
          contentText:
            "Work-Energy Theorem: W_net = integral F . dr = Delta K. For conservative forces F = -dU/dx, mechanical energy E = K + U is conserved; with non-conservative friction, Delta(K + U) = W_nc. Linear momentum sum p is conserved when net external impulse is zero; elastic collisions also conserve kinetic energy, while completely inelastic collisions maximize KE loss."
        },
        {
          title: "Série 6 — Energy Wells, Springs & Ballistic Pendulum",
          type: "exercises",
          url: "/moodle-demo.html#week-6",
          contentText:
            "Ex 6.1: A block of mass m compresses a spring (k) by d and slides up a rough 25 deg ramp; find maximum distance reached using W_nc = -f_k L. Ex 6.2: Given U(x) = a x^4 - b x^2, find stable/unstable equilibria and turning points for total energy E. Ex 6.3: Analyze a ballistic pendulum combining completely inelastic impact (momentum conservation) with subsequent swing (energy conservation)."
        },
        {
          title: "Week 6 Summary Notes — Momentum vs Energy at Impact",
          type: "notes",
          url: "/moodle-demo.html#week-6",
          contentText:
            "Never apply mechanical energy conservation across an inelastic collision; split multi-stage problems into (1) instantaneous collision using momentum conservation and (2) post-collision trajectory using work-energy."
        }
      ]
    }
  ]
};

function formatDaysAheadLabel(isoDate) {
  if (!isoDate) return "";
  const parts = String(isoDate).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((target - today) / 86400000);
  if (diff > 1) return `${diff} days from today`;
  if (diff === 1) return "Tomorrow";
  if (diff === 0) return "Today";
  return `${Math.abs(diff)} day${Math.abs(diff) === 1 ? "" : "s"} ago`;
}

// Opens a modal allowing 1-click EPFL Moodle demo sync (POST /api/moodle/import) or visiting /moodle-demo.html.
export function openMoodleSyncModal({ onSynced, defaultExamDate } = {}) {
  const initialDate = defaultExamDate || defaultExamDateIso(28);
  let busy = false;
  let closed = false;

  const titleId = `moodle-modal-title-${Date.now()}`;
  const errorEl = h("p", { class: "view-error moodle-modal-error", hidden: true });
  const daysHint = h("span", { class: "moodle-date-hint" }, formatDaysAheadLabel(initialDate));

  const dateInput = h("input", {
    type: "date",
    class: "text-input moodle-date-input",
    id: "moodle-sync-exam-date",
    value: initialDate,
    oninput: () => {
      daysHint.textContent = formatDaysAheadLabel(dateInput.value);
    }
  });
  dateInput.value = initialDate;

  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };

  const onKey = (e) => {
    if (e.key === "Escape" && !busy) close();
  };

  const syncBtnLabel = h("span", {}, "1-Click Sync Demo Course (6 Weeks)");
  const syncSpinner = h("span", { class: "moodle-spinner", hidden: true, "aria-hidden": "true" });

  const syncBtn = h(
    "button",
    {
      type: "button",
      class: "btn primary moodle-sync-btn",
      onclick: async () => {
        if (busy) return;
        busy = true;
        errorEl.hidden = true;
        syncBtn.disabled = true;
        dateInput.disabled = true;
        syncSpinner.hidden = false;
        syncBtnLabel.textContent = "Syncing 6 EPFL weeks & building study plan…";
        try {
          const examDate = dateInput.value || defaultExamDateIso(28);
          const payload = { ...DEMO_MOODLE_PAYLOAD, examDate };
          const result = await api("/api/moodle/import", { method: "POST", body: payload });
          busy = false;
          close();
          if (typeof onSynced === "function") onSynced(result);
        } catch (err) {
          busy = false;
          syncBtn.disabled = false;
          dateInput.disabled = false;
          syncSpinner.hidden = true;
          syncBtnLabel.textContent = "1-Click Sync Demo Course (6 Weeks)";
          errorEl.textContent = explainError(err);
          errorEl.hidden = false;
        }
      }
    },
    syncSpinner,
    syncBtnLabel
  );

  const moodleLink = h(
    "a",
    { class: "btn moodle-page-link", href: "/moodle-demo.html" },
    "Open Interactive EPFL Moodle Page →"
  );

  const weekList = h(
    "ul",
    { class: "moodle-week-preview" },
    DEMO_MOODLE_PAYLOAD.weeks.map((w) =>
      h(
        "li",
        { class: "moodle-week-row" },
        h("span", { class: "moodle-week-tag" }, `W${w.weekNum}`),
        h(
          "div",
          { class: "moodle-week-info" },
          h("strong", { class: "moodle-week-title" }, w.title),
          h(
            "div",
            { class: "moodle-week-topics" },
            w.topics.map((t) => h("span", { class: "moodle-topic-pill" }, t))
          )
        ),
        h("span", { class: "moodle-week-count" }, `${w.items.length} items`)
      )
    )
  );

  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "icon-btn small modal-close",
      "aria-label": "Close",
      onclick: () => {
        if (!busy) close();
      }
    },
    "×"
  );

  const dialog = h(
    "div",
    {
      class: "modal moodle-modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": titleId
    },
    closeBtn,
    h(
      "header",
      { class: "moodle-modal-head" },
      profHooSvg(44),
      h(
        "div",
        { class: "moodle-modal-head-text" },
        h("h2", { id: titleId, class: "moodle-modal-title" }, "Sync Course from EPFL Moodle"),
        h(
          "p",
          { class: "moodle-modal-sub" },
          "Import weekly lecture slides, exercise sheets & auto-build your exam study plan"
        )
      )
    ),
    h(
      "div",
      { class: "moodle-date-row" },
      h("label", { class: "moodle-date-label", for: "moodle-sync-exam-date" }, "Target Exam Date"),
      h("div", { class: "moodle-date-controls" }, dateInput, daysHint)
    ),
    h(
      "div",
      { class: "moodle-preview-wrap" },
      h(
        "div",
        { class: "moodle-preview-head" },
        h("span", { class: "moodle-preview-course" }, DEMO_MOODLE_PAYLOAD.courseTitle),
        h("span", { class: "moodle-preview-meta" }, "6 weeks · 18 materials · Zero PII")
      ),
      weekList
    ),
    errorEl,
    h("div", { class: "moodle-modal-actions" }, syncBtn, moodleLink)
  );

  const overlay = h(
    "div",
    {
      class: "modal-backdrop",
      onclick: (e) => {
        if (e.target === overlay && !busy) close();
      }
    },
    dialog
  );

  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
  setTimeout(() => syncBtn.focus(), 0);

  return { close };
}
