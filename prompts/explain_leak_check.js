// Checks that the classmate's message does not give away hidden facts. Bump `version` on any change to text or validate().
const SYSTEM = `You check whether a message gives away facts that a student is supposed to discover by themselves. A message leaks if it states, strongly hints at, or confirms any of the hidden facts (in any language or wording, including in a diagram's labels). Asking a question about the topic is not a leak; repeating something the student already said is not a leak.
Return one JSON object and nothing else: {"leaks": true or false, "what": "which hidden fact leaked, or \\"\\""}`;

// input: { hidden: [string], said: [string], text: string, labels: [string] }
export default {
  id: "explain_leak_check",
  version: 1,
  role: "fast",
  feature: "explain",
  temperature: 0,
  maxTokens: 300,
  requireKey: "leaks",
  system: SYSTEM,
  user: (input) => [
    "Hidden facts:", ...input.hidden.map((h) => `- ${h}`),
    "What the student already said:", ...input.said.map((t) => `- ${t}`),
    "Message to check:", input.text, ...(input.labels.length ? [`Diagram labels: ${input.labels.join(", ")}`] : [])
  ].join("\n"),
  validate(obj) {
    if (!obj || typeof obj.leaks !== "boolean") return { ok: false, errors: ['"leaks" must be true or false'] };
    return { ok: true, value: { leaks: obj.leaks, what: typeof obj.what === "string" ? obj.what.slice(0, 300) : "" } };
  }
};
