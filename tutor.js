// Tutor prompt, request building, JSON extraction and validation of the model reply.
import { compileFormula } from "./public/mathexpr.js";
import { replyText, extractJson } from "./lib/json.js";
import basePrompt, { MAX_DIAGRAM_ELEMENTS } from "./prompts/tutor.js";
import { getPage } from "./lib/courses.js";
import { recentTurns, addTurn } from "./lib/turns.js";
import { buildContext } from "./lib/grounding.js";

export { replyText, extractJson };
export const SYSTEM_PROMPT = basePrompt.system;

export const DIAGRAM_TYPES = ["line", "arrow", "rect", "ellipse", "dot", "curve", "polygon", "fill", "angle", "graph", "label"];

const MAX_HISTORY_TURNS = 30;
const MAX_TEXT_LENGTH = 4000;
const PEN_COLORS = ["blue", "red", "green", "orange", "black"];
const FILL_COLORS = ["blue", "teal", "red", "green", "yellow", "orange"];
const MAX_DIAGRAM_SIDE = 1000;

function quote(s) {
  return JSON.stringify(String(s ?? ""));
}

// Builds the chat messages for one turn. `input` comes from the browser:
// { text, inkImage, regionImage, history: [{ student, tutor, had_diagram }], context?: { courseTitle, mapText, sources, regionPages } }
export function buildUserContent(input) {
  const lines = [];
  const ctx = input.context;
  if (ctx?.courseTitle) lines.push(`Course: ${quote(ctx.courseTitle)}`);
  if (ctx?.mapText) lines.push("Course map (topics):", ctx.mapText, "");
  if (ctx?.sources?.length) {
    lines.push("Course material:");
    for (const src of ctx.sources) {
      const where = `${src.ref.documentTitle}${src.ref.page ? `, page ${src.ref.page}` : ""}`;
      lines.push(`[${src.label}] ${where} (${src.ref.level}): ${src.ref.title || ""}`, src.text, "");
    }
  }
  const all = Array.isArray(input.history) ? input.history : [];
  const history = all.slice(-MAX_HISTORY_TURNS);

  if (history.length) {
    lines.push("Conversation so far:");
    if (all.length > history.length) lines.push(`(${all.length - history.length} earlier turns omitted)`);
    for (const h of history) {
      lines.push(`Student: ${quote(h?.student)}`);
      lines.push(`Tutor: ${quote(h?.tutor)}${h?.had_diagram ? " [with a diagram]" : ""}`);
    }
    lines.push("");
  }

  lines.push("New message from the student:");
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (text) lines.push(`Typed: ${quote(text)}`);
  let n = 0;
  if (input.regionImage) lines.push(`Image ${++n} is the region of the page the student circled.`);
  if (ctx?.regionPages?.length) lines.push(`The circled region shows these course pages: ${ctx.regionPages.join(", ")}`);
  if (input.inkImage) lines.push(`Image ${++n} is the student's new handwriting.`);
  if (!text && !input.inkImage) lines.push("(No typed text or handwriting. Respond to the circled region.)");
  lines.push("");
  lines.push("Return only the JSON object.");

  const content = [{ type: "text", text: lines.join("\n") }];
  if (input.regionImage) content.push({ type: "image_url", image_url: { url: input.regionImage } });
  if (input.inkImage) content.push({ type: "image_url", image_url: { url: input.inkImage } });

  return content;
}

export function buildMessages(input) {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserContent(input) }
  ];
}

function num(v) {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function point(p) {
  if (Array.isArray(p) && p.length >= 2) {
    const x = num(p[0]);
    const y = num(p[1]);
    return x === null || y === null ? null : [x, y];
  }
  if (p && typeof p === "object") {
    const x = num(p.x);
    const y = num(p.y);
    return x === null || y === null ? null : [x, y];
  }
  return null;
}

function points(list, min) {
  if (!Array.isArray(list)) return null;
  const pts = list.map(point).filter(Boolean);
  return pts.length >= min ? pts.slice(0, 200) : null;
}

const shortText = (v, max = 30) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

// A graph: a box on the diagram with its own math coordinates. The page draws the axes, ticks and
// curves exactly from the formulas, so the model never computes curve points itself.
function sanitizeGraph(e) {
  const [x, y, w, h, xmin, xmax, ymin, ymax] = [e.x, e.y, e.w ?? e.width, e.h ?? e.height, e.xmin, e.xmax, e.ymin, e.ymax].map(num);
  if ([x, y, w, h, xmin, xmax].some((v) => v === null) || w <= 0 || h <= 0 || xmax <= xmin) return null;
  const g = { type: "graph", x, y, w, h, xmin, xmax, functions: [], points: [], areas: [] };
  if (ymin !== null && ymax !== null && ymax > ymin) {
    g.ymin = ymin;
    g.ymax = ymax;
  }
  for (const k of ["xlabel", "ylabel"]) if (shortText(e[k], 12)) g[k] = shortText(e[k], 12);
  if (e.grid === true) g.grid = true;
  const pen = (c) => (PEN_COLORS.includes(String(c || "").toLowerCase()) ? String(c).toLowerCase() : undefined);
  for (const f of (Array.isArray(e.functions) ? e.functions : []).slice(0, 6)) {
    const fn = typeof f === "string" ? f : f?.fn;
    if (!compileFormula(fn)) continue;
    const out = { fn: fn.trim().slice(0, 160) };
    if (pen(f.color)) out.color = pen(f.color);
    if (shortText(f.label)) out.label = shortText(f.label);
    if (f.dashed === true) out.dashed = true;
    const from = num(f.from), to = num(f.to);
    if (from !== null) out.from = from;
    if (to !== null) out.to = to;
    g.functions.push(out);
  }
  for (const p of (Array.isArray(e.points) ? e.points : []).slice(0, 12)) {
    const px = num(p?.x), py = num(p?.y);
    if (px === null || py === null) continue;
    const out = { x: px, y: py };
    if (pen(p.color)) out.color = pen(p.color);
    if (shortText(p.label)) out.label = shortText(p.label);
    if (p.guides === true) out.guides = true;
    g.points.push(out);
  }
  for (const a of (Array.isArray(e.areas) ? e.areas : []).slice(0, 3)) {
    const from = num(a?.from), to = num(a?.to);
    if (!compileFormula(a?.fn) || from === null || to === null || to <= from) continue;
    const out = { fn: a.fn.trim().slice(0, 160), from, to };
    if (a.fn2 && compileFormula(a.fn2)) out.fn2 = a.fn2.trim().slice(0, 160);
    const c = String(a.color || "").toLowerCase();
    if (FILL_COLORS.includes(c)) out.color = c;
    g.areas.push(out);
  }
  return g.functions.length || g.points.length ? g : null;
}

// Keeps valid diagram elements and drops the rest. Returns null when nothing drawable remains.
export function sanitizeDiagram(d) {
  if (!d || typeof d !== "object") return null;
  const width = num(d.width);
  const height = num(d.height);
  if (!width || !height || width <= 0 || height <= 0) return null;
  const out = {
    width: Math.min(width, MAX_DIAGRAM_SIDE),
    height: Math.min(height, MAX_DIAGRAM_SIDE),
    elements: []
  };
  const els = Array.isArray(d.elements) ? d.elements : [];
  for (const e of els.slice(0, MAX_DIAGRAM_ELEMENTS)) {
    if (!e || typeof e !== "object") continue;
    const type = String(e.type || "").toLowerCase();
    let clean = null;
    if (type === "line" || type === "arrow") {
      const v = [e.x1, e.y1, e.x2, e.y2].map(num);
      if (v.every((x) => x !== null)) clean = { type, x1: v[0], y1: v[1], x2: v[2], y2: v[3] };
    } else if (type === "rect") {
      const v = [e.x, e.y, e.w ?? e.width, e.h ?? e.height].map(num);
      if (v.every((x) => x !== null)) clean = { type, x: v[0], y: v[1], w: v[2], h: v[3] };
    } else if (type === "ellipse") {
      const v = [e.cx ?? e.x, e.cy ?? e.y, e.rx ?? e.r, e.ry ?? e.r].map(num);
      if (v.every((x) => x !== null)) clean = { type, cx: v[0], cy: v[1], rx: Math.abs(v[2]), ry: Math.abs(v[3]) };
    } else if (type === "dot") {
      const v = [e.x, e.y].map(num);
      if (v.every((x) => x !== null)) clean = { type, x: v[0], y: v[1] };
    } else if (type === "curve") {
      const pts = points(e.points, 2);
      if (pts) clean = { type, points: pts };
    } else if (type === "fill") {
      const pts = points(e.points, 3);
      if (pts) clean = { type, points: pts };
    } else if (type === "polygon") {
      const pts = points(e.points, 2);
      if (pts) {
        clean = { type, points: pts, closed: e.closed !== false };
        if (FILL_COLORS.includes(String(e.fill || "").toLowerCase())) clean.fill = String(e.fill).toLowerCase();
      }
    } else if (type === "angle") {
      const v = [e.x, e.y, e.x1, e.y1, e.x2, e.y2].map(num);
      if (v.every((x) => x !== null)) {
        clean = { type, x: v[0], y: v[1], x1: v[2], y1: v[3], x2: v[4], y2: v[5], right: e.right === true };
        if (typeof e.label === "string" && e.label.trim()) clean.label = e.label.trim().slice(0, 12);
      }
    } else if (type === "graph") {
      clean = sanitizeGraph(e);
    } else if (type === "label") {
      const v = [e.x, e.y].map(num);
      const text = typeof e.text === "string" ? e.text.trim().slice(0, 40) : "";
      if (v.every((x) => x !== null) && text) clean = { type, x: v[0], y: v[1], text };
    }
    if (clean) {
      // Optional style: pen or fill color, dashed and thick lines, label size.
      const color = String(e.color || "").toLowerCase();
      if (type === "fill") clean.color = FILL_COLORS.includes(color) ? color : "blue";
      else if (PEN_COLORS.includes(color)) clean.color = color;
      if (e.dashed === true && type !== "label" && type !== "dot") clean.dashed = true;
      if (e.thick === true && type !== "label" && type !== "dot") clean.thick = true;
      if (type === "label" && ["small", "large"].includes(e.size)) clean.size = e.size;
      out.elements.push(clean);
    }
  }
  return out.elements.length ? out : null;
}

// Validates a parsed reply. Returns { ok: true, value } or { ok: false, errors }.
export function validateTutorReply(obj, input = null) {
  const errors = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, errors: ["the reply is not a JSON object"] };
  }

  const reading = obj.student_ink_reading == null ? "" : obj.student_ink_reading;
  if (typeof reading !== "string") errors.push("student_ink_reading must be a string");

  // A bare string is accepted as the reply text.
  const reply = typeof obj.reply === "string" ? { text: obj.reply } : obj.reply;
  if (!reply || typeof reply !== "object" || typeof reply.text !== "string" || !reply.text.trim()) {
    errors.push("reply.text must be a non-empty string");
  }

  if (errors.length) return { ok: false, errors };

  // Source labels must be ones that were offered in the prompt; unique, at most 3.
  const known = new Set((input?.context?.sources || []).map((x) => x.label));
  const sources = [];
  for (const l of Array.isArray(reply.sources) ? reply.sources : []) {
    if (typeof l === "string" && /^S\d+$/.test(l) && known.has(l) && !sources.includes(l)) sources.push(l);
    if (sources.length >= 3) break;
  }

  return {
    ok: true,
    value: {
      student_ink_reading: reading.trim(),
      reply: { text: reply.text.trim(), diagram: sanitizeDiagram(reply.diagram), sources }
    }
  };
}

export class TutorError extends Error {
  constructor(message, { status = 502, meta = null } = {}) {
    super(message);
    this.name = "TutorError";
    this.status = status;
    this.meta = meta;
  }
}

// Validates the request body sent by the browser. Returns an error message or null.
export function checkTurnInput(input) {
  const dataUrl = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  if (!input || typeof input !== "object") return "Request body must be a JSON object.";
  if (input.text != null && typeof input.text !== "string") return "text must be a string.";
  if (typeof input.text === "string" && input.text.length > MAX_TEXT_LENGTH) return `The message is too long (at most ${MAX_TEXT_LENGTH} characters).`;
  if (input.inkImage != null && !dataUrl.test(input.inkImage)) return "inkImage must be a base64 PNG, JPEG or WebP data URL.";
  if (input.regionImage != null && !dataUrl.test(input.regionImage)) return "regionImage must be a base64 PNG, JPEG or WebP data URL.";
  if (input.history != null && !Array.isArray(input.history)) return "history must be a list.";
  if (input.pageId != null && typeof input.pageId !== "string") return "pageId must be a string.";
  if (input.regionSources != null) {
    if (!Array.isArray(input.regionSources) || input.regionSources.length > 6) return "regionSources must be a list of at most 6 slides.";
    if (!input.regionSources.every((r) => r && typeof r.documentId === "string" && Number.isInteger(r.page))) return "regionSources entries need a documentId and a page number.";
  }
  if (!input.text?.trim() && !input.inkImage && !input.regionImage) {
    return "Type a message, write on the page, or circle something before sending.";
  }
  return null;
}

// The prompt module plus the pieces that live here (user message and reply validation).
export const tutorPrompt = { ...basePrompt, user: buildUserContent, validate: validateTutorReply };

// The student's side of a turn as stored in the conversation, built like the browser used to.
function studentLine({ text, ink, reading, region, regionPages }) {
  return [
    text?.trim(),
    ink ? `(handwritten) ${reading || "[unreadable]"}` : "",
    region ? "[circled a region of the page]" : "",
    regionPages?.length ? `[circled: ${regionPages.join(", ")}]` : ""
  ].filter(Boolean).join(" ");
}

// Runs one tutor turn through the LLM layer (one retry on invalid JSON happens there).
// deps is { llm, storage, pool, logger, config }; a bare llm (old call style) is accepted for tests.
// With input.pageId the turn is grounded in the course and stored; without it, the body's history is used.
export async function runTurn(deps, input, { temperature, maxTokens } = {}) {
  const llm = deps.llm || deps;
  let full = input;
  let page = null;
  if (deps.llm && deps.storage && input.pageId) {
    page = getPage(deps.storage.db, input.pageId);
    if (!page) throw new TutorError("This page no longer exists. Go back to the course and open it again.", { status: 404 });
    const { courseId, notebookId, courseTitle } = page.page;
    const context = await buildContext(deps, { courseId, text: input.text, inkImage: input.inkImage, regionImage: input.regionImage, regionSources: input.regionSources });
    full = { ...input, history: recentTurns(deps.storage.db, notebookId, { mode: "ask" }), context: { ...context, courseTitle } };
  }
  try {
    const { value, meta } = await llm.callJson(tutorPrompt, full, { cache: false, feature: "tutor", temperature, maxTokens, courseId: page?.page.courseId });
    const labelled = new Map((full.context?.sources || []).map((x) => [x.label, x]));
    const sources = value.reply.sources.map((l) => ({ label: l, ...labelled.get(l).ref }));
    const result = { student_ink_reading: value.student_ink_reading, reply: { ...value.reply, sources } };
    if (page) {
      addTurn(deps.storage.db, {
        notebookId: page.page.notebookId, pageId: page.page.id, mode: "ask", hadDiagram: Boolean(value.reply.diagram), sources,
        student: studentLine({ text: input.text, ink: Boolean(input.inkImage), reading: value.student_ink_reading, region: Boolean(input.regionImage), regionPages: full.context?.regionPages }),
        tutor: value.reply.text
      });
    }
    return { result, meta };
  } catch (err) {
    if (err?.code === "invalid_output") {
      throw new TutorError(
        `The tutor reply was not in the expected format after one retry (${err.errors?.[0] ?? "invalid reply"}). Send again to retry.`,
        { status: 502, meta: err.meta }
      );
    }
    throw err;
  }
}
