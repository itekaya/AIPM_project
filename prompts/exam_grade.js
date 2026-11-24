// Grades a transcribed answer against the marking scheme. Bump `version` on any change to text or validate().
const SYSTEM = (input) => `You grade a student's answer to a university exam question fairly, like an experienced teaching assistant, using the marking scheme. Write feedback in ${input.language === "en" ? "English" : "French"}.
Rules:
- Award points criterion by criterion. Give partial credit for correct method with a computational slip, and follow-through credit when a later step correctly uses an earlier wrong result.
- Accept any correct method, not only the model solution's, and equivalent forms of the answer.
- Do not award points for things that are not written. The transcription may contain [?] for unreadable parts: do not penalize what may be a reading problem; mention it instead.
- Feedback: 2 to 4 sentences to the student: what was right, the main mistake, and what to review.
- List the concrete mistakes, each with the topic it reveals a gap in.
Return one JSON object and nothing else:
{"criteria": [{"part": "a)", "criterion": "text from the marking scheme", "max": n, "awarded": n, "comment": "short"}], "feedback": "...", "mistakes": [{"description": "...", "topic": "..."}], "readingIssues": "unclear parts of the transcription, or \\"\\""}`;

// input: { question: { statementMd, subparts, solutionMd, finalAnswers, markingScheme }, reading, language }
export default {
  id: "exam_grade",
  version: 1,
  role: "reasoning",
  feature: "exam_grade",
  temperature: 0,
  maxTokens: 2500,
  requireKey: "criteria",
  system: SYSTEM,
  user(input) {
    const q = input.question;
    return [
      q.statementMd, ...q.subparts.map((p) => `${p.label} (${p.points} pts) ${p.statementMd}`), "",
      "Model solution:", q.solutionMd, "", "Final answers:", ...q.finalAnswers.map((a) => `${a.part} ${a.answer}`), "",
      "Marking scheme:", ...q.markingScheme.map((m) => `${m.part} ${m.criterion} (${m.points} pts)`), "",
      `Student's answer (transcribed from handwriting):\n${input.reading || "(empty)"}`
    ].join("\n");
  },
  // One entry per marking-scheme criterion, matched by part and order; awarded is clamped to [0, max].
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.criteria)) return { ok: false, errors: ['the reply must contain a "criteria" list'] };
    const used = new Set();
    const criteria = [];
    const errors = [];
    input.question.markingScheme.forEach((m, i) => {
      let idx = obj.criteria.findIndex((c, k) => !used.has(k) && c?.part === m.part && String(c?.criterion ?? "").trim() === m.criterion);
      if (idx < 0) idx = obj.criteria.findIndex((c, k) => !used.has(k) && c?.part === m.part);
      if (idx < 0 && !used.has(i) && obj.criteria[i]) idx = i;
      if (idx < 0) {
        errors.push(`missing criterion ${m.part} "${m.criterion}"`);
        return;
      }
      used.add(idx);
      const c = obj.criteria[idx];
      const awarded = Math.min(m.points, Math.max(0, Number(c.awarded)));
      if (!Number.isFinite(awarded)) {
        errors.push(`awarded must be a number for ${m.part}`);
        return;
      }
      criteria.push({ part: m.part, criterion: m.criterion, max: m.points, awarded, comment: String(c.comment ?? "").slice(0, 300) });
    });
    if (typeof obj.feedback !== "string" || !obj.feedback.trim()) errors.push("feedback must be a non-empty string");
    if (errors.length) return { ok: false, errors };
    return {
      ok: true,
      value: {
        criteria, feedback: obj.feedback.trim(),
        mistakes: (Array.isArray(obj.mistakes) ? obj.mistakes : []).filter((x) => x && typeof x.description === "string")
          .map((x) => ({ description: x.description.slice(0, 300), topic: String(x.topic ?? "").slice(0, 120) })).slice(0, 8),
        readingIssues: String(obj.readingIssues ?? "").slice(0, 300)
      }
    };
  }
};
