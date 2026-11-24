// Flashcards that train a student's own mistakes. Bump `version` on any change to text or validate().
const SYSTEM = `You turn a student's mistakes into flashcards that train exactly what they got wrong. Write in the course's language and keep its notation. Course material may be in French or English.
For each distinct mistake (merge duplicates), write one card whose front asks the point the student got wrong (without hinting at the wrong version) and whose back gives the correct answer and, in one short sentence, the trap to avoid. The front must have one short answer and make sense when read aloud; "spoken" is the front rewritten for text-to-speech, with no LaTeX or symbols.
Return one JSON object and nothing else: {"cards": [{"front", "back", "topic": "topic name", "spoken"}]}`;

const s = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// input: { mistakes: [{description, topic, question}], gaps: [text], existing: [front] }
export default {
  id: "cards_from_mistakes",
  version: 1,
  role: "reasoning",
  feature: "cards",
  temperature: 0.3,
  maxTokens: 3000,
  requireKey: "cards",
  system: SYSTEM,
  user: (input) => [
    `Mistakes from graded exams:\n${input.mistakes.map((m) => `- [${m.topic || "?"}] ${m.description}${m.question ? ` (question: ${m.question})` : ""}`).join("\n") || "(none)"}`,
    input.gaps.length ? `What was missing or wrong when the student explained topics:\n${input.gaps.map((g) => `- ${g}`).join("\n")}` : "",
    input.existing.length ? `Existing mistake cards (do not repeat):\n${input.existing.map((f) => `- ${f}`).join("\n")}` : ""
  ].filter(Boolean).join("\n\n"),
  validate(obj) {
    if (!obj || !Array.isArray(obj.cards)) return { ok: false, errors: ['the reply must contain a "cards" list'] };
    const cards = obj.cards.map((c) => ({ front: s(c?.front, 400), back: s(c?.back, 800), topic: s(c?.topic, 120), spoken: s(c?.spoken, 400) }))
      .filter((c) => c.front && c.back).slice(0, 15);
    if (!cards.length) return { ok: false, errors: ["at least one card with a non-empty front and back is required"] };
    return { ok: true, value: { cards } };
  }
};
