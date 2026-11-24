// Fixes a flawed exam question. Bump `version` on any change to text or validate().
import { validateQuestion } from "./exam_generate.js";

const SYSTEM = `You fix a flawed exam question for a university course. Independent solvers disagreed with the reference solution or found the question ill-posed. Decide what is wrong (the statement, the reference solution, or both) and return a corrected, well-posed version that keeps the same topic, type, difficulty, points and style. Keep the course's notation. Math in LaTeX.
Return one JSON object and nothing else, in the same format as the original: {"statementMd", "subparts", "solutionMd", "finalAnswers", "markingScheme", "estimatedMinutes"}`;

// input: { question, verification, solves, material }
export default {
  id: "exam_repair",
  version: 1,
  role: "reasoning",
  feature: "exam_generate",
  temperature: 0.2,
  maxTokens: 4000,
  requireKey: "statementMd",
  system: SYSTEM,
  user(input) {
    const solvers = (input.solves || []).map((s, i) => `Solver ${i + 1}: ${s.answers.map((a) => `${a.part} ${a.answer}${a.issue ? ` (issue: ${a.issue})` : ""}`).join("; ")}`);
    const material = input.material.map((m) => `${m.title}\n${m.text}`).join("\n").slice(0, 4000);
    return [
      "Original question:", JSON.stringify(input.question), "", "Judge output:", JSON.stringify(input.verification?.judge ?? {}), "",
      ...solvers, "", "Course material:", material
    ].join("\n");
  },
  validate: (obj) => validateQuestion(obj)
};
