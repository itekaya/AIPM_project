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
