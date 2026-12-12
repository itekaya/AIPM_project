// Writes one exam question with solution and marking scheme. Bump `version` on any change to text or validate().
const SYSTEM = (input) => `You write exam questions for a university course, in the style of the course's real exams. Write in ${input.profile.language === "en" ? "English" : "French"} and use exactly the course's notation, terminology and conventions from the material given.
Requirements:
- The question tests the given topic at the given difficulty (1 = direct application, 5 = hard multi-step problem) and type, and is solvable in the given time by a well-prepared student with only what the course teaches.
- Match the exam style: tone "${input.profile.tone}", formatting "${input.profile.formatting}", point scheme "${input.profile.pointScheme}".
- It must be well-posed: all data given, a unique answer where an answer is expected, realistic numbers that give clean results when the course's exams do.
- It must be new: do not copy or lightly reword the example exercises or the listed existing exercises; change the setting, the numbers and what is asked.
- Write a complete model solution with all steps a grader expects, the final answers per sub-question, and a marking scheme that splits the points into concrete criteria.
- Math in LaTeX: $...$ inline, $$...$$ display. Escape every backslash in JSON strings (e.g. \\\\int, \\\\mathbb{R}, \\\\to) and use \\n instead of raw line breaks inside strings.
Return one JSON object and nothing else:
{"statementMd": "context and common data of the question", "subparts": [{"label": "a)", "statementMd": "...", "points": n}], "solutionMd": "full worked solution", "finalAnswers": [{"part": "a)", "answer": "short final answer, or \\"(proof)\\" / \\"(explanation)\\" when there is none"}], "markingScheme": [{"part": "a)", "criterion": "...", "points": n}], "estimatedMinutes": n}`;

const s = (v) => (typeof v === "string" ? v.trim() : "");

// Shared by exam_generate and exam_repair. `labels` (optional) are the sub-question labels that must appear.
export function validateQuestion(obj, labels = null) {
  if (!obj || typeof obj !== "object") return { ok: false, errors: ["the reply is not a JSON object"] };
  const errors = [];
  if (!s(obj.statementMd)) errors.push("statementMd must be non-empty");
  if (!s(obj.solutionMd)) errors.push("solutionMd must be non-empty");
  const subparts = (Array.isArray(obj.subparts) ? obj.subparts : []).slice(0, 6)
    .map((p) => ({ label: s(p?.label), statementMd: s(p?.statementMd), points: Number(p?.points) }));
  if (!subparts.length || subparts.some((p) => !p.label || !p.statementMd || !(p.points > 0))) errors.push("1 to 6 subparts, each with a label, a statementMd and points > 0");
  const answers = (Array.isArray(obj.finalAnswers) ? obj.finalAnswers : []).map((a) => ({ part: s(a?.part), answer: s(a?.answer) })).filter((a) => a.part && a.answer);
  for (const p of subparts) if (p.label && !answers.some((a) => a.part === p.label)) errors.push(`finalAnswers is missing part ${p.label}`);
  if (errors.length) return { ok: false, errors };

  // marking scheme points per part are rescaled to the part's points when they do not add up
  const scheme = (Array.isArray(obj.markingScheme) ? obj.markingScheme : []).map((m) => ({ part: s(m?.part), criterion: s(m?.criterion), points: Number(m?.points) }))
    .filter((m) => m.part && m.criterion && m.points > 0);
  const markingScheme = [];
  for (const p of subparts) {
    const mine = scheme.filter((m) => m.part === p.label);
    const total = mine.reduce((a, m) => a + m.points, 0);
    if (!mine.length) markingScheme.push({ part: p.label, criterion: "Correct and justified answer", points: p.points });
    else if (Math.abs(total - p.points) <= 0.5) markingScheme.push(...mine);
    else markingScheme.push(...mine.map((m) => ({ ...m, points: Math.round((m.points / total) * p.points * 2) / 2 })));
  }
  return {
    ok: true,
    value: {
      statementMd: s(obj.statementMd), subparts, solutionMd: s(obj.solutionMd), finalAnswers: answers, markingScheme,
      estimatedMinutes: Number.isFinite(Number(obj.estimatedMinutes)) ? Math.round(Number(obj.estimatedMinutes)) : null
    }
  };
}

// input: { profile, slot, topicSummary, material: [{title, text}], exemplars: [{label, source, statementMd, solutionMd}], avoid: [{label, text}], differFrom: [string] }
export default {
  id: "exam_generate",
  version: 2,
  role: "reasoning",
  feature: "exam_generate",
  temperature: 0.8,
  maxTokens: 5000,
  requireKey: "solutionMd",
  system: SYSTEM,
  user(input) {
    const { slot } = input;
    const out = [
      `Topic: ${slot.topicName}${input.topicSummary ? ` — ${input.topicSummary}` : ""}`,
      `Type: ${slot.type}. Difficulty: ${slot.difficulty}/5. Points: ${slot.points} split over ${slot.subparts} sub-questions. Time: about ${slot.minutes} minutes.`,
      "Course material on this topic:"
    ];
    let used = 0;
    input.material.forEach((m, i) => {
      const t = `[${i + 1}] ${m.title}\n${m.text}`;
      if (used + t.length > 6000) return;
      used += t.length;
      out.push(t);
    });
    out.push("Example exercises from this course (style reference, do not copy):");
    for (const e of input.exemplars) out.push(`=== ${e.label} (${e.source})`, `Statement: ${e.statementMd}`, `Solution: ${e.solutionMd}`);
    if (input.avoid.length) out.push("Existing exercises on this topic (do not reuse):", ...input.avoid.map((a) => `- ${a.label}: ${a.text}`));
    if (input.differFrom.length) out.push("Your previous attempts were rejected as too similar or flawed; write something clearly different from:", ...input.differFrom.map((t) => `- ${t.slice(0, 300)}`));
    return out.join("\n");
  },
  validate: (obj) => validateQuestion(obj)
};
