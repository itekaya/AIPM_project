// Grades a spoken flashcard answer. Bump `version` on any change to text or validate().
const SYSTEM = `You grade a student's spoken answer to a flashcard. The answer was transcribed by speech recognition, so ignore spelling, filler words and small recognition errors, and accept spoken forms of formulas ("x squared"). Judge the meaning against the expected answer. Reply in the card's language.
Return one JSON object and nothing else:
{"verdict": "correct" | "partial" | "wrong", "rating": 4 if correct and complete, 3 if correct, 2 if partially correct, 1 if wrong or empty, "feedback": "one short spoken sentence: confirm, or give the correct answer briefly"}`;

// input: { front, back, answer }
export default {
  id: "train_grade",
  version: 1,
  role: "fast",
  feature: "train_grade",
  temperature: 0,
  maxTokens: 300,
  requireKey: "verdict",
  system: SYSTEM,
  user: (input) => `Question: ${input.front}\nExpected answer: ${input.back}\nStudent's answer: "${input.answer}"`,
  validate(obj) {
    const verdicts = ["correct", "partial", "wrong"];
    if (!obj || !verdicts.includes(obj.verdict)) return { ok: false, errors: ['"verdict" must be "correct", "partial" or "wrong"'] };
    const rating = Math.round(Number(obj.rating));
    if (!(rating >= 1 && rating <= 4)) return { ok: false, errors: ['"rating" must be 1 to 4'] };
    // keep rating and verdict consistent
    const fixed = obj.verdict === "wrong" ? 1 : obj.verdict === "partial" ? 2 : Math.max(3, rating);
    if (typeof obj.feedback !== "string" || !obj.feedback.trim()) return { ok: false, errors: ['"feedback" must be a non-empty string'] };
    return { ok: true, value: { verdict: obj.verdict, rating: fixed, feedback: obj.feedback.trim().slice(0, 400) } };
  }
};
