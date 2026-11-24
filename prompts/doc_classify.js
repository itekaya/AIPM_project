// Classifies a course file (slides, exercises, ...). Bump `version` on any change to text or validate().
import { DOC_TYPES } from "../lib/ingest/detect.js";

const SYSTEM = `You classify university course files. Course material may be in French or English.
Types:
- "slides": lecture slides or a lecture handout
- "exercises": an exercise sheet / problem set without solutions
- "solutions": solutions to an exercise sheet
- "exercises_with_solutions": exercises and their solutions in the same file
- "past_exam": an exam paper without solutions
- "past_exam_solutions": an exam with its solutions or a marking scheme
- "notes": lecture notes, a summary, or a formula sheet written as prose
- "other": anything else
Return one JSON object and nothing else: {"type": one of the types above, "title": a short title for the file, in its language, at most 60 characters}`;

export default {
  id: "doc_classify",
  version: 1,
  role: "fast",
  feature: "classify",
  temperature: 0,
  maxTokens: 300,
  requireKey: "type",
  system: SYSTEM,
  // input: { filename, pageCount, texts: [page 1 text, page 2 text], imageUrl? }
  user(input) {
    const head = `File name: "${input.filename}". Pages: ${input.pageCount}.`;
    if (input.imageUrl) {
      return [
        { type: "text", text: `${head}\nThe first page is attached as an image.` },
        { type: "image_url", image_url: { url: input.imageUrl } }
      ];
    }
    return `${head}\nText of the first pages:\n${(input.texts || []).map((t) => String(t || "").slice(0, 1500)).join("\n---\n")}`;
  },
  validate(obj) {
    if (!obj || typeof obj !== "object") return { ok: false, errors: ["the reply is not a JSON object"] };
    if (!DOC_TYPES.includes(obj.type)) return { ok: false, errors: [`"type" must be one of ${DOC_TYPES.join(", ")}`] };
    const title = typeof obj.title === "string" ? obj.title.trim().slice(0, 60) : "";
    return { ok: true, value: { type: obj.type, title } };
  }
};
