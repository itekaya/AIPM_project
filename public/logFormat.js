// Turns one backend log event {level, scope, text} into a readable line: an icon, a tone (colour), colored segments
// and whether a blank line should separate it from the previous block. Pure, so the real terminal (lib/pretty.js)
// and the Debug panel (public/debugTab.js) show the same thing.
//
// Returns { icon, tone, gap, segments: [{ text, tone? }] }.
// Tones: ok (green), bad (red), warn (amber), run (blue), model (purple), dim (grey), info (default), method, strong.

export const SCOPE_TONES = { http: "dim", llm: "model", jobs: "run", keys: "warn", tutor: "ok", explain: "ok", review: "ok", search: "run", exams: "run", grounding: "run" };

const seg = (text, tone) => (tone ? { text, tone } : { text });

function statusTone(code) {
  return code >= 500 ? "bad" : code >= 400 ? "warn" : code >= 300 ? "info" : "ok";
}

export function classify({ level = "info", scope = "app", text = "" } = {}) {
  const bad = level === "error";
  const warn = level === "warn";
  const base = { icon: bad ? "✖" : warn ? "▲" : "•", tone: bad ? "bad" : warn ? "warn" : "info", gap: false, segments: [seg(text)] };

  if (scope === "http") {
    const m = text.match(/^(\w+) (\S+) -> (\d+) \((\d+) ms\)$/);
    if (!m) return base;
    const code = Number(m[3]);
    return {
      icon: code >= 400 ? "✖" : "→", tone: statusTone(code), gap: false,
      segments: [seg(m[1].padEnd(6), "method"), seg(`${m[2]}  `), seg(m[3], statusTone(code)), seg(`  ${m[4]} ms`, "dim")]
    };
  }

  if (scope === "llm") {
    if (/answered from the cache/.test(text)) return { icon: "⚡", tone: "info", gap: false, segments: [seg(text.replace(/: answered from the cache$/, ""), "dim"), seg("  from the cache", "ok")] };
    const failed = text.match(/^(.*?) FAILED after (.*?): (.*)$/s);
    if (failed) return { icon: "✖", tone: "bad", gap: false, segments: [seg(failed[1], "strong"), seg(`  FAILED after ${failed[2]}`, "bad"), seg(`\n    ${failed[3]}`, "bad")] };
    const ok = text.match(/^(.*?): (.*)$/s);
    if (ok) return { icon: "◆", tone: "model", gap: false, segments: [seg(ok[1], "strong"), seg(`  ${ok[2]}`, "model")] };
    return { ...base, icon: "◆", tone: "model" };
  }

  if (scope === "jobs") {
    let m;
    if (/^queued /.test(text)) return { icon: "+", tone: "run", gap: true, segments: [seg("QUEUED ", "run"), seg(text.replace(/^queued /, ""), "strong")] };
    if ((m = text.match(/^(.*) started$/))) return { icon: "▶", tone: "run", gap: false, segments: [seg("STARTED ", "run"), seg(m[1], "strong")] };
    if ((m = text.match(/^(.*) stage "(\w+)": (.*)$/))) return { icon: "↳", tone: "info", gap: false, segments: [seg(m[1], "dim"), seg(`  stage ${m[2]}`, "strong"), seg(`  ${m[3]}`, "dim")] };
    if (/^task start/.test(text)) return { icon: "▸", tone: "dim", gap: false, segments: [seg(text.replace(/^task start: /, "start  "), "dim")] };
    if (/^task done/.test(text)) return { icon: "✓", tone: "ok", gap: false, segments: [seg(text.replace(/^task done: /, "done   "), "ok")] };
    if (/^task error/.test(text)) return { icon: "✖", tone: "bad", gap: false, segments: [seg(text.replace(/^task error: /, "error  "), "bad")] };
    if (/waiting for rate limit/.test(text)) return { icon: "⏸", tone: "warn", gap: false, segments: [seg(text, "warn")] };
    if (/ failed: /.test(text) || (bad && / failed/.test(text))) return { icon: "✖", tone: "bad", gap: true, segments: [seg("FAILED ", "bad"), seg(text, "bad")] };
    if ((m = text.match(/^(.*?) done(.*)$/s))) {
      const issues = /FAILED/.test(m[2]);
      return { icon: issues ? "!" : "✔", tone: issues ? "warn" : "ok", gap: false, segments: [seg(issues ? "FINISHED WITH PROBLEMS " : "FINISHED ", issues ? "warn" : "ok"), seg(m[1], "strong"), seg(m[2], "dim")] };
    }
    return base;
  }

  if (scope === "keys") return { icon: "●", tone: warn || bad ? "warn" : "info", gap: false, segments: [seg(text, "warn")] };
  if (scope === "tutor") return { icon: bad ? "✖" : "✎", tone: bad ? "bad" : "ok", gap: false, segments: [seg(text, bad ? "bad" : undefined)] };
  return base;
}
