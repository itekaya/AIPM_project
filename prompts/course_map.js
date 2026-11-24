// Builds the topic map of a course. Bump `version` on any change to text or validate().
import { normalize } from "../lib/search/text.js";

const SYSTEM = `You build the map of a university course from its lectures and exercises. Course material may be in French or English; write in the course's language and keep its terminology and notation.
Produce:
- "topics": 8 to 40 topics that together cover the course, at the granularity a student would revise (e.g. "Théorème de Bayes", not "Probabilités" and not "Exemple 3"). For each: "name"; "summary" (1 to 2 sentences); "lectures": [{"documentId", "pageFrom", "pageTo"}] where it is taught; "prerequisites": names of other topics it builds on (only from your list).
- "exerciseTopics": for every exercise id given, the name of its main topic (from your list).
- "glossary": up to 60 key terms with a one-sentence definition and the topic name.
- "formulas": up to 40 key formulas, each with a short name, LaTeX, and the topic name.
Return one JSON object and nothing else:
{"topics": [{"name": "...", "summary": "...", "lectures": [...], "prerequisites": ["..."]}], "exerciseTopics": {"<exercise id>": "<topic name>"}, "glossary": [{"term": "...", "definition": "...", "topic": "..."}], "formulas": [{"name": "...", "latex": "...", "topic": "..."}]}`;

const str = (v, n = 400) => (typeof v === "string" ? v.trim().slice(0, n) : "");
export const topicKey = (name) => normalize(name);

// input: { courseTitle, lectures: [{ documentId, title, overview, sections: [{ title, pageFrom, pageTo }] }], exercises: [{ id, sourceType, label, topics, type, difficulty }] }
export default {
  id: "course_map",
  version: 1,
  role: "reasoning",
  feature: "consolidate",
  temperature: 0.2,
  maxTokens: 8000,
  requireKey: "topics",
  system: SYSTEM,
  user(input) {
    const lines = [`Course: "${input.courseTitle}"`, "", "Lectures:"];
    for (const l of input.lectures) {
      lines.push(`- documentId: ${l.documentId} | "${l.title}"`, `  Overview: ${l.overview}`);
      for (const s of l.sections) lines.push(`  * ${s.title} [p${s.pageFrom}-${s.pageTo}]`);
    }
    lines.push("", "Exercises:");
    for (const e of input.exercises) lines.push(`${e.id} | ${e.sourceType} | ${e.label} | ${(e.topics || []).join(", ")} | ${e.type || ""} | ${e.difficulty ?? ""}`);
    return lines.join("\n");
  },
  // Returns names-based data: topics (merged, with checked lectures and prerequisites), exerciseTopics, glossary, formulas.
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.topics) || !obj.topics.length) return { ok: false, errors: ['the reply must contain a non-empty "topics" list'] };
    const docIds = new Set(input.lectures.map((l) => l.documentId));
    const byKey = new Map();
    for (const t of obj.topics) {
      const name = str(t?.name, 120);
      if (!name) continue;
      const key = topicKey(name);
      let topic = byKey.get(key);
      if (!topic) {
        topic = { name, summary: str(t.summary, 500), lectures: [], prerequisites: [] };
        byKey.set(key, topic);
      } else if (!topic.summary) topic.summary = str(t.summary, 500);
      for (const l of Array.isArray(t.lectures) ? t.lectures : []) {
        const from = Number(l?.pageFrom);
        const to = Number(l?.pageTo);
        if (docIds.has(l?.documentId) && Number.isInteger(from) && Number.isInteger(to) && from >= 1 && from <= to) {
          topic.lectures.push({ documentId: l.documentId, pageFrom: from, pageTo: to });
        }
      }
      for (const p of Array.isArray(t.prerequisites) ? t.prerequisites : []) if (typeof p === "string") topic.prerequisites.push(p);
    }
    if (!byKey.size) return { ok: false, errors: ["no topic has a name"] };

    // prerequisites: only existing topics, no self reference, no 2-cycles (the later edge is dropped)
    const edges = new Set();
    for (const [key, topic] of byKey) {
      const kept = [];
      for (const p of topic.prerequisites) {
        const pk = topicKey(p);
        if (!byKey.has(pk) || pk === key || edges.has(`${pk}>${key}`) || kept.includes(byKey.get(pk).name)) continue;
        edges.add(`${key}>${pk}`);
        kept.push(byKey.get(pk).name);
      }
      topic.prerequisites = kept;
    }

    const canon = (name) => byKey.get(topicKey(name))?.name ?? null;
    const exerciseTopics = {};
    for (const e of input.exercises) exerciseTopics[e.id] = canon(obj.exerciseTopics?.[e.id]);
    return {
      ok: true,
      value: {
        topics: [...byKey.values()],
        exerciseTopics,
        glossary: (Array.isArray(obj.glossary) ? obj.glossary : [])
          .filter((g) => g && str(g.term) && str(g.definition)).slice(0, 60)
          .map((g) => ({ term: str(g.term, 120), definition: str(g.definition, 500), topic: canon(g.topic) })),
        formulas: (Array.isArray(obj.formulas) ? obj.formulas : [])
          .filter((f) => f && str(f.name) && str(f.latex)).slice(0, 40)
          .map((f) => ({ name: str(f.name, 120), latex: str(f.latex, 500), topic: canon(f.topic) }))
      }
    };
  }
};
