// Readable terminal output for the server: colored, aligned log lines (one per backend event) and a startup banner.
// Colors are used only on a real terminal (and never with NO_COLOR); piped output stays plain text.
import { classify, SCOPE_TONES } from "../public/logFormat.js";

const ANSI = { reset: 0, bold: 1, dim: 2, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, gray: 90 };
const TONE_COLORS = { ok: "green", bad: "red", warn: "yellow", run: "blue", model: "magenta", dim: "gray", method: "cyan", info: null, strong: "bold" };

export function colorEnabled(stream = process.stdout, env = process.env) {
  if (env.NO_COLOR) return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== "0") return true;
  return Boolean(stream?.isTTY);
}

export function makePaint(enabled) {
  const paint = (code, text) => (enabled ? `\u001b[${ANSI[code]}m${text}\u001b[0m` : String(text));
  const tone = (t, text) => (TONE_COLORS[t] ? paint(TONE_COLORS[t], text) : String(text));
  return { paint, tone };
}

const pad2 = (n) => String(n).padStart(2, "0");
const clock = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};
const SCOPE_WIDTH = 8;

// One event -> the text to print (may start with a blank line when the event starts a new block).
export function formatEvent(event, { color = false } = {}) {
  const { paint, tone } = makePaint(color);
  const c = classify(event);
  const scopeTone = event.level === "error" ? "bad" : SCOPE_TONES[event.scope] || "info";
  const badge = tone(scopeTone, event.scope.toUpperCase().slice(0, SCOPE_WIDTH).padEnd(SCOPE_WIDTH));
  const indent = " ".repeat(2 + 8 + 2 + SCOPE_WIDTH + 2 + 2);   // continuation lines line up under the message
  const body = c.segments.map((s) => tone(s.tone, s.text)).join("").replace(/\n/g, `\n${indent}`);
  const line = `  ${paint("gray", clock(event.at))}  ${badge}  ${tone(c.tone, c.icon)} ${body}`;
  return c.gap ? `\n${line}` : line;
}

// A logger.log/warn/error compatible object that prints formatted events. `event(e, args)` is called by the debug log.
export function createTerminalLogger({ stream = process.stdout, errStream = process.stderr, color = colorEnabled(stream) } = {}) {
  const print = (event, args) => {
    // Polling GETs that succeed are noise in a terminal (they stay visible in the Debug panel).
    if (event.scope === "http" && /^GET /.test(event.text) && /-> [23]\d\d /.test(event.text)) return;
    let out = formatEvent(event, { color });
    if (event.level === "error") {
      const err = args.find((a) => a instanceof Error && a.stack);
      if (err) out += `\n${err.stack.split("\n").slice(1, 6).map((l) => `${" ".repeat(14)}${makePaint(color).paint("gray", l.trim())}`).join("\n")}`;
    }
    (event.level === "error" ? errStream : stream).write(`${out}\n`);
  };
  const raw = (level) => (...args) => print({ at: Date.now(), level, scope: "app", text: args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ") }, args);
  return { event: print, log: raw("info"), warn: raw("warn"), error: raw("error") };
}

// ---------- startup banner and one-off messages ----------

export function bannerLines({ url, dataDir, found, keysFromProcess, accessCodeOn, status, hosted = false }, { color = false } = {}) {
  const { paint, tone } = makePaint(color);
  const out = [];
  const title = "  Tutor canvas  ";
  const w = title.length;
  out.push("", paint("cyan", `  ╭${"─".repeat(w)}╮`), `  ${paint("cyan", "│")}${paint("bold", title)}${paint("cyan", "│")}`, paint("cyan", `  ╰${"─".repeat(w)}╯`), "");

  const row = (label, value) => `  ${paint("gray", label.padEnd(10))}${value}`;
  out.push(row("Open", paint("bold", paint("cyan", url))));
  out.push(row("Data", dataDir));
  out.push(row("Access", accessCodeOn ? tone("warn", "code required (ACCESS_CODE)") : tone("dim", "open (no access code)")));
  if (hosted) out.push(row("Mode", "hosted (listening on all interfaces)"));
  if (!found && !keysFromProcess) out.push(row("Config", tone("bad", "no .env file: copy .env.example to .env and add keys")));
  if (!found && keysFromProcess) out.push(row("Config", "API keys from environment variables"));

  // Keys grouped by provider.
  out.push("", `  ${paint("bold", `API keys (${status.keys.length})`)}`);
  if (!status.keys.length) out.push(`    ${tone("bad", "none loaded")}`);
  const byProvider = new Map();
  for (const k of status.keys) {
    if (!byProvider.has(k.providerLabel)) byProvider.set(k.providerLabel, []);
    byProvider.get(k.providerLabel).push(k);
  }
  for (const [provider, keys] of byProvider) {
    out.push("", `    ${paint("bold", provider)}  ${tone("dim", `${keys.length} key${keys.length === 1 ? "" : "s"}`)}`);
    for (const k of keys) {
      const ok = k.state !== "not configured";
      out.push(`      ${tone(ok ? "ok" : "bad", "●")} key ${k.number}   ${k.model ? tone("model", k.model) : tone("bad", "no model set in config.js")}`);
    }
  }

  const roles = Object.entries(status.roles || {}).filter(([, list]) => list.length);
  if (roles.length) {
    out.push("", `  ${paint("bold", "Models by role")}`);
    const width = Math.max(...roles.map(([r]) => r.length));
    for (const [role, list] of roles) out.push(`    ${role.padEnd(width)}  ${tone("dim", "→")} ${[...new Set(list)].join(tone("dim", "  then  "))}`);
  }

  if (status.notices.length) {
    out.push("", `  ${tone("warn", "Notes")}`);
    for (const n of status.notices) out.push(`    ${tone("warn", "▲")} ${n}`);
  }
  out.push("", `  ${tone("dim", "Live activity: the Debug button in the app (top right). Press Ctrl+C to stop.")}`, "");
  return out;
}

// A one-line message in the same style as log lines (used by main() outside the request flow).
export function notice(level, text, { color = colorEnabled(), stream = level === "error" ? process.stderr : process.stdout } = {}) {
  stream.write(`${formatEvent({ at: Date.now(), level, scope: "server", text }, { color })}\n`);
}
