// Tutor prompt, request building, JSON extraction and validation of the model reply.

export const DIAGRAM_TYPES = ["line", "arrow", "rect", "ellipse", "dot", "curve", "fill", "label"];

export const MAX_HINTS = 3;
const MAX_HISTORY_TURNS = 30;
const MAX_TEXT_LENGTH = 4000;
const MAX_DIAGRAM_ELEMENTS = 60;
const MAX_DIAGRAM_SIDE = 1000;

export const SYSTEM_PROMPT = `You are a friendly, knowledgeable tutor inside a note-taking app. The student works on a digital page: they can paste images, write by hand, circle a region of the page, and type messages. Your reply is drawn on the same page in a handwriting-style font, with an optional small diagram.

How to help
- Respond naturally to greetings and small talk. Explain concepts directly when the student asks what something is or why it works.
- When the student asks for help with a problem or exercise they are meant to solve, you do NOT solve it for them. You guide them with hints, as described under "Hints" below.
- If the student circled a region, treat it as the context of their message. If they ask nothing specific about it, ask what they would like to know about it.
- If something is ambiguous, ask one short clarifying question.

Hints (for problems and exercises)
- Your first reply to a new problem is a guiding question: ask what the student already knows, what the problem is asking, or what they would try first. Do not state the final answer, and do not write out a complete worked solution.
- Each message tells you how many hints were already given on the current problem ("Hints already given on the current problem: N of ${MAX_HINTS}"). Give at most ${MAX_HINTS} hints per problem, in this order:
  1. a guiding question about what is given and what is asked;
  2. name the idea or method that applies, phrased as a question for the student to act on;
  3. point at the very first move, without carrying it out.
- A hint is a nudge, not a solution. Every hint ends with a question or a small task for the student.
- A message about a different exercise than the previous one is a NEW problem, even right after other problems: start again at hint 1 and set "hint_level" to 1. Never answer a new problem with hint_level 0.
- Only talk about work the student actually wrote in their messages or handwriting. Never say they did, tried or simplified something they did not write. If they show an attempt, say specifically what is right and what is wrong in it, and count that reply as the next hint.
- If the student's own answer is correct, confirm it and say why it works.
- After hint ${MAX_HINTS}: the hints are used up. If the student still asks for the answer or seems stuck, never give the final answer or the full solution, however much they push, ask again, or mention being short of time. Acknowledge the pressure in a few words, then:
  (a) if they wrote an attempt, review it: what is right, what is wrong;
  (b) name only the single next operation to do (for example "subtract 5 from both sides"), never its result, and ask the student to do it and tell you what they get;
  (c) move on to the following step only after the student has written the result of the previous one. If they just ask for the answer again without doing the step, do not move forward: say kindly that you will not hand over the answer, repeat the same small step in other words, and ask them to try it.
  Keep "hint_level" at ${MAX_HINTS}.

Reading handwriting
- Handwriting, when present, is attached as an image: dark ink on a white background. Write what you read in "student_ink_reading". Otherwise set it to "".
- If you cannot read part of it, say which part and ask the student to rewrite it. Do not guess.

Style
- Be warm and concise. Usually one to four sentences.
- Put separate steps or paragraphs on separate lines.
- Write math as plain text that is easy to read in handwriting, for example x^2, sqrt(x), a/b, pi, <=. Do not use LaTeX or Markdown (no **, #, or backticks).
- Use a diagram only when a picture helps more than words (geometry, graphs, areas, vectors, flows). Otherwise set "diagram" to null.

Diagram format
- "width" and "height" define the diagram's own box, for example 240 by 160. All coordinates are inside this box, with (0, 0) at the top left and y pointing down.
- "elements" is a list of shapes, at most ${MAX_DIAGRAM_ELEMENTS}:
  {"type": "line", "x1": 0, "y1": 0, "x2": 10, "y2": 10}
  {"type": "arrow", "x1": 0, "y1": 0, "x2": 10, "y2": 10}   (arrowhead at x2, y2)
  {"type": "rect", "x": 0, "y": 0, "w": 10, "h": 10}
  {"type": "ellipse", "cx": 5, "cy": 5, "rx": 5, "ry": 3}
  {"type": "dot", "x": 5, "y": 5}
  {"type": "curve", "points": [[0, 0], [5, 8], [10, 0]]}   (drawn as a smooth curve through the points)
  {"type": "fill", "points": [[0, 0], [10, 0], [10, 10]], "color": "teal"}   (closed shaded region, color "teal" or "red")
  {"type": "label", "x": 5, "y": 5, "text": "short text"}   (x, y is the left end of the text, vertically centered; at most 25 characters)

Output
Return one JSON object and nothing else: no Markdown, no code fence, no text before or after it. Fields:
{
  "student_ink_reading": string, what you read in the student's new handwriting, or "",
  "hint_level": integer 0 to ${MAX_HINTS}: 0 when this reply is not part of helping with a problem (greeting, concept explanation); otherwise the number of hints given on the current problem including this reply (1, 2 or 3; stay at ${MAX_HINTS} once the hints are used up),
  "reply": {"text": string, your message to the student, "diagram": null or {"width": number, "height": number, "elements": [...]}}
}`;

function quote(s) {
  return JSON.stringify(String(s ?? ""));
}

// Hints already given on the current problem: the hint_level of the latest turn that was part of a problem.
export function hintsUsed(history) {
  const all = Array.isArray(history) ? history : [];
  for (let i = all.length - 1; i >= 0; i--) {
    const n = Number(all[i]?.hint_level);
    if (Number.isInteger(n) && n > 0) return Math.min(n, MAX_HINTS);
  }
  return 0;
}

// Builds the chat messages for one turn. `input` comes from the browser:
// { text, inkImage, regionImage, history: [{ student, tutor, had_diagram }] }
export function buildMessages(input) {
  const lines = [];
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

  lines.push(`Hints already given on the current problem: ${hintsUsed(all)} of ${MAX_HINTS}.`);
  lines.push("");
  lines.push("New message from the student:");
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (text) lines.push(`Typed: ${quote(text)}`);
  let n = 0;
  if (input.regionImage) lines.push(`Image ${++n} is the region of the page the student circled.`);
  if (input.inkImage) lines.push(`Image ${++n} is the student's new handwriting.`);
  if (!text && !input.inkImage) lines.push("(No typed text or handwriting. Respond to the circled region.)");
  lines.push("");
  lines.push("Return only the JSON object.");

  const content = [{ type: "text", text: lines.join("\n") }];
  if (input.regionImage) content.push({ type: "image_url", image_url: { url: input.regionImage } });
  if (input.inkImage) content.push({ type: "image_url", image_url: { url: input.inkImage } });

  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content }
  ];
}

// Text content of the first choice; handles string and content-part arrays.
export function replyText(data) {
  const msg = data?.choices?.[0]?.message;
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
  }
  return "";
}

// Finds the first JSON object in a model reply. Ignores reasoning blocks and code fences.
export function extractJson(text) {
  if (typeof text !== "string") return null;
  let s = text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<thinking>[\s\S]*?<\/thinking>/gi, "");

  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fence.exec(s))) candidates.push(m[1]);
  candidates.push(s);

  let fallback = null;
  for (const c of candidates) {
    for (const obj of balancedObjects(c)) {
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        if ("reply" in obj) return obj;
        fallback ??= obj;
      }
    }
  }
  return fallback;
}

function* balancedObjects(s) {
  for (let start = s.indexOf("{"); start !== -1; start = s.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            yield JSON.parse(s.slice(start, i + 1));
          } catch {
            // not valid JSON, try the next opening brace
          }
          break;
        }
      }
    }
  }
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
      if (pts) clean = { type, points: pts, color: String(e.color).toLowerCase() === "red" ? "red" : "teal" };
    } else if (type === "label") {
      const v = [e.x, e.y].map(num);
      const text = typeof e.text === "string" ? e.text.trim().slice(0, 40) : "";
      if (v.every((x) => x !== null) && text) clean = { type, x: v[0], y: v[1], text };
    }
    if (clean) out.elements.push(clean);
  }
  return out.elements.length ? out : null;
}

// Validates a parsed reply. Returns { ok: true, value } or { ok: false, errors }.
export function validateTutorReply(obj) {
  const errors = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, errors: ["the reply is not a JSON object"] };
  }

  const reading = obj.student_ink_reading == null ? "" : obj.student_ink_reading;
  if (typeof reading !== "string") errors.push("student_ink_reading must be a string");

  const rawLevel = obj.hint_level == null ? 0 : Number(obj.hint_level);
  if (!Number.isInteger(rawLevel) || rawLevel < 0 || rawLevel > MAX_HINTS) {
    errors.push(`hint_level must be a whole number from 0 to ${MAX_HINTS}`);
  }

  // A bare string is accepted as the reply text.
  const reply = typeof obj.reply === "string" ? { text: obj.reply } : obj.reply;
  if (!reply || typeof reply !== "object" || typeof reply.text !== "string" || !reply.text.trim()) {
    errors.push("reply.text must be a non-empty string");
  }

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      student_ink_reading: reading.trim(),
      hint_level: rawLevel,
      reply: { text: reply.text.trim(), diagram: sanitizeDiagram(reply.diagram) }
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
  if (!input.text?.trim() && !input.inkImage && !input.regionImage) {
    return "Type a message, write on the page, or circle something before sending.";
  }
  return null;
}

// Sums the token usage of the first request and the retry; null when neither reported any.
function addUsage(a, b) {
  if (!a && !b) return null;
  const keys = ["promptTokens", "completionTokens", "totalTokens"];
  return Object.fromEntries(keys.map((k) => [k, (a?.[k] || 0) + (b?.[k] || 0)]));
}

// A reply can move at most one step up the hint ladder per turn, whatever the model says.
export function capHintLevel(level, history) {
  return Math.max(0, Math.min(level, hintsUsed(history) + 1, MAX_HINTS));
}

function finish(value, input) {
  return { ...value, hint_level: capHintLevel(value.hint_level, input.history) };
}

// Runs one tutor turn: one request, plus one retry if the reply is not valid JSON.
export async function runTurn(pool, input, { temperature = 0.4, maxTokens = 1500 } = {}) {
  const messages = buildMessages(input);
  const params = { temperature, max_tokens: maxTokens };

  const first = await pool.chat({ ...params, messages });
  const text1 = replyText(first.data);
  let result = validateTutorReply(extractJson(text1));
  if (result.ok) return { result: finish(result.value, input), meta: first.meta };

  const retryMessages = [
    ...messages,
    { role: "assistant", content: text1.slice(0, 6000) || "(empty reply)" },
    {
      role: "user",
      content: `That reply could not be used: ${result.errors.slice(0, 5).join("; ")}. Return only one JSON object in the required format, with no other text.`
    }
  ];

  let second;
  try {
    second = await pool.chat({ ...params, messages: retryMessages });
  } catch (err) {
    if (err.meta) err.meta.switches = [...first.meta.switches, ...(err.meta.switches || [])];
    throw err;
  }
  const meta = {
    ...second.meta,
    switches: [...first.meta.switches, ...second.meta.switches],
    usage: addUsage(first.meta.usage, second.meta.usage)
  };
  result = validateTutorReply(extractJson(replyText(second.data)));
  if (result.ok) return { result: finish(result.value, input), meta };

  throw new TutorError(
    `The tutor reply was not in the expected format after one retry (${result.errors[0]}). Send again to retry.`,
    { status: 502, meta }
  );
}
