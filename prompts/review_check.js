// Explains flagged steps and judges the steps code could not check. Bump `version` on any change to text or validate().
const SYSTEM = `You check a student's worked solution step by step, like a careful teaching assistant. Some steps were already checked numerically by the app; those verdicts are reliable unless the transcription of that line is likely wrong.
For each step:
- If the app marked it "error": explain in one or two short sentences what is wrong in that step and why (for example "the chain rule is missing the inner derivative"). If the transcription is probably wrong instead, say "unsure" and why.
- If the app marked it "unchecked": judge it yourself: "ok", "error", "unsure" (cannot tell), or "skip" (not a reasoning step, e.g. a title). Explain errors and unsure cases briefly.
- If the app marked it "ok": answer "ok" with no explanation.
Never give the corrected result or solve the exercise: point to the mistake and the reason only, so the student can fix it. Reply in the language the student writes in. Write math as plain text (x^2, sqrt(x)).
Return one JSON object and nothing else: {"steps": [{"index": n, "status": "ok"|"error"|"unsure"|"skip", "explanation": "..."}], "comment": "one encouraging sentence about the overall work"}`;

const GENERIC = "Check this step again.";

// input: { steps: [{ index, text, formula, relation, status, detail }], context: [text], typed }
export default {
  id: "review_check",
  version: 1,
  role: "reasoning",
  feature: "review",
  temperature: 0,
  maxTokens: 2500,
  requireKey: "steps",
  system: SYSTEM,
  user: (input) => [
    input.context?.length ? `Course context:\n${input.context.join("\n---\n")}\n` : "",
    "Steps (index | text | formula | relation | app verdict | detail):",
    ...input.steps.map((s) => `${s.index} | ${s.text} | ${s.formula ?? "-"} | ${s.relation} | ${s.status} | ${s.detail || ""}`),
    `\nStudent's message: ${input.typed || "(none)"}`
  ].filter((l) => l !== "").join("\n"),
  // One entry per step. The app's "error" can never become "ok"; missing entries fall back to the app's verdict.
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.steps)) return { ok: false, errors: ['the reply must contain a "steps" list'] };
    const byIndex = new Map(obj.steps.filter((s) => s && Number.isInteger(s.index)).map((s) => [s.index, s]));
    const steps = input.steps.map((s) => {
      const got = byIndex.get(s.index);
      let status = ["ok", "error", "unsure", "skip"].includes(got?.status) ? got.status : null;
      if (s.status === "ok") status = "ok";
      else if (s.status === "error" && (status === null || status === "ok" || status === "skip")) status = "error";
      else if (s.status === "unsure" && (status === null || status === "skip")) status = "unsure";
      else if (s.status === "unchecked" && status === null) status = "skip";
      let explanation = typeof got?.explanation === "string" ? got.explanation.trim().slice(0, 200) : "";
      if ((status === "error" || status === "unsure") && !explanation) explanation = GENERIC;
      if (status === "ok" || status === "skip") explanation = "";
      return { index: s.index, status, explanation };
    });
    return { ok: true, value: { steps, comment: typeof obj.comment === "string" ? obj.comment.trim().slice(0, 300) : "" } };
  }
};
