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
const MAX_LENGTH = 160;

function tokenize(src) {
  const tokens = [];
  const re = /\s*(?:(\d+\.?\d*|\.\d+)|([A-Za-z]+\d*)|(\*\*|[-+*/^()|]))/y;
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
function splitIds(tokens) {
  const out = [];
  const names = [...Object.keys(FUNCS), ...Object.keys(CONSTS), "x"].sort((a, b) => b.length - a.length);
  for (const tok of tokens) {
    if (tok.t !== "id" || FUNCS[tok.v] || CONSTS[tok.v] !== undefined || tok.v === "x") {
      out.push(tok);
      continue;
    }
    let rest = tok.v;
    while (rest) {
      const name = names.find((n) => rest.startsWith(n));
      if (!name) return null;
      out.push({ t: "id", v: name });
      rest = rest.slice(name.length);
    }
  }
  return out;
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
  const raw = tokenize(src);
  const tokens = raw && splitIds(raw);
  if (!tokens || !tokens.length) return null;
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
      f = op === "+" ? (x) => a(x) + b(x) : (x) => a(x) - b(x);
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
        f = op === "*" ? (x) => a(x) * b(x) : (x) => a(x) / b(x);
      } else if (startsAtom() && !isOp("|")) {
        // Implicit multiplication: 2x, 3sin(x), x(x + 1), (x - 1)(x + 1).
        const a = f, b = power();
        f = (x) => a(x) * b(x);
      } else return f;
    }
  }
  function unary() {
    if (isOp("-")) {
      pos++;
      const a = unary();
      return (x) => -a(x);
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
      return (x) => Math.pow(base(x), ex(x));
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
      return (x) => Math.abs(f(x));
    }
    if (tok.t === "id") {
      if (tok.v === "x") return (x) => x;
      if (CONSTS[tok.v] !== undefined) return () => CONSTS[tok.v];
      const fn = FUNCS[tok.v];
      if (fn) {
        // sin(x), sin x, sin^2(x)
        let exp = null;
        if (isOp("^")) {
          pos++;
          exp = atom();
        }
        const arg = isOp("(") ? atom() : power();
        return exp ? (x) => Math.pow(fn(arg(x)), exp(x)) : (x) => fn(arg(x));
      }
    }
    throw new Error("token");
  }

  try {
    const f = sum();
    if (pos !== tokens.length) return null;
    if (typeof f(1.234) !== "number") return null; // must evaluate to a number
    return f;
  } catch {
    return null;
  }
}
