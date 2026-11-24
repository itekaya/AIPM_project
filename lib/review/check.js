// Numeric checks of the steps of a worked solution. Code decides what is wrong wherever it can; the model only explains.
// Every check returns { status: "ok" | "error" | "unsure" | "unchecked", method: "numeric" | null, detail }.

const SAMPLES = 16;
const MIN_VALID = 6;
const unchecked = (detail = "") => ({ status: "unchecked", method: null, detail });
const done = (status, detail = "") => ({ status, method: "numeric", detail });
const close = (a, b) => Math.abs(a - b) <= 1e-6 * (1 + Math.abs(a) + Math.abs(b));

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n.toPrecision(4)).toString());
const safe = (fn, scope) => {
  try {
    const v = fn(scope);
    return Number.isFinite(v) ? v : NaN;
  } catch {
    return NaN;
  }
};
const union = (a, b) => [...new Set([...(a?.vars || []), ...(b?.vars || [])])];

// The step claims lhs = rhs for all values of the variables.
export function checkIdentity(lhs, rhs, seed = 1) {
  if (!lhs || !rhs) return unchecked("a side could not be read");
  const vars = union(lhs, rhs);
  const r = rng(seed);
  let valid = 0;
  let bad = 0;
  let example = "";
  for (let i = 0; i < SAMPLES; i++) {
    const scope = {};
    for (const v of vars) scope[v] = r() * 6 - 3;
    const a = safe(lhs.fn, scope);
    const b = safe(rhs.fn, scope);
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    valid++;
    if (!close(a, b)) {
      bad++;
      if (!example) example = `${vars.map((v) => `${v} = ${fmt(scope[v])}`).join(", ") || "at once"}: ${fmt(a)} vs ${fmt(b)}`;
    }
  }
  if (valid < MIN_VALID) return unchecked("too few values where both sides are defined");
  if (bad > 2) return done("error", example ? `at ${example}` : "");
  if (bad === 0) return done("ok");
  return done("unsure", example ? `at ${example}` : "");
}

// Roots of lhs - rhs on [-10, 10] for a single variable.
export function roots(lhs, rhs, variable) {
  const g = (x) => safe(lhs.fn, { [variable]: x }) - safe(rhs.fn, { [variable]: x });
  const N = 2000;
  const lo = -10;
  const step = 20 / N;
  const xs = [];
  const vs = [];
  for (let i = 0; i <= N; i++) {
    xs.push(lo + i * step);
    vs.push(g(lo + i * step));
  }
  const found = [];
  for (let i = 0; i <= N; i++) {
    if (Number.isNaN(vs[i])) continue;
    if (vs[i] === 0) found.push(xs[i]);
    if (i < N && !Number.isNaN(vs[i + 1]) && vs[i] * vs[i + 1] < 0) {
      let a = xs[i];
      let b = xs[i + 1];
      let fa = vs[i];
      for (let k = 0; k < 60; k++) {
        const m = (a + b) / 2;
        const fm = g(m);
        if (Number.isNaN(fm)) break;
        if (fa * fm <= 0) b = m;
        else {
          a = m;
          fa = fm;
        }
      }
      const x = (a + b) / 2;
      // a jump across a pole is not a root
      if (Math.abs(g(x)) < 1e-6 * (1 + Math.abs(vs[i]) + Math.abs(vs[i + 1]))) found.push(x);
    }
    // a double root touches zero without changing sign
    if (i > 0 && i < N && Math.abs(vs[i]) < 1e-9 && Math.abs(vs[i]) <= Math.abs(vs[i - 1]) && Math.abs(vs[i]) <= Math.abs(vs[i + 1])) found.push(xs[i]);
  }
  found.sort((a, b) => a - b);
  const out = [];
  for (const x of found) if (!out.length || Math.abs(x - out[out.length - 1]) > 1e-4) out.push(x);
  return out;
}

// prev and cur are equation steps ({ lhs, rhs }) in the same single variable.
export function checkEquationStep(prev, cur) {
  if (!prev?.lhs || !prev?.rhs || !cur?.lhs || !cur?.rhs) return unchecked("a side could not be read");
  const vars = union({ vars: union(prev.lhs, prev.rhs) }, { vars: union(cur.lhs, cur.rhs) });
  if (vars.length !== 1) return unchecked("only equations in one unknown are checked");
  const a = roots(prev.lhs, prev.rhs, vars[0]);
  const b = roots(cur.lhs, cur.rhs, vars[0]);
  if (!a.length && !b.length) return unchecked("no solutions found to compare");
  const has = (set, x) => set.some((y) => Math.abs(x - y) < 1e-4);
  const lost = a.filter((x) => !has(b, x));
  if (lost.length) return done("error", `a solution was lost (${vars[0]} = ${fmt(lost[0])})`);
  const added = b.filter((x) => !has(a, x));
  if (added.length) return done("unsure", `a solution may have been added, e.g. by squaring (${vars[0]} = ${fmt(added[0])})`);
  return done("ok");
}

// The step says f'(x) = rhs, with f defined earlier: compare with a central difference.
export function checkDerivative(rhs, def, seed = 1) {
  if (!rhs || !def) return unchecked("the function or its derivative could not be read");
  const vars = union(rhs, def);
  if (vars.some((v) => v !== "x")) return unchecked("only derivatives in x are checked");
  const r = rng(seed);
  const h = 1e-5;
  let valid = 0;
  let bad = 0;
  let example = "";
  for (let i = 0; i < SAMPLES; i++) {
    const x = r() * 6 - 3;
    const num = (safe(def.fn, { x: x + h }) - safe(def.fn, { x: x - h })) / (2 * h);
    const got = safe(rhs.fn, { x });
    if (!Number.isFinite(num) || Number.isNaN(got)) continue;
    valid++;
    if (Math.abs(num - got) > 1e-4 * (1 + Math.abs(num) + Math.abs(got))) {
      bad++;
      if (!example) example = `at x = ${fmt(x)}: the derivative is about ${fmt(num)}, the step gives ${fmt(got)}`;
    }
  }
  if (valid < MIN_VALID) return unchecked("too few values where the derivative is defined");
  if (bad > 2) return done("error", example);
  if (bad === 0) return done("ok");
  return done("unsure", example);
}

// steps and defs come from buildSteps. Returns one result per step, in order.
export function runChecks({ steps, defs }) {
  let lastEquation = null;
  return steps.map((s) => {
    let res = unchecked();
    if (s.derivativeOf) res = checkDerivative(s.rhs, defs[s.derivativeOf], s.index + 1);
    else if (s.defines) res = unchecked("a definition");
    else if (s.relation === "identity" && s.lhs && s.rhs) res = checkIdentity(s.lhs, s.rhs, s.index + 1);
    else if (s.relation === "equation" && s.lhs && s.rhs) {
      if (lastEquation) res = checkEquationStep(lastEquation, s);
      lastEquation = s;
    }
    // a probable misreading must not be reported as the student's mistake
    if (res.status === "error" && s.confidence < 0.6) res = { ...res, status: "unsure", detail: `${res.detail} (the line may be misread)`.trim() };
    return res;
  });
}
