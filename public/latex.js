// latexToPlain(s): readable plain text from LaTeX. Used by markdown.js (DOM) and, from Phase 4B, by render.js (canvas),
// which already draws ^ and _ raised and lowered. No DOM access: the server tests import this file too.
const GREEK = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", vartheta: "θ", iota: "ι",
  kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ",
  chi: "χ", psi: "ψ", omega: "ω", Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω"
};
const SYMBOLS = {
  cdot: "·", times: "×", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", infty: "∞", to: "→", rightarrow: "→",
  Rightarrow: "⇒", Leftarrow: "⇐", iff: "⇔", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", cup: "∪", cap: "∩", forall: "∀", exists: "∃",
  partial: "∂", nabla: "∇", int: "∫", sum: "Σ", prod: "Π", pm: "±", mid: "|", ldots: "…", dots: "…", cdots: "⋯", circ: "∘", equiv: "≡",
  sim: "∼", propto: "∝", emptyset: "∅", land: "∧", lor: "∨", neg: "¬", perp: "⊥", angle: "∠", degree: "°"
};
const NAMES = new Set(["lim", "log", "ln", "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "exp", "min", "max", "sup", "inf", "det", "dim", "ker", "gcd", "arg", "deg", "Pr"]);
const BLACKBOARD = { N: "ℕ", Z: "ℤ", Q: "ℚ", R: "ℝ", C: "ℂ", P: "ℙ", E: "𝔼" };
const SPACES = new Set([",", ";", "!", ":", " ", "quad", "qquad"]);

// Returns the content of the balanced {...} group starting at s[i] === "{", and the index after it.
function group(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "\\") { j++; continue; }
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  return [s.slice(i + 1), s.length];
}

const isSingle = (t) => /^[A-Za-z0-9.]+$/.test(t.trim()) || /^[^\s()+\-*/]$/.test(t.trim());

function convert(s) {
  let out = "";
  let i = 0;
  const arg = () => {
    while (s[i] === " ") i++;
    if (s[i] === "{") {
      const [inner, next] = group(s, i);
      i = next;
      return convert(inner);
    }
    if (s[i] === "\\") {
      const m = s.slice(i).match(/^\\[A-Za-z]+/);
      if (m) {
        i += m[0].length;
        return convert(m[0]);
      }
    }
    return s[i] ? s[i++] : "";
  };
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      const m = s.slice(i + 1).match(/^[A-Za-z]+/);
      if (!m) {
        const sym = s[i + 1] ?? "";
        i += 2;
        if (SPACES.has(sym)) out += " ";
        else if (sym === "{" || sym === "}" || sym === "%" || sym === "$" || sym === "&" || sym === "_" || sym === "#") out += sym;
        else if (sym === "\\") out += " ";
        continue;
      }
      const cmd = m[0];
      i += 1 + cmd.length;
      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        const a = arg();
        const b = arg();
        out += `${isSingle(a) ? a : `(${a})`}/${isSingle(b) ? b : `(${b})`}`;
      } else if (cmd === "sqrt") {
        out += `√(${arg()})`;
      } else if (cmd === "mathbb") {
        const a = arg();
        out += BLACKBOARD[a] || a;
      } else if (["text", "mathrm", "mathbf", "mathit", "textbf", "textit", "mathcal", "operatorname", "boldsymbol", "vec", "overline", "hat", "bar"].includes(cmd)) {
        out += arg();
      } else if (cmd === "left" || cmd === "right" || cmd === "big" || cmd === "Big" || cmd === "bigg") {
        if (s[i] === "." ) i++;   // \left. and \right. are invisible delimiters
      } else if (cmd in GREEK) out += GREEK[cmd];
      else if (cmd in SYMBOLS) out += SYMBOLS[cmd];
      else if (NAMES.has(cmd)) out += cmd;
      else if (cmd === "quad" || cmd === "qquad") out += " ";
      else out += cmd;
      continue;
    }
    if (c === "^" || c === "_") {
      i++;
      const a = arg();
      out += `${c}${a.length <= 1 || /^[A-Za-z0-9]$/.test(a) ? a : `(${a})`}`;
      continue;
    }
    if (c === "{" || c === "}") { i++; continue; }
    out += c;
    i++;
  }
  return out;
}

export function latexToPlain(s) {
  return convert(String(s ?? "")).replace(/[ \t]{2,}/g, " ").trim();
}
