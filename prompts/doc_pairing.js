// Matches exercise files with their solution files. Bump `version` on any change to text or validate().
const SYSTEM = `You match exercise files with the files that contain their solutions, inside one university course. Course material may be in French or English.
You get a list of files with their type, file name, title, and the exercise labels found in them.
Match each file of type "exercises" with at most one file of type "solutions", and each "past_exam" with at most one "past_exam_solutions". Use numbers in names (Série 3 ↔ Corrigé 3, Week 5 ↔ Solutions week 5, Exam 2022 ↔ Exam 2022 solutions), titles and matching exercise labels. Only match when you are fairly sure.
Return one JSON object and nothing else: {"pairs": [{"statementDocId": "...", "solutionDocId": "...", "confidence": 0.0 to 1.0}]}`;

const COMPATIBLE = { exercises: "solutions", past_exam: "past_exam_solutions" };

export default {
  id: "doc_pairing",
  version: 1,
  role: "reasoning",
  feature: "pairing",
  temperature: 0,
  maxTokens: 1500,
  requireKey: "pairs",
  system: SYSTEM,
  // input: { docs: [{ id, type, filename, title, labels: [...] }] }
  user: (input) => JSON.stringify(input.docs.map((d) => ({ ...d, labels: (d.labels || []).slice(0, 30) }))),
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.pairs)) return { ok: false, errors: ['the reply must be {"pairs": [...]}'] };
    const byId = new Map(input.docs.map((d) => [d.id, d]));
    const valid = obj.pairs
      .filter((p) => p && typeof p.statementDocId === "string" && typeof p.solutionDocId === "string")
      .filter((p) => {
        const s = byId.get(p.statementDocId);
        const o = byId.get(p.solutionDocId);
        return s && o && COMPATIBLE[s.type] === o.type;
      })
      .map((p) => ({ statementDocId: p.statementDocId, solutionDocId: p.solutionDocId, confidence: Number(p.confidence) }))
      .filter((p) => p.confidence >= 0.5)
      .sort((a, b) => b.confidence - a.confidence);
    // each document is used at most once; the most confident pair wins
    const usedS = new Set();
    const usedO = new Set();
    const pairs = [];
    for (const p of valid) {
      if (usedS.has(p.statementDocId) || usedO.has(p.solutionDocId)) continue;
      usedS.add(p.statementDocId);
      usedO.add(p.solutionDocId);
      pairs.push(p);
    }
    return { ok: true, value: { pairs } };
  }
};
