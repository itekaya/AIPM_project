import { latexToPlain } from "./latex.js";

// Tiny safe Markdown -> HTML. Input is escaped first; only the syntax below produces tags.
// Supported: # headings, paragraphs, - * and 1. lists, **bold**, *italic*, `code`, | tables |.
// Math ($...$, $$...$$, \(...\), \[...\]) is typeset with KaTeX when the page loaded it (index.html / review.html),
// otherwise it falls back to readable plain text from latex.js inside <span class="tex">.
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// KaTeX escapes its own output; on any failure (or without KaTeX) the plain-text fallback is escaped here.
export function renderTex(src, display = false) {
  const katex = globalThis.katex;
  if (katex?.renderToString) {
    try {
      return `<span class="tex katex-host${display ? " display" : ""}">${katex.renderToString(src, { throwOnError: false, displayMode: display, output: "html", strict: "ignore" })}</span>`;
    } catch {
      // fall through to plain text
    }
  }
  return `<span class="tex${display ? " display" : ""}">${esc(latexToPlain(src))}</span>`;
}

function inline(text) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  // Math and code are pulled out of the raw text first (KaTeX needs the unescaped source).
  let s = String(text);
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => hold(renderTex(t, true)));
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => hold(renderTex(t, true)));
  s = s.replace(/\$([^$\n]+?)\$/g, (_, t) => hold(renderTex(t, false)));
  s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => hold(renderTex(t, false)));
  s = s.replace(/`([^`\n]+)`/g, (_, t) => hold(`<code>${esc(t)}</code>`));
  s = esc(s);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function renderMarkdown(md) {
  const lines = String(md ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || "")) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    const list = line.match(/^\s*([-*]|\d+\.)\s+/);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|\s*([-*]|\d+\.)\s+|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}
