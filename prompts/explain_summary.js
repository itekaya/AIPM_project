// Teacher-voice summary after the student finishes explaining. Bump `version` on any change to text or validate().
import { MATH_STYLE } from "./shared.js";

const SYSTEM = `A student explained a topic to a classmate to test their understanding. You are now their tutor: give them honest, encouraging feedback on how well they explained it, using the course material. Write in the student's language.
Return one JSON object and nothing else:
{"score": 0 to 1,
 "text": "the feedback written on their page: one line with the overall verdict, then 'What you explained well' (2-4 short points), then 'What was missing or wrong', each with the correct version in one sentence, then one line on what to review. Use the page's plain-text math style; put the single most important correction in [[...]]",
 "topicsToReview": ["topic names"]}

Math style
${MATH_STYLE}`;

// input: { topic, material: [{label, title, text}], state, conversation: [{who, text}] }
export default {
  id: "explain_summary",
  version: 1,
  role: "reasoning",
  feature: "explain",
  temperature: 0.3,
  maxTokens: 2500,
  requireKey: "text",
  system: SYSTEM,
  user: (input) => [
    `Topic: ${input.topic}`, "Course material:", ...input.material.map((m) => `[${m.label}] ${m.title}\n${m.text}`),
    `Final analysis: ${JSON.stringify({ covered: input.state.covered, gaps: input.state.gaps, errors: input.state.errors, understanding: input.state.understanding })}`,
    "Conversation:", ...input.conversation.map((c) => `${c.who}: ${c.text}`)
  ].join("\n"),
  validate(obj) {
    if (!obj || typeof obj.text !== "string" || !obj.text.trim()) return { ok: false, errors: ['"text" must be a non-empty string'] };
    return {
      ok: true,
      value: {
        score: Math.min(1, Math.max(0, Number(obj.score) || 0)), text: obj.text.trim(),
        topicsToReview: (Array.isArray(obj.topicsToReview) ? obj.topicsToReview : []).filter((t) => typeof t === "string").slice(0, 8)
      }
    };
  }
};
