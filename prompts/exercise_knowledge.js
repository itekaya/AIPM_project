// Per-exercise analysis (topics, type, difficulty, steps). Bump `version` on any change to text or validate().
export const EXERCISE_TYPES_KNOWLEDGE = ["computation", "proof", "conceptual", "multiple_choice", "application", "other"];

const SYSTEM = `You analyse university exercises (statements and, when given, their solutions). Course material may be in French or English; write topic names and steps in the exercise's language.
For each exercise return:
- "id": the id given,
- "topics": 1 to 3 short topic names,
- "type": "computation", "proof", "conceptual", "multiple_choice", "application" or "other",
- "difficulty": 1 (direct application) to 5 (hard, multi-idea),
- "steps": the main solution steps as 2 to 8 short phrases (from the solution if given, otherwise how one would solve it),
- "points": the points if the statement says so, else null,
- "minutes": realistic time for a prepared student,
- "finalAnswer": the final result in plain text or LaTeX if there is a single one, else null.
Return one JSON object and nothing else: {"exercises": [ ... ]}`;

const str = (v) => (typeof v === "string" ? v.trim() : "");

// input: { exercises: [{ id, label, docTitle, sourceType, statementMd, solutionMd }] }
export default {
  id: "exercise_knowledge",
  version: 1,
  role: "reasoning",
  feature: "consolidate",
  temperature: 0.1,
  maxTokens: 3000,
  requireKey: "exercises",
  system: SYSTEM,
  user: (input) =>
    input.exercises
      .map((e) => `=== id: ${e.id} | ${e.label} | from "${e.docTitle}" (${e.sourceType})\nStatement:\n${e.statementMd.slice(0, 4000)}\nSolution:\n${e.solutionMd ? e.solutionMd.slice(0, 4000) : "(not available)"}`)
      .join("\n\n"),
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.exercises)) return { ok: false, errors: ['the reply must be {"exercises": [...]}'] };
    const byId = new Map();
    for (const e of obj.exercises) if (e && typeof e.id === "string" && !byId.has(e.id)) byId.set(e.id, e);
    const missing = input.exercises.filter((e) => !byId.has(e.id)).map((e) => `exercise ${e.id} missing`);
    if (missing.length) return { ok: false, errors: missing };
    const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
    const value = {};
    for (const e of input.exercises) {
      const r = byId.get(e.id);
      value[e.id] = {
        topics: (Array.isArray(r.topics) ? r.topics : []).map(str).filter(Boolean).slice(0, 3),
        type: EXERCISE_TYPES_KNOWLEDGE.includes(r.type) ? r.type : "other",
        difficulty: clamp(r.difficulty, 1, 5, 3),
        steps: (Array.isArray(r.steps) ? r.steps : []).map(str).filter(Boolean).slice(0, 8),
        points: Number.isFinite(Number(r.points)) && r.points !== null ? Number(r.points) : null,
        minutes: clamp(r.minutes, 1, 240, 10),
        finalAnswer: str(r.finalAnswer) || null
      };
    }
    return { ok: true, value };
  }
};
