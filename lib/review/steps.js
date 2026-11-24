// Turns transcribed lines of a worked solution into steps with compiled sides, chains, definitions and derivative claims.
import { compileExpression, parseRelation } from "../../public/mathexpr.js";

const DEF_RE = /^([a-z])\s*\(\s*x\s*\)$/i;
const DERIV_RES = [
  /^([a-z])\s*['′’]\s*(?:\(\s*x\s*\))?$/i,           // f'(x), f'
  /^d\s*\/\s*dx\s*\(?\s*([a-z])\s*(?:\(\s*x\s*\))?\s*\)?$/i,   // d/dx f, d/dx (f(x))
  /^\(\s*([a-z])\s*(?:\(\s*x\s*\))?\s*\)\s*['′’]$/i    // (f)'
];

export const derivativeName = (text) => {
  for (const re of DERIV_RES) {
    const m = re.exec(String(text || "").trim());
    if (m) return m[1].toLowerCase();
  }
  return null;
};

// lines: [{ id, box, text, formula, relation, confidence }] in reading order.
// Returns steps: { index, lineIds, box, text, formula, relation, confidence, lhsText, rhsText, lhs, rhs, chain, defines, derivativeOf }.
export function buildSteps(lines) {
  const steps = [];
  const defs = {};   // function name -> compiled expression of its definition
  for (const [index, line] of lines.entries()) {
    const step = {
      index, lineIds: [line.id], box: line.box, text: line.text || "", formula: line.formula || null,
      relation: line.relation || "none", confidence: typeof line.confidence === "number" ? line.confidence : 1,
      lhsText: null, rhsText: null, lhs: null, rhs: null, chain: false, defines: null, derivativeOf: null
    };
    if (step.formula) {
      const f = step.formula.trim();
      const prev = [...steps].reverse().find((s) => s.formula && (s.rhsText || s.lhsText));
      if (f.startsWith("=") && prev) {
        // A continuation: "= expr" continues the previous formula's right-hand side.
        step.chain = true;
        step.relation = "identity";
        step.lhsText = prev.rhsText ?? prev.lhsText;
        step.rhsText = f.slice(1).trim();
        step.lhs = compileExpression(step.lhsText);
        step.rhs = compileExpression(step.rhsText);
      } else {
        const rel = parseRelation(f);
        if (rel) {
          Object.assign(step, { lhsText: rel.lhsText, rhsText: rel.rhsText, lhs: rel.lhs, rhs: rel.rhs });
        } else {
          // an expression without "=": it stands for its own value
          Object.assign(step, { lhsText: null, rhsText: f, rhs: compileExpression(f) });
        }
      }
      const def = step.lhsText && DEF_RE.exec(step.lhsText);
      if (def && step.rhs && !step.chain) {
        step.defines = def[1].toLowerCase();
        defs[step.defines] = step.rhs;
      }
      const d = step.lhsText && derivativeName(step.lhsText);
      if (d && !step.chain) step.derivativeOf = d;
    }
    steps.push(step);
  }
  return { steps, defs };
}
