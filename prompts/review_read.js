// Transcribes the lines of a student's worked solution, one image per line. Bump `version` on any change to text or validate().
import { compileExpression, parseRelation } from "../public/mathexpr.js";
import { derivativeName } from "../lib/review/steps.js";

const SYSTEM = `Each image is one line of a student's handwritten math or science work, dark ink on white, in reading order. Course material may be in French or English.
For each line return:
- "text": exactly what is written, as plain math text; words in their original language. Do not correct anything.
- "formula": the math of the line in this calculator syntax, or null if the line has no formula: + - * / ^ ( ), sqrt(), sin, cos, tan, exp, ln, log, abs, pi, e; letters for variables; write products explicitly with *; write f'(x) for derivatives; keep one "=" if the line has one; a line that starts with "=" continues the previous line, so keep the leading "=". Do not fix mistakes: write what the student wrote.
- "relation": "identity" if the line claims two expressions are equal for all values (simplifying, expanding, computing a derivative), "equation" if it is a condition to solve for an unknown, "none" otherwise.
- "confidence": 0 to 1, how sure you are of the reading.
Return one JSON object and nothing else: {"lines": [{"text", "formula", "relation", "confidence"}]} with exactly N entries in image order.`;

// A formula is kept only when the app can read it (a derivative on the left, like f'(x), is fine).
function readable(formula) {
  const f = formula.trim();
  const rel = parseRelation(f);
  if (!rel) return Boolean(compileExpression(f));
  const left = rel.lhsText === "" || Boolean(rel.lhs) || Boolean(derivativeName(rel.lhsText));
  return left && Boolean(rel.rhs);
}

// input: { n, images: [dataUrl] }
export default {
  id: "review_read",
  version: 1,
  role: "tutor",
  feature: "review",
  temperature: 0,
  maxTokens: 2500,
  requireKey: "lines",
  system: (input) => SYSTEM.replace("exactly N entries", `exactly ${input.n} entries`),
  user(input) {
    const parts = [{ type: "text", text: `${input.n} line${input.n === 1 ? "" : "s"} follow, one image each.` }];
    for (const url of input.images) parts.push({ type: "image_url", image_url: { url } });
    return parts;
  },
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.lines)) return { ok: false, errors: ['the reply must contain a "lines" list'] };
    if (obj.lines.length !== input.n) return { ok: false, errors: [`expected exactly ${input.n} entries, got ${obj.lines.length}`] };
    const lines = obj.lines.map((l) => {
      const formula = typeof l?.formula === "string" && l.formula.trim() && readable(l.formula) ? l.formula.trim().slice(0, 300) : null;
      const relation = ["identity", "equation", "none"].includes(l?.relation) ? l.relation : "none";
      const c = Number(l?.confidence);
      return { text: typeof l?.text === "string" ? l.text.trim().slice(0, 300) : "", formula, relation, confidence: Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0.5 };
    });
    return { ok: true, value: { lines } };
  }
};
