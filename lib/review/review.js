// "Check my work": transcribe the lines, check them numerically, let the model explain and judge the rest.
import { newId } from "../ids.js";
import { getPage } from "../courses.js";
import { buildContext } from "../grounding.js";
import { buildSteps } from "./steps.js";
import { runChecks } from "./check.js";
import readPrompt from "../../prompts/review_read.js";
import checkPrompt from "../../prompts/review_check.js";

export const MAX_LINES = 40;

export class ReviewError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const num = (v) => typeof v === "number" && Number.isFinite(v);

// lines: [{ id, box: {x, y, w, h}, image: dataUrl }]. Returns { reviewId, steps, comment }.
export async function reviewWork(deps, { pageId, lines, text = "" }) {
  const { storage, llm, pool, logger = console } = deps;
  const { db } = storage;
  if (!Array.isArray(lines) || !lines.length) throw new ReviewError("Write or circle your solution first.");
  if (lines.length > MAX_LINES) throw new ReviewError(`That is too many lines to check at once (the limit is ${MAX_LINES}). Circle a smaller part.`);
  for (const l of lines) {
    const b = l?.box;
    if (!b || !num(b.x) || !num(b.y) || !num(b.w) || !num(b.h) || typeof l.image !== "string" || !l.image.startsWith("data:image/")) {
      throw new ReviewError("The lines of your solution could not be read. Try again.");
    }
  }
  const found = pageId ? getPage(db, pageId) : null;
  if (pageId && !found) throw new ReviewError("This page no longer exists. Reload and try again.", 404);
  const courseId = found?.page.courseId ?? null;

  // 1. transcribe in batches that fit the model's image limit
  const limits = (pool?.roles?.tutor || []).map((c) => c.maxImages).filter(Boolean);
  const batch = Math.max(1, Math.min(limits.length ? Math.min(...limits) : 3, 8));
  const read = [];
  for (let i = 0; i < lines.length; i += batch) {
    const chunk = lines.slice(i, i + batch);
    const { value } = await llm.callJson(readPrompt, { n: chunk.length, images: chunk.map((l) => l.image) }, { courseId });
    read.push(...value.lines);
  }
  const transcribed = lines.map((l, i) => ({ id: l.id ?? i, box: l.box, ...read[i] }));

  // 2-3. steps and numeric checks (code decides what is wrong wherever it can)
  const built = buildSteps(transcribed);
  const checks = runChecks(built);

  // 4. explanation and judgment
  let context = [];
  if (courseId) {
    try {
      const query = transcribed.map((l) => l.text).join(" ").slice(0, 600);
      const ctx = await buildContext({ ...deps, config: deps.config }, { courseId, text: query, inkImage: null, regionImage: null, regionSources: [] });
      context = ctx.sources.slice(0, 4).map((s) => s.text.slice(0, 600));
    } catch (err) {
      logger.error?.("[review] course context failed, continuing without it:", err?.message);
    }
  }
  const { value: judged } = await llm.callJson(checkPrompt, {
    steps: built.steps.map((s, i) => ({ index: s.index, text: s.text, formula: s.formula, relation: s.relation, status: checks[i].status, detail: checks[i].detail })),
    context, typed: String(text || "").slice(0, 500)
  }, { courseId });

  // 5. result
  const steps = built.steps.map((s, i) => {
    const code = checks[i];
    const model = judged.steps[i];
    const numeric = code.status !== "unchecked";
    const status = model.status;
    let explanation = model.explanation;
    if ((status === "error" || status === "unsure") && (!explanation || explanation === "Check this step again.") && code.detail) explanation = code.detail.slice(0, 200);
    return { lineIds: s.lineIds, box: s.box, text: s.text, status, method: numeric ? "numeric" : "model", explanation };
  });
  const reviewId = newId("r");
  const result = { steps, comment: judged.comment };
  db.prepare("INSERT INTO reviews (id, page_id, course_id, input, result, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(reviewId, found ? pageId : null, courseId, JSON.stringify({ lines: transcribed, text }), JSON.stringify(result), Date.now());
  return { reviewId, ...result };
}
