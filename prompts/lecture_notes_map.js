// Turns a window of per-page notes into lecture sections. Bump `version` on any change to text or validate().
const SYSTEM = `You write lecture notes from the page-by-page notes of a lecture's slides. Course material may be in French or English; write in the language of the material and keep its notation, symbols and terminology exactly.
Group consecutive pages into sections by subject (usually 3 to 10 pages per section; follow the slides' own structure and titles). For each section write clear, complete notes a student can revise from:
- every definition, theorem, property and formula from the pages, stated precisely (LaTeX: $...$ inline, $$...$$ display);
- the reasoning and intuition the slides give, and what the figures show;
- worked examples, kept with their key steps.
Do not invent content that is not in the pages. Do not drop formulas. Reference pages as [p12] or [p12-14] after the statements that come from them.
Return one JSON object and nothing else: {"sections": [{"title": "...", "pageFrom": n, "pageTo": m, "bodyMd": "markdown"}]} covering all given pages in order without gaps.`;

// input: { title, filename, total, pages: [{ page, title, kind, textMd, figures: [{description, illustrates}] }] }
export default {
  id: "lecture_notes_map",
  version: 1,
  role: "reasoning",
  feature: "consolidate",
  temperature: 0.2,
  maxTokens: 8000,
  requireKey: "sections",
  system: SYSTEM,
  user(input) {
    const first = input.pages[0].page;
    const last = input.pages.at(-1).page;
    const lines = [`Lecture: "${input.title}" (file "${input.filename}"), pages ${first}-${last} of ${input.total}.`];
    for (const p of input.pages) {
      lines.push(`--- Page ${p.page}: ${p.title || "(untitled)"} [${p.kind}]`);
      if (p.kind !== "title" && p.kind !== "other") {
        lines.push(p.textMd);
        if (p.figures?.length) lines.push(`Figures: ${p.figures.map((f) => `${f.description} — ${f.illustrates}`).join("; ")}`);
      }
    }
    return lines.join("\n");
  },
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.sections) || !obj.sections.length) return { ok: false, errors: ['the reply must be {"sections": [...]} with at least one section'] };
    const lo = input.pages[0].page;
    const hi = input.pages.at(-1).page;
    const errors = [];
    const sections = [];
    obj.sections.forEach((s, i) => {
      const from = Number(s?.pageFrom);
      const to = Number(s?.pageTo);
      if (typeof s?.title !== "string" || !s.title.trim()) errors.push(`section ${i + 1} has no title`);
      else if (typeof s.bodyMd !== "string" || !s.bodyMd.trim()) errors.push(`section ${i + 1} has an empty bodyMd`);
      else if (!Number.isInteger(from) || !Number.isInteger(to) || from > to || from < lo || to > hi) errors.push(`section ${i + 1} pages must be within ${lo}-${hi} with pageFrom <= pageTo`);
      else sections.push({ title: s.title.trim().slice(0, 160), pageFrom: from, pageTo: to, bodyMd: s.bodyMd.trim() });
    });
    if (errors.length) return { ok: false, errors };
    sections.sort((a, b) => a.pageFrom - b.pageFrom || a.pageTo - b.pageTo);
    return { ok: true, value: sections };
  }
};
