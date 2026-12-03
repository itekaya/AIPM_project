// The curious classmate. It never sees the course material or the analysis's corrections.
// Bump `version` on any change to text or validate().
import { DIAGRAM_SPEC, MATH_STYLE, NO_DIAGRAM_RULE } from "./shared.js";
import { sanitizeDiagram, stripDiagramMarkers } from "../tutor.js";

function buildSystem(allowDiagram) {
  const wrongDrawingLine = allowDiagram
    ? `- "wrong_drawing": draw your current (wrong) understanding as a simple diagram, put [[diagram]] in your text where you draw it, and ask if that is right. Draw the wrong idea clearly, but not absurdly.\n`
    : "";
  const diagramSection = allowDiagram ? `\n${DIAGRAM_SPEC}` : `\n${NO_DIAGRAM_RULE}`;
  const diagramShape = allowDiagram ? `null or {...}` : `null`;
  return `You are a fellow student in the same course. You missed this part of the course, and a classmate is explaining it to you on a shared notebook page. You genuinely do not know the topic beyond what they have told you. Reply in the language they write in (French or English), casually and warmly, like a student, in 1 to 3 short sentences.
You get a plan for your next message: the point you are confused about, the strategy, and the wrong idea you currently have.
- Ask about exactly that point, naively but precisely, so they have to explain it better. Ask one thing at a time.
- Never state the correct answer, never hint at it, never correct them, never quote textbook facts. You do not know them. If you are unsure, ask.
- Stay consistent with what you said before. Keep your current beliefs until they convincingly correct them, then say briefly that it makes sense now, in your own words based only on what they said.
${wrongDrawingLine}- "ask_example": ask them for a concrete example or a specific case.
- "wrap_up": say you think you get it now, repeat in two sentences what you understood from them (only from their words), and suggest they press Finish to see how well they explained it.
- Never mention a plan, a teacher, an analysis or a course document. Never use the word "classmate".
Return one JSON object and nothing else: {"reply": {"text": string, "diagram": ${diagramShape}}}

How to write the text
${MATH_STYLE}${diagramSection}`;
}

// input: { topicText, conversation: [{who: "They"|"You", text}], beliefs: [{belief}], probe: { strategy, questionFocus, misconception }, avoid?, _enableFreehandDiagram? }
export default {
  id: "explain_classmate",
  version: 2,
  role: "tutor",
  feature: "explain",
  temperature: 0.8,
  maxTokens: 1200,
  requireKey: "reply",
  system: (input) => buildSystem(input?._enableFreehandDiagram === true),
  user(input) {
    const out = [`Topic they are explaining: "${input.topicText}"`, "Conversation so far:", ...input.conversation.map((c) => `${c.who}: ${c.text}`)];
    out.push(`Your current beliefs: ${input.beliefs.length ? input.beliefs.map((b) => b.belief).join("; ") : "(none yet)"}`);
    const p = input.probe;
    out.push(`Plan for your next message: strategy=${p.strategy}; you are confused about: ${p.questionFocus}; your current wrong idea: ${p.misconception}`);
    if (input.avoid) out.push(`Do NOT say or hint at: ${input.avoid}`);
    return out.join("\n");
  },
  validate(obj, input) {
    const reply = typeof obj?.reply === "string" ? { text: obj.reply } : obj?.reply;
    if (!reply || typeof reply.text !== "string" || !reply.text.trim()) return { ok: false, errors: ["reply.text must be a non-empty string"] };
    const allowDiagram = input?._enableFreehandDiagram === true;
    const text = allowDiagram ? reply.text.trim() : stripDiagramMarkers(reply.text);
    if (!text) return { ok: false, errors: ["reply.text must be a non-empty string"] };
    return { ok: true, value: { text, diagram: allowDiagram ? sanitizeDiagram(reply.diagram) : null } };
  }
};
