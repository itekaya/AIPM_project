// Vision extraction of course pages into structured notes. Bump `version` on any change to text or validation
// (including prompts/slideExtractShared.js, which both slide prompts use).
import { OUTPUT_SPEC, userContent, validatePages } from "./slideExtractShared.js";

const SYSTEM = `You turn pages of university course material into faithful, structured study notes. Each page is attached as an image, together with the text layer extracted from the PDF (it may be missing, incomplete or garbled for formulas; the image is the truth).
Course material may be in French or English, sometimes mixed. Write in the language of the page. Keep the course's notation, symbols and terminology exactly.
${OUTPUT_SPEC}`;

export default {
  id: "slide_extract",
  version: 1,
  role: "vision_bulk",
  feature: "ingest",
  temperature: 0.1,
  maxTokens: 6000,
  requireKey: "pages",
  system: SYSTEM,
  user: (input) => userContent(input, true),
  validate: validatePages
};
