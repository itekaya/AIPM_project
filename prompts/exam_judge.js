// Compares solver answers with the reference answers. Bump `version` on any change to text or validate().
const SYSTEM = `You compare final answers to an exam question. Answers are equivalent when they are mathematically or factually the same, even if written differently (simplified or not, different but equivalent form, rounding within 1%, same meaning in other words, French or English).
For each sub-question: decide whether it has a checkable final answer (false for proofs and open explanations), how many solvers agree with the reference answer, whether the solvers that disagree with the reference agree with each other, and list concrete issues the solvers raised.
Return one JSON object and nothing else:
{"parts": [{"part": "a)", "checkable": true, "agreeWithReference": 0-3, "majorityAlternative": "the answer most disagreeing solvers share, or null", "majorityAlternativeCount": 0-3, "illPosedCount": 0-3, "issues": ["..."]}], "referenceWrong": false, "summary": "one sentence"}`;

const int = (v, hi) => Math.min(hi, Math.max(0, Math.round(Number(v) || 0)));

// input: { reference: [{part, answer}], solves: [{ answers: [{part, answer, illPosed, issue}] }] }
export default {
  id: "exam_judge",
  version: 1,
  role: "fast",
  feature: "exam_verify",
  temperature: 0,
  maxTokens: 1500,
  requireKey: "parts",
  system: SYSTEM,
  user(input) {
    const out = ["Reference answers:", ...input.reference.map((a) => `${a.part} ${a.answer}`)];
    input.solves.forEach((s, i) => out.push(`Solver ${i + 1} answers:`, ...s.answers.map((a) => `${a.part} ${a.answer}${a.illPosed ? " [ILL-POSED]" : ""}`)));
    const issues = input.solves.flatMap((s, i) => s.answers.filter((a) => a.issue).map((a) => `Solver ${i + 1}, ${a.part}: ${a.issue}`));
    out.push("Issues raised:", ...(issues.length ? issues : ["(none)"]));
    return out.join("\n");
  },
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.parts)) return { ok: false, errors: ['the reply must contain a "parts" list'] };
    const n = input.solves.length;
    const parts = obj.parts.filter((p) => p && typeof p.part === "string").map((p) => ({
      part: p.part, checkable: p.checkable !== false, agreeWithReference: int(p.agreeWithReference, n),
      majorityAlternative: typeof p.majorityAlternative === "string" ? p.majorityAlternative : null,
      majorityAlternativeCount: int(p.majorityAlternativeCount, n), illPosedCount: int(p.illPosedCount, n),
      issues: (Array.isArray(p.issues) ? p.issues : []).filter((x) => typeof x === "string").slice(0, 5)
    }));
    const missing = input.reference.filter((r) => !parts.some((p) => p.part === r.part)).map((r) => `missing part ${r.part}`);
    if (missing.length) return { ok: false, errors: missing };
    return { ok: true, value: { parts, referenceWrong: obj.referenceWrong === true, summary: String(obj.summary ?? "").slice(0, 300) } };
  }
};
