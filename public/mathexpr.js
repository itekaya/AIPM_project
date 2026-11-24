// A small, safe evaluator for one-variable formulas written by the tutor, such as "x^2 - 3x + 2",
// "2sin(x)", "sqrt(1 - x^2)" or "y = e^(-x)". No JavaScript is ever evaluated: the text is parsed
// into closures over a fixed set of operators, constants and functions.
// Used by the page to plot graphs and by the server to drop formulas it cannot read.

// Lookup tables without a prototype, so names like "constructor" are not found.
const table = (entries) => Object.freeze(Object.assign(Object.create(null), entries));
const FUNCS = table({
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  exp: Math.exp, ln: Math.log, log: Math.log10, log2: Math.log2, sqrt: Math.sqrt, cbrt: Math.cbrt,
  abs: Math.abs, floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign
});
const CONSTS = table({ pi: Math.PI, e: Math.E });
const GREEK = ["alpha", "beta", "gamma", "delta", "theta", "lambda", "mu", "sigma", "omega", "phi"];
const MAX_LENGTH = 160;

// `multi` also reads names such as x1, x_1 and greek words (for checking worked solutions).
function tokenize(src, multi = false) {
  const tokens = [];
  const re = multi
    ? /\s*(?:(\d+\.?\d*|\.\d+)|([A-Za-z]+(?:_\d+|\d*))|(\*\*|[-+*/^()|]))/y
    : /\s*(?:(\d+\.?\d*|\.\d+)|([A-Za-z]+\d*)|(\*\*|[-+*/^()|]))/y;
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i])) {
      i++;
      continue;
    }
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) return null;
    if (m[1] !== undefined) tokens.push({ t: "num", v: Number(m[1]) });
    else if (m[2] !== undefined) tokens.push({ t: "id", v: m[2].toLowerCase() });
    else tokens.push({ t: "op", v: m[3] === "**" ? "^" : m[3] });
    i = re.lastIndex;
  }
  return tokens;
}

// Splits names written together, such as "xsin" or "pix", into known parts ("x", "sin").
// In multi mode any single letter (optionally with digits or _digits) is a variable, and greek words are too.
function splitIds(tokens, multi = false) {
  const out = [];
  const known = [...Object.keys(FUNCS), ...Object.keys(CONSTS), ...(multi ? GREEK : ["x"])].sort((a, b) => b.length - a.length);
  const isVar = (v) => (multi ? GREEK.includes(v) || /^[a-z](?:_\d+|\d+)?$/.test(v) : v === "x");
  for (const tok of tokens) {
    if (tok.t !== "id" || FUNCS[tok.v] || CONSTS[tok.v] !== undefined || isVar(tok.v)) {
      out.push(tok);
      continue;
    }
    let rest = tok.v;
    while (rest) {
      const name = known.find((n) => rest.startsWith(n));
      if (name) {
        out.push({ t: "id", v: name });
        rest = rest.slice(name.length);
        continue;
      }
      const m = multi && /^[a-z](?:_\d+|\d+)?/.exec(rest);
      if (!m) return null;
      out.push({ t: "id", v: m[0] });
      rest = rest.slice(m[0].length);
    }
  }
  return out;
}

// Compiles an expression into g(scope) where scope maps variable names to numbers; returns { fn, vars } or null.
function build(src, multi) {
  const raw = tokenize(src, multi);
  const tokens = raw && splitIds(raw, multi);
  if (!tokens || !tokens.length) return null;
  const vars = new Set();
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v) => peek()?.t === "op" && peek().v === v;

  // Grammar: sum := product (("+" | "-") product)*; product := unary (("*" | "/" | implicit) unary)*;
  // unary := "-" unary | power; power := atom ("^" unary)?
  function sum() {
    let f = product();
    while (isOp("+") || isOp("-")) {
      const op = tokens[pos++].v;
      const a = f, b = product();
      f = op === "+" ? (s) => a(s) + b(s) : (s) => a(s) - b(s);
    }
    return f;
  }
  function startsAtom() {
    const tok = peek();
    return tok && (tok.t === "num" || tok.t === "id" || (tok.t === "op" && (tok.v === "(" || tok.v === "|")));
  }
  function product() {
    let f = unary();
    for (;;) {
      if (isOp("*") || isOp("/")) {
        const op = tokens[pos++].v;
        const a = f, b = unary();
        f = op === "*" ? (s) => a(s) * b(s) : (s) => a(s) / b(s);
      } else if (startsAtom() && !isOp("|")) {
        // Implicit multiplication: 2x, 3sin(x), x(x + 1), (x - 1)(x + 1).
        const a = f, b = power();
        f = (s) => a(s) * b(s);
      } else return f;
    }
  }
  function unary() {
    if (isOp("-")) {
      pos++;
      const a = unary();
      return (s) => -a(s);
    }
    if (isOp("+")) {
      pos++;
      return unary();
    }
    return power();
  }
  function power() {
    const base = atom();
    if (isOp("^")) {
      pos++;
      const ex = unary();
      return (s) => Math.pow(base(s), ex(s));
    }
    return base;
  }
  function atom() {
    const tok = tokens[pos++];
    if (!tok) throw new Error("end");
    if (tok.t === "num") return () => tok.v;
    if (tok.t === "op" && tok.v === "(") {
      const f = sum();
      if (!isOp(")")) throw new Error("paren");
      pos++;
      return f;
    }
    if (tok.t === "op" && tok.v === "|") {
      const f = sum();
      if (!isOp("|")) throw new Error("abs");
      pos++;
      return (s) => Math.abs(f(s));
    }
    if (tok.t === "id") {
      if (CONSTS[tok.v] !== undefined) return () => CONSTS[tok.v];
      if (multi ? GREEK.includes(tok.v) || /^[a-z](?:_\d+|\d+)?$/.test(tok.v) : tok.v === "x") {
        const name = tok.v;
        vars.add(name);
        return (s) => s[name];
      }
      const fn = FUNCS[tok.v];
      if (fn) {
        // sin(x), sin x, sin^2(x)
        let exp = null;
        if (isOp("^")) {
          pos++;
          exp = atom();
        }
        const arg = isOp("(") ? atom() : power();
        return exp ? (s) => Math.pow(fn(arg(s)), exp(s)) : (s) => fn(arg(s));
      }
    }
    throw new Error("token");
  }

  try {
    const f = sum();
    if (pos !== tokens.length) return null;
    const probe = {};
    for (const v of vars) probe[v] = 1.234;
    if (typeof f(probe) !== "number") return null; // must evaluate to a number
    return { fn: f, vars: [...vars].sort() };
  } catch {
    return null;
  }
}

// Returns f(x) for the formula, or null when it cannot be read.
export function compileFormula(text) {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_LENGTH) return null;
  // Drop a leading "y =" or "f(x) =", and read the usual math symbols.
  const src = text
    .replace(/^\s*(?:y|[a-z]\s*\(\s*x\s*\))\s*=/i, "")
    .replace(/[·×]/g, "*")
    .replace(/−/g, "-")
    .replace(/π/g, "pi")
    .replace(/√/g, "sqrt");
  const built = build(src, false);
  if (!built) return null;
  const scope = { x: 0 };
  return (x) => {
    scope.x = x;
    return built.fn(scope);
  };
}

// Multi-variable expressions for checking worked solutions: { fn: (scope) => number, vars: [names] } or null.
// Variables are single letters (not e), letter + digits, letter_digits and greek words; "ab" reads as a*b.
export function compileExpression(text, { maxLength = 300 } = {}) {
  if (typeof text !== "string" || !text.trim() || text.length > maxLength) return null;
  const src = text
    .replace(/[·×]/g, "*")
    .replace(/[−–]/g, "-")
    .replace(/π/g, "pi")
    .replace(/√/g, "sqrt")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3");
  return build(src, true);
}

// Splits "lhs = rhs" at its single "=" (also "≡"). Returns { lhsText, rhsText, lhs, rhs } where lhs and rhs are
// compileExpression results (null for an empty or unreadable side), or null when there is not exactly one "=".
export function parseRelation(text) {
  if (typeof text !== "string") return null;
  const t = text.replace(/≡/g, "=");
  if ((t.match(/=/g) || []).length !== 1) return null;
  const [lhsText, rhsText] = t.split("=").map((p) => p.trim());
  return { lhsText, rhsText, lhs: compileExpression(lhsText), rhs: compileExpression(rhsText) };
}
