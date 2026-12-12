// Helpers to read a model reply: text of the first choice and the first JSON object inside it.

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
// An object containing `requireKey` is preferred over earlier ones; requireKey null returns the first object.
export function extractJson(text, { requireKey = "reply" } = {}) {
  if (typeof text !== "string") return null;
  const s = text.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<thinking>[\s\S]*?<\/thinking>/gi, "");

  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fence.exec(s))) candidates.push(m[1]);
  candidates.push(s);

  let fallback = null;
  for (const c of candidates) {
    for (const obj of balancedObjects(c)) {
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        if (requireKey === null) return obj;
        if (requireKey in obj) return obj;
        fallback ??= obj;
      }
    }
  }
  return fallback;
}

// Repairs common LLM JSON issues (raw newlines/tabs or unescaped LaTeX backslashes inside string literals).
// Only invoked after strict JSON.parse fails, so already-valid JSON is never altered.
function repairJsonCandidate(raw) {
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (ch === "\n") {
      out += "\\n";
      continue;
    }
    if (ch === "\r") {
      out += "\\r";
      continue;
    }
    if (ch === "\t") {
      out += "\\t";
      continue;
    }
    if (ch === "\\") {
      const next = raw[i + 1];
      if (next === undefined) {
        out += "\\\\";
        continue;
      }
      if (next === '"' || next === "\\" || next === "/") {
        out += ch + next;
        i++;
        continue;
      }
      if (next === "u" && /^[0-9a-fA-F]{4}/.test(raw.slice(i + 2, i + 6))) {
        out += raw.slice(i, i + 6);
        i += 5;
        continue;
      }
      if (next === "n" || next === "r" || next === "t" || next === "b" || next === "f") {
        // Preserve JSON escape unless it starts a common LaTeX macro like \to, \theta, \frac, \beta, \rho
        const after = raw[i + 2] || "";
        const isLatexMacro = (next === "t" || next === "f" || next === "b" || next === "r") && /[a-zA-Z]/.test(after);
        if (isLatexMacro) {
          out += "\\\\" + next;
        } else {
          out += ch + next;
        }
        i++;
        continue;
      }
      // Invalid JSON escape such as \mathbb, \in, \int, \sin -> double the backslash
      out += "\\\\" + next;
      i++;
      continue;
    }
    if (ch.charCodeAt(0) < 0x20) {
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

export function* balancedObjects(s) {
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
          const slice = s.slice(start, i + 1);
          try {
            yield JSON.parse(slice);
          } catch {
            try {
              yield JSON.parse(repairJsonCandidate(slice));
            } catch {
              // not valid JSON even after repair, try the next opening brace
            }
          }
          break;
        }
      }
    }
  }
}
