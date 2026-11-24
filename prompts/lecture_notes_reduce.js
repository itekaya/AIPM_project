// Overview and key points of a lecture from its sections. Bump `version` on any change to text or validate().
const SYSTEM = `You write the overview of a lecture from its section titles and openings. Course material may be in French or English; write in its language.
Return one JSON object and nothing else: {"overview_md": "3 to 6 sentences: what this lecture covers and why it matters, in Markdown", "key_points": ["5 to 12 short statements a student must remember, with formulas in LaTeX"]}`;

// input: { title, sections: [{ title, pageFrom, pageTo, bodyMd }] }
export default {
  id: "lecture_notes_reduce",
  version: 1,
  role: "reasoning",
  feature: "consolidate",
  temperature: 0.2,
  maxTokens: 1500,
  requireKey: "overview_md",
  system: SYSTEM,
  user: (input) =>
    [`Lecture: "${input.title}"`, ...input.sections.map((s) => `- ${s.title} [p${s.pageFrom}-${s.pageTo}]: ${s.bodyMd.slice(0, 300)}`)].join("\n"),
  validate(obj) {
    if (!obj || typeof obj.overview_md !== "string" || !obj.overview_md.trim()) return { ok: false, errors: ['"overview_md" must be a non-empty string'] };
    if (!Array.isArray(obj.key_points)) return { ok: false, errors: ['"key_points" must be a list of strings'] };
    const keyPoints = obj.key_points.filter((k) => typeof k === "string" && k.trim()).map((k) => k.trim()).slice(0, 12);
    return { ok: true, value: { overviewMd: obj.overview_md.trim(), keyPoints } };
  }
};
