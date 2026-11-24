// Text-only extraction (pages without figures and with a good text layer). Same output as slide_extract.
// Bump `version` on any change to text or validation (including prompts/slideExtractShared.js).
import { OUTPUT_SPEC, userContent, validatePages } from "./slideExtractShared.js";

const SYSTEM = `You turn pages of university course material into faithful, structured study notes. You get the text layer extracted from each PDF page (no image). Formulas in the text layer are often garbled (missing symbols, broken fractions, Unicode math): reconstruct them into correct LaTeX from context. These pages have no figures, so "figures" is always [].
Course material may be in French or English, sometimes mixed. Write in the language of the page. Keep the course's notation, symbols and terminology exactly.
${OUTPUT_SPEC}`;

export default {
  id: "slide_extract_text",
  version: 1,
  role: "fast",
  feature: "ingest",
  temperature: 0.1,
  maxTokens: 6000,
  requireKey: "pages",
  system: SYSTEM,
  user: (input) => userContent(input, false),
  validate: validatePages
};
