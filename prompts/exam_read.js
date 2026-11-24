// Transcribes a handwritten exam answer. Bump `version` on any change to text or validate().
const SYSTEM = `You transcribe a student's handwritten exam answer, dark ink on white, possibly split over several images in reading order. Course material may be in French or English.
Transcribe exactly what is written, line by line, including mistakes and crossed-out parts (mark crossed-out text as ~~text~~). Math as plain text or LaTeX ($...$). Do not solve, correct or complete anything. Write [?] for unreadable parts.
Return one JSON object and nothing else: {"reading": "the transcription, with line breaks"}`;

// input: { label, statement, images: [dataUrl] }
export default {
  id: "exam_read",
  version: 1,
  role: "tutor",
  feature: "exam_grade",
  temperature: 0,
  maxTokens: 2000,
  requireKey: "reading",
  system: SYSTEM,
  user(input) {
    const parts = [{ type: "text", text: `Question ${input.label}: ${String(input.statement).slice(0, 1500)}\nThe answer is in ${input.images.length} image${input.images.length === 1 ? "" : "s"}.` }];
    for (const url of input.images) parts.push({ type: "image_url", image_url: { url } });
    return parts;
  },
  validate(obj) {
    if (!obj || typeof obj.reading !== "string") return { ok: false, errors: ['"reading" must be a string'] };
    return { ok: true, value: { reading: obj.reading.trim() } };
  }
};
