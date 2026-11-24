// An independent solver for verification. Bump `version` on any change to text or validate().
const SYSTEM = `You are a strong student solving an exam question from a university course, using the course's notation. Work carefully, step by step, then give the final answer of each sub-question.
If the question is ill-posed (missing data, contradictory, ambiguous, no solution, or more than one reasonable reading), say so for that sub-question and explain briefly.
Return one JSON object and nothing else:
{"work": "your reasoning, concise", "answers": [{"part": "a)", "answer": "final answer, or \\"(proof)\\" / \\"(explanation)\\"", "illPosed": false, "issue": ""}]}`;

// input: { statementMd, subparts: [{label, statementMd, points}], material: [{title, text}] }
export default {
  id: "exam_solve",
  version: 1,
  role: "reasoning",
  feature: "exam_verify",
  temperature: 0.7,
  maxTokens: 3000,
  requireKey: "answers",
  system: SYSTEM,
  user(input) {
    const out = [input.statementMd, ...input.subparts.map((p) => `${p.label} (${p.points} pts) ${p.statementMd}`), "", "Course material:"];
    let used = 0;
    for (const m of input.material) {
      const t = `${m.title}\n${m.text}`;
      if (used + t.length > 4000) break;
      used += t.length;
      out.push(t);
    }
    return out.join("\n");
  },
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.answers)) return { ok: false, errors: ['the reply must contain an "answers" list'] };
    const answers = input.subparts.map((p) => {
      const a = obj.answers.find((x) => x?.part === p.label);
      return a && { part: p.label, answer: String(a.answer ?? "").trim(), illPosed: a.illPosed === true, issue: String(a.issue ?? "").trim() };
    });
    if (answers.some((a) => !a)) return { ok: false, errors: input.subparts.filter((p, i) => !answers[i]).map((p) => `missing an answer for ${p.label}`) };
    return { ok: true, value: { work: String(obj.work ?? "").slice(0, 4000), answers } };
  }
};
