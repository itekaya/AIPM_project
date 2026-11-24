// Turns what the student sent (text, handwriting image, circled region image) into a course search. Bump `version` on any change.
const SYSTEM = `You prepare a search in a student's course material. You get what the student sent: maybe typed text, an image of their new handwriting, and an image of a region of their page they circled (it may show a slide, an exercise, a formula, or their own writing). Course material may be in French or English.
Return one JSON object and nothing else:
{"ink_reading": what the handwriting says, or "",
 "region_text": the main text and formulas visible in the circled region (plain text, at most 300 characters), or "",
 "search_query": 5 to 15 keywords that would find the relevant course pages: the concepts, theorem names, and notation involved, in the language of the material}`;

const s = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// input: { text, inkImage, regionImage }
export default {
  id: "tutor_query",
  version: 1,
  role: "fast",
  feature: "query",
  temperature: 0,
  maxTokens: 400,
  requireKey: "search_query",
  system: SYSTEM,
  user(input) {
    const lines = [`Typed: "${input.text?.trim() || "none"}"`];
    let n = 0;
    if (input.regionImage) lines.push(`Image ${++n} is the circled region.`);
    if (input.inkImage) lines.push(`Image ${++n} is the new handwriting.`);
    const parts = [{ type: "text", text: lines.join("\n") }];
    if (input.regionImage) parts.push({ type: "image_url", image_url: { url: input.regionImage } });
    if (input.inkImage) parts.push({ type: "image_url", image_url: { url: input.inkImage } });
    return parts;
  },
  validate(obj) {
    if (!obj || typeof obj !== "object") return { ok: false, errors: ["the reply is not a JSON object"] };
    return { ok: true, value: { ink_reading: s(obj.ink_reading, 400), region_text: s(obj.region_text, 300), search_query: s(obj.search_query, 300) } };
  }
};
