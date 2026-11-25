// In-memory ring buffer of backend events for the Debug tab. It wraps a logger: everything the server logs still
// goes to the console, and is also kept here as {id, at, level, scope, text}. Lost on restart, by design.

function toText(arg) {
  if (arg instanceof Error) return arg.message || String(arg);
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function createDebugLog({ base = console, max = 2000, now = () => Date.now() } = {}) {
  const events = [];
  let nextId = 1;

  function push(level, args) {
    const text = args.map(toText).join(" ");
    const m = text.match(/^\[([\w-]+)\]\s*/);
    const event = { id: nextId++, at: now(), level, scope: m ? m[1] : "app", text: m ? text.slice(m[0].length) : text };
    events.push(event);
    if (events.length > max) events.splice(0, events.length - max);
    return event;
  }

  // A base logger with an event() method (the pretty terminal logger) gets the parsed event; any other gets the raw call.
  const out = (level, method, args) => {
    const event = push(level, args);
    if (base.event) base.event(event, args);
    else (base[method] || base.log)?.call(base, ...args);
  };

  const logger = {
    log: (...args) => out("info", "log", args),
    warn: (...args) => out("warn", "warn", args),
    error: (...args) => out("error", "error", args)
  };

  return {
    logger,
    // Events newer than `after` (oldest first), at most `limit`.
    since(after = 0, limit = 500) {
      const out = events.filter((e) => e.id > after);
      return out.length > limit ? out.slice(out.length - limit) : out;
    },
    clear() {
      events.length = 0;
    },
    get lastId() {
      return nextId - 1;
    }
  };
}
