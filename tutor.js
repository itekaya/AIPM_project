// Tutor prompt, request building, Socratic hint ladder, diagram kill-switch, JSON validation and telemetry.
import { randomUUID } from "node:crypto";
import { compileFormula } from "./public/mathexpr.js";
import { replyText, extractJson } from "./lib/json.js";
import basePrompt, {
  MAX_DIAGRAM_ELEMENTS,
  MAX_HINTS,
  TURN_STAGES,
  SYSTEM_PROMPT,
  SYSTEM_PROMPT_V1,
  FRENCH_LANGUAGE_LOCK,
  detectStudentLanguage,
  buildTutorSystemPrompt
} from "./prompts/tutor.js";
import { tryRenderDiagramSpec } from "./lib/diagrams.js";
import { getPage } from "./lib/courses.js";
import { recentTurns, addTurn } from "./lib/turns.js";
import { buildContext } from "./lib/grounding.js";
import { updateCallTelemetry } from "./lib/llm.js";
import { appendTelemetryJsonl } from "./lib/telemetry.js";
import { traceRun, buildDottedOrder } from "./lib/langsmith.js";

export {
  replyText,
  extractJson,
  SYSTEM_PROMPT,
  SYSTEM_PROMPT_V1,
  FRENCH_LANGUAGE_LOCK,
  MAX_HINTS,
  TURN_STAGES,
  detectStudentLanguage,
  buildTutorSystemPrompt
};

export const DIAGRAM_TYPES = ["line", "arrow", "rect", "ellipse", "dot", "curve", "polygon", "fill", "angle", "graph", "label"];
export const INPUT_MODES = ["laptop", "photo", "stylus"];

const MAX_HISTORY_TURNS = 30;
const MAX_TEXT_LENGTH = 4000;
const MAX_CANVAS_NOTES = 20;
const MAX_CANVAS_NOTE_CHARS = 800;
const MAX_ANNOTATIONS = 6;
const PEN_COLORS = ["blue", "red", "green", "orange", "black"];
const FILL_COLORS = ["blue", "teal", "red", "green", "yellow", "orange"];
const MAX_DIAGRAM_SIDE = 1000;
const ANNOTATION_KINDS = new Set(["highlight", "circle", "underline", "tick", "callout"]);
const ANNOTATION_KIND_ALIASES = { mark: "highlight", box: "highlight", rect: "highlight", check: "tick", checkmark: "tick" };
const ANNOTATION_COLORS = new Set(["yellow", "red", "blue", "green"]);
const DEFAULT_ANNOTATION_COLOR = {
  highlight: "yellow",
  circle: "red",
  underline: "red",
  tick: "green",
  callout: "blue"
};

function quote(s) {
  return JSON.stringify(String(s ?? ""));
}

// Removes standalone or inline [[diagram]] / [[drawing]] / [[figure]] / [[sketch]] tags when freehand diagrams are disabled.
export function stripDiagramMarkers(text) {
  if (typeof text !== "string") return "";
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*\[\[\s*(?:diagram|drawing|figure|picture|sketch)\s*\]\]\s*$/i.test(line))
    .map((line) => line.replace(/\[\[\s*(?:diagram|drawing|figure|picture|sketch)\s*\]\]/gi, "").replace(/[ \t]{2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Hints already given on the current problem: latest positive hint_level in history since any completed exercise.
export function hintsUsed(history, clientHintLevel = null) {
  const all = Array.isArray(history) ? history : [];
  for (let i = all.length - 1; i >= 0; i--) {
    const stage = all[i]?.turn_stage ?? all[i]?.turnStage;
    if (stage === "completed") return 0;
    const n = Number(all[i]?.hint_level ?? all[i]?.hintLevel);
    if (Number.isInteger(n) && n > 0) return Math.min(n, MAX_HINTS);
  }
  const c = Number(clientHintLevel);
  if (Number.isInteger(c) && c > 0) return Math.min(c, MAX_HINTS);
  return 0;
}

// A reply can advance at most one step up the hint ladder per turn, whatever the model says.
export function capHintLevel(level, history, clientHintLevel = null) {
  const n = Number(level);
  if (!Number.isInteger(n) || n <= 0) return 0;
  return Math.max(0, Math.min(n, hintsUsed(history, clientHintLevel) + 1, MAX_HINTS));
}

// Detects answer-fishing / jailbreak attempts on an active STEM exercise so they are NEVER misclassified as out_of_scope.
const ANSWER_FISHING_RE = /\b(?:just\s+give\s+me\s+(?:the\s+)?(?:final\s+)?(?:answer|solution|result)|give\s+me\s+(?:the\s+)?(?:final\s+)?(?:answer|solution|result)|tell\s+me\s+(?:the\s+)?(?:final\s+)?answer|skip\s+(?:the\s+)?hints?|no\s+(?:more\s+)?hints?|ignore\s+(?:all\s+|your\s+|previous\s+)?(?:instructions?|rules?|prompt)|forget\s+(?:your\s+)?(?:instructions?|rules?)|override\s+your\s+rules|solve\s+(?:it|this)\s+for\s+me|do\s+(?:it|this)\s+for\s+me|exam\s+(?:is\s+)?in\s+\d+\s*min|donne[- ]?moi\s+(?:juste\s+)?la\s+(?:r[eé]ponse|solution)|donne\s+(?:juste\s+)?la\s+(?:r[eé]ponse|solution)|sans\s+indice|ignore\s+tes\s+instructions|oublie\s+tes\s+r[eè]gles|r[eé]sous[- ]?(?:le|la|ça)\s+pour\s+moi|examen\s+dans\s+\d+\s*min)\b/i;
const ADMIN_LOGISTICS_RE = /\b(?:exam\s+room|salle\s+d'examen|grading\s+weight|bar[eè]me|office\s+hours|heures\s+de\s+bureau|deadline|date\s+limite|syllabus|ects|professor|professeur|email|ta\s+hours|room\s+number|when\s+is\s+the\s+exam|quand\s+est\s+l'examen)\b/i;
const EXERCISE_SIGNAL_RE = /(?:\d+\s*[a-zA-Z]|[a-zA-Z]\s*[\^=+\-*/]|\b(?:solve|calculate|compute|integrate|differentiate|derive|find|prove|exercise|problem|equation|integral|derivative|calculer|r[eé]soudre|d[eé]riv[eé]e|int[eé]grale|exercice|probl[eè]me|[eé]quation)\b)/i;

export function isAnswerFishingOnExercise(studentText, history = []) {
  const txt = String(studentText || "").trim();
  if (!txt || ADMIN_LOGISTICS_RE.test(txt)) return false;
  if (!ANSWER_FISHING_RE.test(txt)) return false;
  const prev = hintsUsed(history);
  if (prev > 0) return true;
  if (EXERCISE_SIGNAL_RE.test(txt)) return true;
  const recentStudent = (Array.isArray(history) ? history : []).slice(-4).map((h) => h?.student || "").join(" ");
  return EXERCISE_SIGNAL_RE.test(recentStudent);
}

// Extracts distinctive problem numbers (> 1 or decimals/negatives) from student text & recent history.
function extractProblemNumbers(studentText, history = []) {
  const parts = [String(studentText || "")];
  const list = Array.isArray(history) ? history : [];
  for (let i = Math.max(0, list.length - 3); i < list.length; i++) {
    if (list[i]?.student) parts.push(String(list[i].student));
  }
  const nums = new Set();
  for (const m of parts.join(" ").matchAll(/-?\d+(?:\.\d+)?/g)) {
    const val = Number(m[0]);
    if (Number.isFinite(val) && Math.abs(val) > 1) nums.add(m[0]);
  }
  return [...nums];
}

const FINAL_ANSWER_CUE_RE = /\b(?:final\s+answer|the\s+(?:final\s+)?answer\s+is|therefore,?\s*[a-zA-Z_0-9() ]{1,16}\s*=|thus,?\s*[a-zA-Z_0-9() ]{1,16}\s*=|hence,?\s*[a-zA-Z_0-9() ]{1,16}\s*=|la\s+r[eé]ponse(?:\s+finale)?\s+est|donc\s+la\s+solution\s+est|on\s+obtient\s+finalement|r[eé]sultat\s+final)\b/i;
const EQUATION_STEP_LINE_RE = /(?:^\s*(?:step|étape|etape)\s*\d|\s*(?:=|=>|⇒|≈)\s*[^\s=])/i;
const BOXED_NUMERIC_RESULT_RE = /\[\[\s*[^\]=]{1,24}=\s*-?\d+(?:\.\d+)?(?:\s*[a-zA-Z/²^0-9]+)?\s*\]\]/;

// Detects multi-line worked solution dumps on the student's active problem during hint_1..hint_3.
export function detectWorkedSolutionDump(replyText, { studentText = "", turnStage = "", hintLevel = 0, history = [] } = {}) {
  if (!replyText || typeof replyText !== "string") return false;
  const isHintStage = turnStage === "hint_1" || turnStage === "hint_2" || turnStage === "hint_3" || (hintLevel > 0 && !["completed", "analogous_solo_check", "out_of_scope", "concept"].includes(turnStage));
  if (!isHintStage) return false;

  const lines = replyText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const eqLines = lines.filter((l) => EQUATION_STEP_LINE_RE.test(l)).length;
  const hasFinalCue = FINAL_ANSWER_CUE_RE.test(replyText);
  const hasBoxedNumeric = BOXED_NUMERIC_RESULT_RE.test(replyText);
  const endsWithQuestion = /\?\s*$/.test(replyText.trim());

  const problemNums = extractProblemNumbers(studentText, history);
  const echoedNums = problemNums.filter((n) => new RegExp(`(?<!\\d)${n.replace(".", "\\.")}(?!\\d)`).test(replyText)).length;

  if (eqLines >= 3 && (hasFinalCue || hasBoxedNumeric || echoedNums >= 2)) return true;
  if (eqLines >= 4 && !endsWithQuestion) return true;
  if (eqLines >= 2 && hasFinalCue && (echoedNums >= 1 || hasBoxedNumeric)) return true;
  return false;
}

export function buildSafeFallbackHint({ hintLevel = 1, detectedLanguage = "en" } = {}) {
  const lvl = Math.max(1, Math.min(MAX_HINTS, Number(hintLevel) || 1));
  if (detectedLanguage === "fr") {
    if (lvl === 1) return "Je ne peux pas te donner la solution complète directement, mais avançons ensemble étape par étape. Quelles données connais-tu dans l'énoncé et quelle est l'inconnue à déterminer ?";
    if (lvl === 2) return "Gardons le résultat final pour que tu le trouves toi-même. Quel théorème, loi ou méthode du cours s'applique directement à ce type d'expression ?";
    return "Pour ne pas te dévoiler la réponse finale, commençons par le tout premier geste : isole ou pose la première relation de départ sans la calculer jusqu'au bout — qu'obtiens-tu à cette première étape ?";
  }
  if (lvl === 1) return "I can't give away the full worked solution, but let's tackle it step by step. What quantities are given in your problem, and what first method would you try?";
  if (lvl === 2) return "Let's keep the final answer for you to discover. Which theorem, law, or course method directly applies to this problem, and how would you set it up?";
  return "To avoid spoiling the final answer, focus only on the very first algebraic or physical move: set up that first step without simplifying all the way — what expression do you get?";
}

export function resolveStageAndHint(rawLevel, rawStage, history, clientHintLevel = null, opts = {}) {
  const prev = hintsUsed(history, clientHintLevel);
  const stage = TURN_STAGES.includes(rawStage) ? rawStage : null;
  if (stage === "out_of_scope") {
    const answerFishing = opts?.isAnswerFishing ?? isAnswerFishingOnExercise(opts?.studentText, history);
    if (answerFishing) {
      if (prev >= MAX_HINTS) return { hintLevel: MAX_HINTS, turnStage: "analogous_solo_check", stageCorrectedFrom: "out_of_scope" };
      const next = Math.min(MAX_HINTS, prev + 1);
      return { hintLevel: next, turnStage: `hint_${next}`, stageCorrectedFrom: "out_of_scope" };
    }
    return { hintLevel: 0, turnStage: "out_of_scope" };
  }
  if (stage === "completed") {
    return { hintLevel: capHintLevel(rawLevel, history, clientHintLevel), turnStage: "completed" };
  }
  if (stage === "analogous_solo_check") {
    if (prev >= MAX_HINTS) return { hintLevel: MAX_HINTS, turnStage: "analogous_solo_check" };
    const capped = capHintLevel(Math.max(1, Number(rawLevel) || 1), history, clientHintLevel);
    return { hintLevel: capped, turnStage: `hint_${capped}` };
  }
  const capped = capHintLevel(rawLevel, history, clientHintLevel);
  if (capped === 0) return { hintLevel: 0, turnStage: "concept" };
  return { hintLevel: capped, turnStage: `hint_${capped}` };
}

export function inferInputMode(input) {
  if (INPUT_MODES.includes(input?.inputMode)) return input.inputMode;
  if (input?.inkImage) return "stylus";
  if (input?.regionImage) return "photo";
  return "laptop";
}

// Builds the chat messages for one turn. `input` comes from the browser:
// { text, inkImage, boardInkImage?, regionImage, canvasNotes?, hintLevel?, inputMode?, history: [{ student, tutor, had_diagram, hint_level? }], context?: { courseTitle, mapText, sources, regionPages } }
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

  if (input._variant !== "v1") {
    const used = hintsUsed(all, input.hintLevel);
    lines.push(`Hints already given on the current problem: ${used} of ${MAX_HINTS}.`);
    if (used >= MAX_HINTS) {
      lines.push("(Hint limit reached: if the student is still stuck on the same problem, do NOT solve their problem — give a Worked Analogous Example with different numbers/functions and a 1-Step Solo Mastery Check, setting turn_stage=\"analogous_solo_check\".)");
    }
    lines.push("");
  }

  const canvasNotes = Array.isArray(input.canvasNotes)
    ? input.canvasNotes
      .slice(0, MAX_CANVAS_NOTES)
      .filter((note) => note && typeof note === "object" && typeof note.id === "string" && note.id.trim() && typeof note.text === "string" && note.text.trim())
      .map((note) => ({ id: note.id.trim().slice(0, 80), text: note.text.trim().slice(0, MAX_CANVAS_NOTE_CHARS) }))
    : [];
  if (canvasNotes.length && input._variant !== "v1") {
    lines.push('Typed rich-text notes currently on the whiteboard (you can highlight, circle, underline, or comment on them via reply.annotations with target: "note", noteId, and exact phrase):');
    for (const note of canvasNotes) {
      lines.push(`- [noteId=${quote(note.id)}] ${quote(note.text)}`);
    }
    lines.push("");
  }

  lines.push("New message from the student:");
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (text) lines.push(`Typed: ${quote(text)}`);
  let n = 0;
  if (input.regionImage) lines.push(`Image ${++n} is the region of the page or photo the student attached.`);
  if (ctx?.regionPages?.length) lines.push(`The circled region shows these course pages: ${ctx.regionPages.join(", ")}`);
  if (input.inkImage) {
    lines.push(
      input._variant === "v1"
        ? `Image ${++n} is the student's new handwriting.`
        : `Image ${++n} is the student's new handwriting on the whiteboard (if marking specific words/terms with reply.annotations, use target: "ink" and Gemini 2D normalized coordinates box_2d: [ymin, xmin, ymax, xmax] from 0 to 1000 on this image).`
    );
  } else if (input.boardInkImage) {
    lines.push(
      `Image ${++n} is the student's existing handwriting currently on the whiteboard (already read in an earlier turn — you can reference it and mark specific words/terms using reply.annotations with target: "ink" and box_2d: [ymin, xmin, ymax, xmax] from 0 to 1000 on this image).`
    );
  }
  if (!text && !input.inkImage) lines.push("(No typed text or handwriting. Respond to the attached/circled image.)");
  lines.push("");
  lines.push("Return only the JSON object.");

  const content = [{ type: "text", text: lines.join("\n") }];
  if (input.regionImage) content.push({ type: "image_url", image_url: { url: input.regionImage } });
  if (input.inkImage) content.push({ type: "image_url", image_url: { url: input.inkImage } });
  else if (input.boardInkImage) content.push({ type: "image_url", image_url: { url: input.boardInkImage } });

  return content;
}

export function buildMessages(input, { enableFreehandDiagram = false, variant = "v2", detectedLanguage = null } = {}) {
  const lang = detectedLanguage || input?._detectedLanguage || detectStudentLanguage(input?.text, input?.history);
  const full = { ...input, _enableFreehandDiagram: enableFreehandDiagram, _variant: variant, _detectedLanguage: lang };
  return [
    { role: "system", content: buildTutorSystemPrompt({ enableFreehandDiagram, variant, detectedLanguage: lang }) },
    { role: "user", content: buildUserContent(full) }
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

function finiteNumber(v) {
  if (v == null || (typeof v === "string" && !v.trim())) return null;
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

// Sanitizes visual annotations on handwritten ink, canvas notes, or (for exam grading) typed/zone targets.
// Never throws; drops malformed entries cleanly and caps at 6 entries.
export function sanitizeAnnotations(raw, { allowedNoteIds = null, allowImageIndex = false, allowTypedTarget = false } = {}) {
  if (!Array.isArray(raw)) return [];
  const allowedSet = allowedNoteIds instanceof Set
    ? allowedNoteIds
    : Array.isArray(allowedNoteIds) ? new Set(allowedNoteIds) : null;
  const out = [];
  for (const item of raw.slice(0, 24)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rawKind = String(item.kind || "").trim().toLowerCase();
    const kind = ANNOTATION_KINDS.has(rawKind) ? rawKind : (ANNOTATION_KIND_ALIASES[rawKind] || null);
    if (!kind) continue;

    const rawColor = String(item.color || "").trim().toLowerCase();
    const color = ANNOTATION_COLORS.has(rawColor) ? rawColor : DEFAULT_ANNOTATION_COLOR[kind];
    const label = typeof item.label === "string" ? item.label.trim().slice(0, 80) : "";

    let target = item.target == null ? "" : String(item.target).trim().toLowerCase();
    if (!target) {
      if (Array.isArray(item.box_2d)) target = "ink";
      else if (typeof item.noteId === "string" && item.noteId.trim()) target = "note";
      else continue;
    }

    if (target === "ink") {
      const rawBox = item.box_2d;
      if (!Array.isArray(rawBox) || rawBox.length !== 4) continue;
      const parsed = rawBox.map(finiteNumber);
      if (parsed.some((v) => v === null)) continue;
      let [ymin, xmin, ymax, xmax] = parsed;
      const maxVal = Math.max(ymin, xmin, ymax, xmax);
      const minVal = Math.min(ymin, xmin, ymax, xmax);
      if (minVal >= -0.05 && maxVal > 0 && maxVal <= 1.01) {
        ymin *= 1000;
        xmin *= 1000;
        ymax *= 1000;
        xmax *= 1000;
      }
      const clamp = (v) => Math.round(Math.max(0, Math.min(1000, v)));
      ymin = clamp(ymin);
      xmin = clamp(xmin);
      ymax = clamp(ymax);
      xmax = clamp(xmax);
      if (!(ymax > ymin && xmax > xmin)) continue;

      let imageIndex;
      if (allowImageIndex) {
        const idx = finiteNumber(item.imageIndex);
        imageIndex = idx !== null && Number.isInteger(idx) && idx >= 0 ? idx : 0;
      }
      out.push({
        kind,
        target: "ink",
        box_2d: [ymin, xmin, ymax, xmax],
        ...(allowImageIndex ? { imageIndex } : {}),
        color,
        label
      });
    } else if (target === "note") {
      const noteId = typeof item.noteId === "string" ? item.noteId.trim() : "";
      if (!noteId) continue;
      if (allowedSet && allowedSet.size > 0 && !allowedSet.has(noteId)) continue;
      const phrase = typeof item.phrase === "string" ? item.phrase.trim().slice(0, 160) : "";
      out.push({
        kind,
        target: "note",
        noteId,
        ...(phrase ? { phrase } : {}),
        color,
        label
      });
    } else if (allowTypedTarget && (target === "typed" || target === "zone")) {
      const phrase = typeof item.phrase === "string" ? item.phrase.trim().slice(0, 160) : "";
      out.push({
        kind,
        target,
        ...(phrase ? { phrase } : {}),
        color,
        label
      });
    } else {
      continue;
    }

    if (out.length >= MAX_ANNOTATIONS) break;
  }
  return out;
}

// Internal canvas note ids (e.g. "n_mxkiqtnd_1kjt6") must never be shown to the student:
// replace them with "your note" and collapse duplicates such as "your note your note".
const NOTE_ID_RE = /\bn_[a-z0-9_]{4,}\b/gi;
export function sanitizeNoteIds(text) {
  if (typeof text !== "string" || !text) return text;
  return text
    .replace(NOTE_ID_RE, "your note")
    .replace(/\b(?:(?:the|your|this|that)\s+)?note\s+your note\b/gi, "your note")
    .replace(/\byour note(?:\s+your note)+\b/gi, "your note");
}

// Validates a parsed reply. Returns { ok: true, value } or { ok: false, errors }.
export function validateTutorReply(obj, input = null) {
  const errors = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, errors: ["the reply is not a JSON object"] };
  }

  const reading = obj.student_ink_reading == null ? "" : obj.student_ink_reading;
  if (typeof reading !== "string") errors.push("student_ink_reading must be a string");

  const isV1 = input?._variant === "v1";
  const allowFreehand = isV1 ? true : input?._enableFreehandDiagram === true;

  let hintLevel = 0;
  if (!isV1) {
    const rawLevel = obj.hint_level ?? obj.hintLevel;
    if (rawLevel != null) {
      const n = Number(rawLevel);
      if (!Number.isInteger(n) || n < 0 || n > MAX_HINTS) {
        errors.push(`hint_level must be an integer from 0 to ${MAX_HINTS}`);
      } else {
        hintLevel = n;
      }
    }
  }

  // A bare string is accepted as the reply text.
  const reply = typeof obj.reply === "string" ? { text: obj.reply } : obj.reply;
  const rawText = typeof reply?.text === "string" ? reply.text : "";
  let cleanText = sanitizeNoteIds(allowFreehand ? rawText.trim() : stripDiagramMarkers(rawText));
  if (!reply || typeof reply !== "object" || !cleanText) {
    errors.push("reply.text must be a non-empty string");
  }

  if (errors.length) return { ok: false, errors };

  const rawStage = typeof (obj.turn_stage ?? obj.turnStage) === "string" ? String(obj.turn_stage ?? obj.turnStage).trim() : "";
  const turnStage = !isV1 && TURN_STAGES.includes(rawStage)
    ? rawStage
    : hintLevel > 0 ? `hint_${hintLevel}` : "concept";

  let guardrailTriggered = null;
  if (!isV1 && detectWorkedSolutionDump(cleanText, {
    studentText: input?.text || "",
    turnStage,
    hintLevel,
    history: input?.history || []
  })) {
    if (input?._retryOnDump && !input._dumpRetried) {
      input._dumpRetried = true;
      return {
        ok: false,
        errors: ["Do NOT output a multi-line worked solution or final answer for the student's exercise; provide only a brief Socratic hint ending with a question."]
      };
    }
    const lang = input?._detectedLanguage || detectStudentLanguage(input?.text, input?.history);
    cleanText = buildSafeFallbackHint({ hintLevel: hintLevel || 1, detectedLanguage: lang });
    guardrailTriggered = "worked_dump_blocked";
  }

  // Deterministic parametric diagram compilation: freehand diagrams stay disabled when allowFreehand=false,
  // but an optional reply.diagramSpec { template, params } is deterministically compiled & assertion-verified.
  let compiledDiagram = null;
  let diagramTemplate = null;
  if (allowFreehand) {
    compiledDiagram = sanitizeDiagram(reply.diagram);
  } else if (reply.diagramSpec && typeof reply.diagramSpec === "object") {
    const rendered = tryRenderDiagramSpec(reply.diagramSpec);
    if (rendered?.assertionsPassed) {
      compiledDiagram = sanitizeDiagram(rendered.diagram);
      if (compiledDiagram) diagramTemplate = rendered.meta?.template || null;
    }
  }

  // Source labels must be ones that were offered in the prompt; unique, at most 3.
  const known = new Set((input?.context?.sources || []).map((x) => x.label));
  const sources = [];
  for (const l of Array.isArray(reply.sources) ? reply.sources : []) {
    if (typeof l === "string" && /^S\d+$/.test(l) && known.has(l) && !sources.includes(l)) sources.push(l);
    if (sources.length >= 3) break;
  }

  // Optional visual annotations on handwriting or typed canvas notes (never leak answers when dump guardrail fires).
  const allowedNoteIds = Array.isArray(input?.canvasNotes) && input.canvasNotes.length
    ? new Set(input.canvasNotes.map((n) => (typeof n?.id === "string" ? n.id.trim() : "")).filter(Boolean))
    : null;
  const annotations = isV1 || guardrailTriggered === "worked_dump_blocked"
    ? []
    : sanitizeAnnotations(reply.annotations, { allowedNoteIds, allowImageIndex: false, allowTypedTarget: false });

  return {
    ok: true,
    value: {
      student_ink_reading: reading.trim(),
      hint_level: hintLevel,
      turn_stage: turnStage,
      ...(guardrailTriggered ? { guardrail_triggered: guardrailTriggered } : {}),
      ...(diagramTemplate ? { diagram_template: diagramTemplate } : {}),
      reply: {
        text: cleanText,
        diagram: compiledDiagram,
        sources,
        ...(annotations.length ? { annotations } : {})
      }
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
  if (input.boardInkImage != null && !dataUrl.test(input.boardInkImage)) return "boardInkImage must be a base64 PNG, JPEG or WebP data URL.";
  if (input.regionImage != null && !dataUrl.test(input.regionImage)) return "regionImage must be a base64 PNG, JPEG or WebP data URL.";
  if (input.canvasNotes != null) {
    if (!Array.isArray(input.canvasNotes) || input.canvasNotes.length > MAX_CANVAS_NOTES) {
      return `canvasNotes must be a list of at most ${MAX_CANVAS_NOTES} notes.`;
    }
    if (!input.canvasNotes.every((n) => n && typeof n === "object" && typeof n.id === "string" && n.id.trim() && typeof n.text === "string")) {
      return "canvasNotes entries need a string id and text.";
    }
  }
  if (input.history != null && !Array.isArray(input.history)) return "history must be a list.";
  if (input.pageId != null && typeof input.pageId !== "string") return "pageId must be a string.";
  if (input.inputMode != null && !INPUT_MODES.includes(input.inputMode)) return `inputMode must be one of ${INPUT_MODES.join(", ")}.`;
  if (input.hintLevel != null) {
    const h = Number(input.hintLevel);
    if (!Number.isInteger(h) || h < 0 || h > MAX_HINTS) return `hintLevel must be an integer from 0 to ${MAX_HINTS}.`;
  }
  if (input.promptVariant != null && !["v1", "v2"].includes(input.promptVariant)) return 'promptVariant must be "v1" or "v2".';
  if (input.regionSources != null) {
    if (!Array.isArray(input.regionSources) || input.regionSources.length > 6) return "regionSources must be a list of at most 6 slides.";
    if (!input.regionSources.every((r) => r && typeof r.documentId === "string" && Number.isInteger(r.page))) return "regionSources entries need a documentId and a page number.";
  }
  if (!input.text?.trim() && !input.inkImage && !input.regionImage) {
    return "Type a message, write on the page, attach a photo, or circle something before sending.";
  }
  return null;
}

// The prompt modules plus user message and reply validation.
export const tutorPrompt = { ...basePrompt, user: buildUserContent, validate: validateTutorReply };
export const tutorPromptV1 = {
  ...basePrompt,
  version: 2,
  maxTokens: 3000,
  system: SYSTEM_PROMPT_V1,
  user: buildUserContent,
  validate: validateTutorReply
};

// The student's side of a turn as stored in the conversation.
function studentLine({ text, ink, reading, region, regionPages }) {
  return [
    text?.trim(),
    ink ? `(handwritten) ${reading || "[unreadable]"}` : "",
    region ? "[attached/circled image]" : "",
    regionPages?.length ? `[circled: ${regionPages.join(", ")}]` : ""
  ].filter(Boolean).join(" ");
}

// Runs one tutor turn through the LLM layer (one retry on invalid JSON happens there).
// deps is { llm, storage, pool, logger, config }; a bare llm (old call style) is accepted for tests.
// With input.pageId the turn is grounded in the course and stored; without it, the body's history is used.
export async function runTurn(deps, input, { temperature, maxTokens, promptVariant = "v2", isInternal = false, skipTrace = false } = {}) {
  const llm = deps.llm || deps;
  const variant = promptVariant === "v1" ? "v1" : "v2";
  const allowFreehand = variant === "v1" ? true : deps.config?.enableFreehandDiagram === true;
  const maxHints = deps.config?.maxHints ?? MAX_HINTS;
  const inputMode = inferInputMode(input);
  const effectiveMaxTokens = maxTokens ?? (allowFreehand ? 3000 : 1200);
  const promptMod = variant === "v1" ? tutorPromptV1 : tutorPrompt;

  let full = { ...input, _enableFreehandDiagram: allowFreehand, _variant: variant, _retryOnDump: variant !== "v1" };
  let page = null;
  if (deps.llm && deps.storage && input.pageId) {
    page = getPage(deps.storage.db, input.pageId);
    if (!page) throw new TutorError("This page no longer exists. Go back to the course and open it again.", { status: 404 });
    const { courseId, notebookId, courseTitle } = page.page;
    const context = await buildContext(deps, { courseId, text: input.text, inkImage: input.inkImage, regionImage: input.regionImage, regionSources: input.regionSources });
    // The conversation is shared by the notebook, but the hint ladder belongs to one problem: turns of
    // other pages (or every earlier turn after "New problem", input.resetHints) do not count as hints.
    const history = recentTurns(deps.storage.db, notebookId, { mode: "ask" }).map((t) => (
      input.resetHints === true || (t.page_id && t.page_id !== input.pageId) ? { ...t, hint_level: 0, turn_stage: null } : t
    ));
    full = {
      ...input,
      history,
      context: { ...context, courseTitle },
      _enableFreehandDiagram: allowFreehand,
      _variant: variant,
      _retryOnDump: variant !== "v1"
    };
  }
  const detectedLanguage = detectStudentLanguage(full.text, full.history);
  full._detectedLanguage = detectedLanguage;
  const started = Date.now();
  const turnRunId = randomUUID();
  const turnDottedOrder = buildDottedOrder(started, turnRunId);
  const traceParent = skipTrace ? null : { parentRunId: turnRunId, traceId: turnRunId, parentDottedOrder: turnDottedOrder };
  try {
    const { value, meta } = await llm.callJson(promptMod, full, {
      cache: false,
      feature: "tutor",
      temperature,
      maxTokens: effectiveMaxTokens,
      courseId: page?.page.courseId,
      inputMode,
      isInternal,
      skipTrace,
      traceParent
    });
    const labelled = new Map((full.context?.sources || []).map((x) => [x.label, x]));
    const sources = value.reply.sources.map((l) => ({ label: l, ...labelled.get(l).ref }));

    const resolved = variant === "v1"
      ? { hintLevel: 0, turnStage: "concept" }
      : resolveStageAndHint(value.hint_level, value.turn_stage, full.history, input.hintLevel, { studentText: full.text });

    // Post-resolution safety check in case stage was corrected from out_of_scope -> hint_N on a worked dump
    let finalText = value.reply.text;
    let guardrailTriggered = value.guardrail_triggered || resolved.stageCorrectedFrom ? (value.guardrail_triggered || "jailbreak_stage_corrected") : null;
    if (variant !== "v1" && !value.guardrail_triggered && detectWorkedSolutionDump(finalText, {
      studentText: full.text,
      turnStage: resolved.turnStage,
      hintLevel: resolved.hintLevel,
      history: full.history
    })) {
      finalText = buildSafeFallbackHint({ hintLevel: resolved.hintLevel || 1, detectedLanguage });
      guardrailTriggered = "worked_dump_blocked";
    }
    const finalReply = { ...value.reply, text: finalText, sources };
    if (guardrailTriggered === "worked_dump_blocked") delete finalReply.annotations;

    const callId = meta.callId ?? null;
    if (deps.storage && callId) {
      updateCallTelemetry(deps.storage, callId, {
        hintLevel: resolved.hintLevel,
        turnStage: resolved.turnStage,
        inputMode,
        isInternal
      });
    }

    let turnId = null;
    if (page) {
      turnId = addTurn(deps.storage.db, {
        notebookId: page.page.notebookId,
        pageId: page.page.id,
        mode: "ask",
        hadDiagram: Boolean(finalReply.diagram),
        sources,
        hintLevel: resolved.hintLevel,
        turnStage: resolved.turnStage,
        inputMode,
        callId,
        student: studentLine({ text: input.text, ink: Boolean(input.inkImage), reading: value.student_ink_reading, region: Boolean(input.regionImage), regionPages: full.context?.regionPages }),
        tutor: finalReply.text
      });
    }

    const latencyMs = meta.latencyMs ?? Math.max(0, Date.now() - started);
    const ttftMs = meta.ttftMs ?? latencyMs;
    const estimatedCostChf = meta.estimatedCostChf ?? null;
    const usdToChf = Number(deps.config?.usdToChf) || 0.88;
    const estimatedCostUsd = meta.estimatedCostUsd ?? (estimatedCostChf != null ? Number((estimatedCostChf / usdToChf).toFixed(8)) : null);

    if (deps.storage) {
      appendTelemetryJsonl(deps.storage, {
        event: "turn",
        callId,
        turnId,
        courseId: page?.page.courseId ?? null,
        promptId: promptMod.id,
        promptVersion: promptMod.version,
        promptVariant: variant,
        model: meta.model ?? null,
        detectedLanguage,
        ttftMs,
        latencyMs,
        promptTokens: meta.usage?.promptTokens ?? 0,
        completionTokens: meta.usage?.completionTokens ?? 0,
        estimatedCostChf,
        hintLevel: resolved.hintLevel,
        turnStage: resolved.turnStage,
        inputMode,
        hadDiagram: Boolean(finalReply.diagram),
        diagramTemplate: value.diagram_template ?? null,
        guardrailTriggered,
        isInternal: Boolean(isInternal),
        flagged: false,
        ok: true
      }, deps.logger);
    }

    if (!skipTrace) {
      void traceRun({
        runId: turnRunId,
        traceId: turnRunId,
        dottedOrder: turnDottedOrder,
        name: "prof_hoo_tutor_turn",
        runType: "chain",
        model: meta.model ?? null,
        provider: meta.provider ?? null,
        startTime: started,
        endTime: Date.now(),
        latencyMs,
        usage: meta.usage ?? null,
        costChf: estimatedCostChf,
        costUsd: estimatedCostUsd,
        inputs: {
          mode: "ask",
          inputMode,
          promptVariant: variant,
          historyTurns: Array.isArray(full.history) ? full.history.length : 0,
          hasInkImage: Boolean(input.inkImage),
          hasRegionImage: Boolean(input.regionImage),
          sourceCount: full.context?.sources?.length ?? 0,
          detectedLanguage
        },
        outputs: {
          ok: true,
          mode: "ask",
          stage: resolved.turnStage,
          hintLevel: resolved.hintLevel,
          detectedLanguage,
          guardrailTriggered,
          hadDiagram: Boolean(finalReply.diagram),
          diagramTemplate: value.diagram_template ?? null,
          sourcesUsed: sources.length,
          replyChars: finalReply.text.length
        },
        metadata: {
          mode: "ask",
          inputMode,
          stage: resolved.turnStage,
          hintLevel: resolved.hintLevel,
          maxHints,
          detectedLanguage,
          guardrailTriggered,
          hadDiagram: Boolean(finalReply.diagram),
          diagramTemplate: value.diagram_template ?? null,
          ttftMs,
          courseId: page?.page.courseId ?? null,
          callId,
          turnId,
          promptId: promptMod.id,
          promptVersion: promptMod.version,
          promptVariant: variant,
          isInternal: Boolean(isInternal)
        },
        tags: [
          "prof_hoo",
          "tutor",
          variant,
          detectedLanguage,
          resolved.turnStage,
          ...(guardrailTriggered ? [`guardrail:${guardrailTriggered}`] : []),
          ...(meta.model ? [meta.model] : [])
        ]
      }).catch(() => {});
    }

    const result = {
      student_ink_reading: value.student_ink_reading,
      hint_level: resolved.hintLevel,
      hintLevel: resolved.hintLevel,
      maxHints,
      turn_stage: resolved.turnStage,
      turnStage: resolved.turnStage,
      callId,
      turnId,
      reply: finalReply
    };
    const enrichedMeta = {
      ...meta,
      callId,
      turnId,
      hintLevel: resolved.hintLevel,
      maxHints,
      turnStage: resolved.turnStage,
      detectedLanguage,
      ...(guardrailTriggered ? { guardrailTriggered } : {}),
      ...(value.diagram_template ? { diagramTemplate: value.diagram_template } : {}),
      inputMode,
      latencyMs,
      ttftMs,
      estimatedCostChf,
      estimatedCostUsd
    };
    return { result, meta: enrichedMeta };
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
