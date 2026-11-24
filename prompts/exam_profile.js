// Describes what a course's exams look like. Bump `version` on any change to text or validate().
const SYSTEM = `You analyse a university course's past exams and exercises to describe what its exams look like, so that realistic mock exams can be written. Course material may be in French or English.
Describe the typical exam precisely:
- durationMinutes and totalPoints (from the papers if stated; otherwise estimate),
- questionCount: the usual minimum and maximum number of top-level questions/exercises,
- structure: a typical exam as an ordered list of top-level questions with: label as written (e.g. "Exercice 1"), topicHint (what it is usually about), type (computation, proof, conceptual, multiple_choice, application, other), points, subparts (number of sub-questions), difficulty (1-5), minutes,
- typeMix: the share of each type (numbers that sum to 1),
- difficultyMean (1-5) and subpartsTypical,
- pointScheme: how points are shown and split,
- tone: how statements are worded (language, register, typical verbs),
- formatting: how statements are laid out (numbering, data given first, figures, "justify your answers"),
- instructions: the usual instructions on the cover, in the exam's language,
- allowedMaterial: what is allowed, or null if unknown,
- language: "fr" or "en", the exam language.
If there are no past exams, infer from the exercises and say so implicitly by giving typical university values.
Return one JSON object and nothing else with exactly these keys: durationMinutes, totalPoints, questionCount {min, max}, structure, typeMix, difficultyMean, subpartsTypical, pointScheme, tone, formatting, instructions, allowedMaterial, language.`;

export const QUESTION_TYPES = ["computation", "proof", "conceptual", "multiple_choice", "application", "other"];
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, Number(v))) : d);
const str = (v, d = "") => (typeof v === "string" && v.trim() ? v.trim().slice(0, 600) : d);

export function defaultProfile(language = "fr") {
  const fr = language !== "en";
  return {
    basis: "default", language: fr ? "fr" : "en", durationMinutes: 120, totalPoints: 40, questionCount: { min: 4, max: 5 },
    structure: [], typeMix: { computation: 0.6, proof: 0.2, conceptual: 0.2, multiple_choice: 0, application: 0, other: 0 },
    difficultyMean: 3, subpartsTypical: 2,
    pointScheme: fr ? "points par sous-question indiqués entre parenthèses" : "points per sub-question shown in brackets",
    tone: fr ? "français neutre et formel, verbes à l'impératif (Calculer, Montrer que)" : "neutral formal English, imperative verbs (Compute, Show that)",
    formatting: fr ? "exercices numérotés, sous-questions a), b), données listées d'abord" : "numbered exercises, lettered sub-questions a), b), given data first",
    instructions: fr ? "Durée 2h. Justifiez vos réponses." : "Duration 2 hours. Justify your answers.", allowedMaterial: null
  };
}

// input: { courseTitle, topics: "...", stats: "...", exams: [{ title, exercises: [...] }] }
export default {
  id: "exam_profile",
  version: 1,
  role: "reasoning",
  feature: "exam_profile",
  temperature: 0.1,
  maxTokens: 3000,
  requireKey: "durationMinutes",
  system: SYSTEM,
  user(input) {
    const out = [`Course: "${input.courseTitle}"`, `Topics (weight): ${input.topics}`, `Exercise statistics: ${input.stats}`];
    for (const e of input.exams) out.push(`=== Past exam: "${e.title}"`, ...e.exercises);
    return out.join("\n");
  },
  validate(obj) {
    if (!obj || typeof obj !== "object") return { ok: false, errors: ["the reply is not a JSON object"] };
    const min = Math.round(num(obj.questionCount?.min, 1, 12, 4));
    const max = Math.max(min, Math.round(num(obj.questionCount?.max, 1, 12, min)));
    const mixRaw = Object.fromEntries(QUESTION_TYPES.map((t) => [t, Math.max(0, Number(obj.typeMix?.[t]) || 0)]));
    const sum = Object.values(mixRaw).reduce((a, b) => a + b, 0);
    const typeMix = Object.fromEntries(QUESTION_TYPES.map((t) => [t, sum > 0 ? mixRaw[t] / sum : t === "computation" ? 1 : 0]));
    const structure = (Array.isArray(obj.structure) ? obj.structure : []).slice(0, 12).map((s, i) => ({
      label: str(s?.label, `Exercice ${i + 1}`), topicHint: str(s?.topicHint), type: QUESTION_TYPES.includes(s?.type) ? s.type : "computation",
      points: num(s?.points, 0, 200, 10), subparts: Math.round(num(s?.subparts, 1, 8, 2)), difficulty: Math.round(num(s?.difficulty, 1, 5, 3)),
      minutes: Math.round(num(s?.minutes, 1, 240, 30))
    }));
    return {
      ok: true,
      value: {
        basis: "exercises", language: obj.language === "en" ? "en" : "fr",
        durationMinutes: Math.round(num(obj.durationMinutes, 10, 300, 120)), totalPoints: num(obj.totalPoints, 5, 200, 40),
        questionCount: { min, max }, structure, typeMix, difficultyMean: num(obj.difficultyMean, 1, 5, 3),
        subpartsTypical: Math.round(num(obj.subpartsTypical, 1, 6, 2)), pointScheme: str(obj.pointScheme), tone: str(obj.tone),
        formatting: str(obj.formatting), instructions: str(obj.instructions), allowedMaterial: str(obj.allowedMaterial) || null
      }
    };
  }
};
