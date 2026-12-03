// Hidden analysis of the student's explanation (never shown). Bump `version` on any change to text or validate().
function buildSystem(allowDiagram) {
  const wrongDrawingRule = allowDiagram
    ? `"wrong_drawing" (the classmate draws its own wrong picture so the student must correct it; use for spatial, graphical or process ideas, at most every third turn), `
    : "";
  const wrongDrawingHint = allowDiagram
    ? ` (for "wrong_drawing", describe precisely what it will draw wrong)`
    : "";
  return `You are an expert examiner for a university course. A student is explaining a topic in their own words to check their understanding. You have the true course material. Compare the student's explanation with it. Course material may be in French or English.
Keep a running analysis across turns. You get the previous state with ids: keep existing ids, mark items "addressed": true when the student has now fixed or covered them, and add new items with new ids (g<n> for gaps, e<n> for errors).
- "covered": key concepts the student explained correctly.
- "gaps": important concepts of the topic the student has not explained yet or explained too vaguely to show understanding. importance 3 = central to the topic, 1 = detail. Only list what a good explanation of THIS topic at this course's level must contain.
- "errors": wrong statements in the student's explanation: what they claimed and the correct version ("correction"). Be strict about real errors and do not flag different but correct wording.
- "understanding": 0 to 1, how well the explanation so far shows understanding.
- "next_probe": what a curious classmate who does not know the topic should ask next, to make the student discover the most important unaddressed error or gap by themselves:
  - "targetId": the id of the error or gap to target (errors before gaps; higher importance first; do not target the same item more than twice in a row),
  - "strategy": "question" (ask a naive but pointed question), ${wrongDrawingRule}"ask_example" (ask for a concrete example or a case), or "wrap_up" (only when there are no unaddressed errors and no unaddressed gaps of importance 2 or 3),
  - "misconception": the plausible wrong belief the classmate holds about this point, as the classmate would say it${wrongDrawingHint},
  - "questionFocus": what exactly the classmate is confused about, phrased WITHOUT the correct answer,
  - "correctAnswer": the correct fact the student should arrive at (hidden; used only to check that nobody gives it away).
Return one JSON object and nothing else:
{"covered": [...], "gaps": [{"id", "concept", "importance", "addressed"}], "errors": [{"id", "studentClaim", "correction", "addressed"}], "understanding": n, "next_probe": {"targetId", "strategy", "misconception", "questionFocus", "correctAnswer"}}`;
}

export const STRATEGIES = ["question", "wrong_drawing", "ask_example", "wrap_up"];
const s = (v, n = 400) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// input: { topic, material: [{label, title, text}], previous: state|null, conversation: [{who, text}], explanation: string, _enableFreehandDiagram?: boolean }
export default {
  id: "explain_analyze",
  version: 2,
  role: "reasoning",
  feature: "explain",
  temperature: 0.2,
  maxTokens: 3000,
  requireKey: "next_probe",
  system: (input) => buildSystem(input?._enableFreehandDiagram === true),
  user(input) {
    const prev = input.previous ? JSON.stringify({ covered: input.previous.covered, gaps: input.previous.gaps, errors: input.previous.errors }) : "none";
    return [
      `Topic: ${input.topic}`, "Course material:", ...input.material.map((m) => `[${m.label}] ${m.title}\n${m.text}`),
      `Previous analysis: ${prev}`, "Conversation so far:", ...input.conversation.map((c) => `${c.who}: ${c.text}`),
      "The student's explanation so far (all their messages):", input.explanation
    ].join("\n");
  },
  validate(obj, input) {
    if (!obj || typeof obj !== "object") return { ok: false, errors: ["the reply is not a JSON object"] };
    if (!obj.next_probe || typeof obj.next_probe !== "object") return { ok: false, errors: ['"next_probe" is missing'] };
    const gaps = (Array.isArray(obj.gaps) ? obj.gaps : []).filter((g) => g && s(g.concept))
      .map((g) => ({ id: s(g.id, 20), concept: s(g.concept), importance: Math.min(3, Math.max(1, Math.round(Number(g.importance) || 2))), addressed: g.addressed === true }));
    const errors = (Array.isArray(obj.errors) ? obj.errors : []).filter((e) => e && s(e.studentClaim))
      .map((e) => ({ id: s(e.id, 20), studentClaim: s(e.studentClaim), correction: s(e.correction), addressed: e.addressed === true }));
    const known = new Set([...gaps.map((g) => g.id), ...errors.map((e) => e.id), ...(input.previous?.gaps || []).map((g) => g.id), ...(input.previous?.errors || []).map((e) => e.id)]);
    const p = obj.next_probe;
    const allowed = input?._enableFreehandDiagram === true ? STRATEGIES : STRATEGIES.filter((x) => x !== "wrong_drawing");
    const strategy = allowed.includes(p.strategy) ? p.strategy : "question";
    const targetId = typeof p.targetId === "string" && p.targetId ? p.targetId : null;
    if (strategy !== "wrap_up" && targetId && !known.has(targetId)) return { ok: false, errors: [`next_probe.targetId ${targetId} does not exist`] };
    return {
      ok: true,
      value: {
        covered: (Array.isArray(obj.covered) ? obj.covered : []).map((c) => s(c)).filter(Boolean).slice(0, 30), gaps, errors,
        understanding: Math.min(1, Math.max(0, Number(obj.understanding) || 0)),
        next_probe: { targetId, strategy, misconception: s(p.misconception), questionFocus: s(p.questionFocus), correctAnswer: s(p.correctAnswer) }
      }
    };
  }
};
