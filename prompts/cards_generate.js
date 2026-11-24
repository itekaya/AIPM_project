// Flashcards for one course topic. Bump `version` on any change to text or validate().
import { KINDS } from "../lib/cards.js";

const SYSTEM = (input) => `You write flashcards for a university course, for spaced-repetition review and for spoken quizzes. Write in the course's language and keep its notation. Course material may be in French or English.
Make up to ${input.n} cards that together cover what a student must remember about the topic: key definitions, theorems and their conditions, formulas and what each symbol means, and the main procedures. Prefer understanding over trivia.
Each card:
- "front": one clear question that has one short answer (no yes/no questions, no "list everything about"). It must make sense when read aloud, so write formulas in words where needed ("the derivative of x squared").
- "back": the answer in 1 to 3 short sentences or one formula (LaTeX $...$ allowed), complete enough to grade a spoken answer.
- "kind": "definition", "formula", "concept" or "procedure".
- "spoken": the front rewritten for text-to-speech, with no LaTeX or symbols.
Do not repeat the existing cards.
Return one JSON object and nothing else: {"cards": [{"front", "back", "kind", "spoken"}]}`;

const s = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// input: { n, topic, summary, glossary: [{term, definition}], formulas: [{name, latex}], material: [text], existing: [front] }
export default {
  id: "cards_generate",
  version: 1,
  role: "reasoning",
  feature: "cards",
  temperature: 0.4,
  maxTokens: 3000,
  requireKey: "cards",
  system: SYSTEM,
  user: (input) => [
    `Topic: ${input.topic}`, input.summary ? `Summary: ${input.summary}` : "",
    input.glossary.length ? `Glossary:\n${input.glossary.map((g) => `- ${g.term}: ${g.definition}`).join("\n")}` : "",
    input.formulas.length ? `Formulas:\n${input.formulas.map((f) => `- ${f.name}: ${f.latex}`).join("\n")}` : "",
    `Course material:\n${input.material.join("\n---\n") || "(none)"}`,
    input.existing.length ? `Existing cards (do not repeat):\n${input.existing.map((f) => `- ${f}`).join("\n")}` : ""
  ].filter(Boolean).join("\n\n"),
  validate(obj) {
    if (!obj || !Array.isArray(obj.cards)) return { ok: false, errors: ['the reply must contain a "cards" list'] };
    const cards = obj.cards.map((c) => ({ front: s(c?.front, 400), back: s(c?.back, 800), kind: KINDS.includes(c?.kind) && c.kind !== "mistake" ? c.kind : "concept", spoken: s(c?.spoken, 400) }))
      .filter((c) => c.front && c.back).slice(0, 15);
    if (!cards.length) return { ok: false, errors: ["at least one card with a non-empty front and back is required"] };
    return { ok: true, value: { cards } };
  }
};
