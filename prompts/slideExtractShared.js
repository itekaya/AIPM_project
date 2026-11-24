// Shared by slide_extract and slide_extract_text: the output spec, the user text and the validation.
export const KINDS = ["title", "content", "exercise", "solution", "mixed", "other"];

export const OUTPUT_SPEC = `
For every page, produce:
- "page": the page number given to you.
- "title": the page or slide title, or a short title you infer (at most 80 characters).
- "kind": one of "title" (cover or section divider with almost no content), "content" (explanations, definitions, theorems, examples), "exercise" (exercise statements), "solution" (worked solutions), "mixed" (exercise and solution together), "other" (outline, references, administrative).
- "text_md": everything the page teaches, as Markdown. Transcribe all text faithfully; do not summarize away content. Formulas in LaTeX: inline $...$, display $$...$$. Tables as Markdown tables. Keep bullet structure. Mark definitions with "**Definition.**", theorems with "**Theorem.**" (or the page's own words, e.g. "**Théorème.**").
- "figures": for each figure, plot, diagram or picture: {"description": what is drawn (axes, labels, shapes, values), "illustrates": the idea it shows}. Empty list if none. Describe figures so a student who cannot see them understands them.
- "topics": 1 to 4 short topic names this page is about (in the page's language, e.g. "dérivée en chaîne", "Bayes' theorem").
- "exercise_parts": only when the page contains exercise statements or solutions, else []. For each exercise or solution that appears on this page, in page order: {"label": the exercise label as written (e.g. "Exercice 3", "Problem 2", "Q4"), or "" if the page continues the exercise from the previous page without repeating its label, "role": "statement" or "solution", "text_md": the part of this page that belongs to it, in Markdown with LaTeX}. Sub-questions (a), b), (i)) stay inside their exercise's text.

Use the neighbouring pages' text only as context to resolve references; describe only the attached pages.
If a page is unreadable, still return it with "kind": "other" and a short note in "text_md".
Return one JSON object and nothing else: {"pages": [ ...one object per attached page, in order... ]}`;

const clip = (s, n) => String(s || "").slice(0, n);
const has = (s) => Boolean(s && String(s).trim());

// input: { docType, filename, courseTitle, pages: [{ page, imageUrl?, textLayer }], before, after }
export function userText(input) {
  const ctx = (p) => (p && has(p.textLayer) ? clip(p.textLayer, 600) : "(none)");
  const lines = [
    `File: "${input.filename}" (type: ${input.docType}) from the course "${input.courseTitle}".`,
    `Previous page (${input.before?.page ?? "-"}) text layer, for context only: ${ctx(input.before)}`,
    `Next page (${input.after?.page ?? "-"}) text layer, for context only: ${ctx(input.after)}`,
    `Attached pages: ${input.pages.map((p) => p.page).join(", ")}`
  ];
  for (const p of input.pages) {
    lines.push(`Page ${p.page} text layer: ${has(p.textLayer) ? clip(p.textLayer, 2500) : "(empty)"}`);
  }
  return lines.join("\n");
}

export function userContent(input, withImages) {
  const text = userText(input);
  if (!withImages) return text;
  return [{ type: "text", text }, ...input.pages.filter((p) => p.imageUrl).map((p) => ({ type: "image_url", image_url: { url: p.imageUrl } }))];
}

const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// Returns { ok, value: [normalized page notes sorted by page] } or { ok: false, errors }.
export function validatePages(obj, input) {
  if (!obj || !Array.isArray(obj.pages)) return { ok: false, errors: ['the reply must be {"pages": [...]}'] };
  const wanted = input.pages.map((p) => p.page);
  const byPage = new Map();
  for (const p of obj.pages) {
    const n = Number(p?.page);
    if (Number.isInteger(n) && wanted.includes(n) && !byPage.has(n)) byPage.set(n, p);
  }
  const errors = wanted.filter((n) => !byPage.has(n)).map((n) => `page ${n} missing`);
  if (errors.length) return { ok: false, errors };

  const value = wanted.slice().sort((a, b) => a - b).map((n) => {
    const p = byPage.get(n);
    return {
      page: n,
      title: str(p.title, 80),
      kind: KINDS.includes(p.kind) ? p.kind : "content",
      textMd: typeof p.text_md === "string" ? p.text_md.trim() : "",
      figures: (Array.isArray(p.figures) ? p.figures : [])
        .filter((f) => f && typeof f.description === "string" && typeof f.illustrates === "string")
        .map((f) => ({ description: f.description, illustrates: f.illustrates })),
      topics: (Array.isArray(p.topics) ? p.topics : []).filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim().slice(0, 60)).slice(0, 4),
      exerciseParts: (Array.isArray(p.exercise_parts) ? p.exercise_parts : [])
        .filter((e) => e && typeof e.label === "string" && ["statement", "solution"].includes(e.role) && typeof e.text_md === "string")
        .map((e) => ({ label: e.label.trim(), role: e.role, textMd: e.text_md }))
    };
  });
  const empty = value.filter((v) => !v.textMd && !["title", "other"].includes(v.kind));
  if (empty.length) return { ok: false, errors: empty.map((v) => `page ${v.page} has no text_md`) };
  return { ok: true, value };
}
