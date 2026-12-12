// Spatial Desk event bus: the one channel the rail, stage, coach and the whiteboard talk through.
// Linked context = every pane listens to "context" and re-centres itself; nobody imports anybody else.
//
//   bus.on(type, fn)      -> off()      fn(detail, event); listener errors are isolated (logged, never break others)
//   bus.emit(type, detail)              remembers detail as bus.last(type), then dispatches
//   bus.last(type)        -> detail     last value emitted for that type (late-mounting panes read this)
//   bus.once(type, fn)    -> off()
//
// Events (detail shapes):
//   context    { courseId, topicId?, topicName?, weekIndex?, documentId?, page?, source }
//   surface    { name: "canvas" | "atlas" | "reader" | "practice", source? }
//   open-doc   { documentId, page, title? }
//   pin        { imageUrl, documentId, page, width?, height?, title? }    -> lands on the canvas
//   ask        { prompt, ref?: { documentId, page, title? }, send?: true } -> composer (send:false = prefill only)
//   tutor:turn { mode, stage, hintLevel, maxHints, sources, topicId, text, guardrail, language, understanding?, covered?, ts }
//   tutor:busy { busy }
//   focus      { state: "start" | "stop", task?, minutes, endsAt? }
//   desk       { state: "mounted" | "unmounted", courseId, pageId, left, right }  (frame lifecycle + collapse state)

const target = new EventTarget();
const lastByType = new Map();

export const bus = {
  on(type, fn) {
    const listener = (e) => {
      try {
        fn(e.detail, e);
      } catch (err) {
        console.error(`[deskBus] "${type}" listener failed`, err);
      }
    };
    target.addEventListener(type, listener);
    return () => target.removeEventListener(type, listener);
  },
  once(type, fn) {
    const off = bus.on(type, (d, e) => {
      off();
      fn(d, e);
    });
    return off;
  },
  emit(type, detail = {}) {
    if (type === "context" && detail && !detail.courseId) {
      const prev = lastByType.get("context");
      if (prev?.courseId) detail = { ...detail, courseId: prev.courseId };
    }
    lastByType.set(type, detail);
    target.dispatchEvent(new CustomEvent(type, { detail }));
  },
  last(type) {
    return lastByType.get(type);
  },
  // Forget per-course state when the desk switches course (context, turn, focus are course-scoped).
  reset(types = ["context", "tutor:turn", "tutor:busy", "open-doc"]) {
    for (const t of types) lastByType.delete(t);
  }
};

// Handy for QA / devtools stubbing: window.deskBus.emit("tutor:turn", {...}).
if (typeof window !== "undefined") window.deskBus = bus;

export default bus;
