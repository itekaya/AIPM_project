// Job handler "pair_exercises": splits exercise documents into exercises (from the per-page notes)
// and pairs exercise sheets with their solution files. The segment stage uses no model.
import * as docs from "../documents.js";
import { normalizeLabel } from "./labels.js";
import { EXERCISE_TYPES, STATEMENT_TYPES, SOLUTION_TYPES } from "./detect.js";
import docPairing from "../../prompts/doc_pairing.js";

// Groups the exercise parts found in page notes by (role, normalized label), in first-seen order.
// A part with an empty label continues the previous exercise of the same role.
export function segmentNotes(notes) {
  const groups = new Map();
  const last = {};
  for (const note of notes) {
    for (const part of note.exerciseParts || []) {
      let g;
      if (!part.label && last[part.role]) {
        g = last[part.role];
      } else {
        const key = part.label ? normalizeLabel(part.label).key : "ex ?unlabeled";
        const id = `${part.role}|${key}`;
        g = groups.get(id);
        if (!g) {
          g = { role: part.role, key, label: part.label || "Exercise", parts: [], pages: [] };
          groups.set(id, g);
        }
      }
      g.parts.push(part.textMd);
      if (!g.pages.includes(note.page)) g.pages.push(note.page);
      last[part.role] = g;
    }
  }
  return [...groups.values()].map((g) => ({ role: g.role, key: g.key, label: g.label, textMd: g.parts.join("\n\n").trim(), pages: g.pages }));
}

export function createPairHandler({ getRunner } = {}) {
  const readyDocs = (db, courseId) =>
    db.prepare(`SELECT id, type FROM documents WHERE course_id = ? AND status = 'ready' AND type IN (${EXERCISE_TYPES.map(() => "?").join(",")}) ORDER BY created_at, id`)
      .all(courseId, ...EXERCISE_TYPES);

  function segment(ctx, task) {
    const { db } = ctx.storage;
    const doc = docs.getDocument(db, task.input.docId);
    if (!doc) return { skipped: true };
    const groups = segmentNotes(docs.getSlideNotes(db, doc.id));
    const statements = groups.filter((g) => g.role === "statement");
    const solutions = groups.filter((g) => g.role === "solution");

    if (STATEMENT_TYPES.includes(doc.type) || doc.type === "exercises_with_solutions") {
      const both = doc.type === "exercises_with_solutions";
      const rows = statements.map((s, i) => {
        const sol = both ? solutions.find((g) => g.key === s.key) : null;
        return {
          sourceType: doc.type, label: s.label, labelKey: s.key, position: i, statementMd: s.textMd, pages: s.pages,
          ...(sol ? { solutionMd: sol.textMd, solutionDocumentId: doc.id, solutionPages: sol.pages, pairMethod: "same_doc" } : {})
        };
      });
      docs.replaceExercises(db, doc.courseId, doc.id, rows);
      return { docId: doc.id, exercises: rows.length };
    }
    // Solution documents only keep their groups in the task result.
    docs.replaceExercises(db, doc.courseId, doc.id, []);
    return { docId: doc.id, groups: solutions.length ? solutions : groups };
  }

  async function pair(ctx) {
    const { db } = ctx.storage;
    const courseId = ctx.job.course_id;
    const results = db.prepare("SELECT result FROM tasks WHERE job_id = ? AND stage = 'segment' AND status = 'done'").all(ctx.job.id)
      .map((r) => { try { return JSON.parse(r.result); } catch { return null; } }).filter(Boolean);
    const groupsByDoc = new Map(results.filter((r) => r.groups).map((r) => [r.docId, r.groups]));

    const all = readyDocs(db, courseId).map((r) => docs.getDocument(db, r.id));
    const statementDocs = all.filter((d) => STATEMENT_TYPES.includes(d.type));
    const solutionDocs = all.filter((d) => SOLUTION_TYPES.includes(d.type));
    if (!statementDocs.length || !solutionDocs.length) return { pairs: 0, skipped: true };

    const input = {
      docs: [
        ...statementDocs.map((d) => ({ id: d.id, type: d.type, filename: d.filename, title: d.title, labels: docs.listExercisesOfDocument(db, d.id).map((e) => e.label) })),
        ...solutionDocs.map((d) => ({ id: d.id, type: d.type, filename: d.filename, title: d.title, labels: (groupsByDoc.get(d.id) || []).map((g) => g.label) }))
      ]
    };
    const { value } = await ctx.llm.callJson(docPairing, input, { courseId });

    let paired = 0;
    for (const p of value.pairs) {
      const exercises = docs.listExercisesOfDocument(db, p.statementDocId);
      const groups = groupsByDoc.get(p.solutionDocId) || [];
      if (!exercises.length || !groups.length) continue;
      const solDoc = docs.getDocument(db, p.solutionDocId);
      const byKey = new Map(groups.map((g) => [g.key, g]));
      const matches = exercises.map((e) => [e, byKey.get(e.labelKey)]);
      let method = "label";
      let pairs = matches.filter(([, g]) => g);
      if (!pairs.length && exercises.length === groups.length) {
        method = "order";
        pairs = exercises.map((e, i) => [e, groups[i]]);
      }
      for (const [e, g] of pairs) {
        docs.setExercisePairing(db, e.id, { solutionMd: g.textMd, solutionDocumentId: solDoc?.id ?? p.solutionDocId, solutionPages: g.pages, pairMethod: method });
        paired++;
      }
    }
    return { pairs: value.pairs.length, paired };
  }

  return {
    group: "knowledge",
    role: "reasoning",
    stages: ["segment", "pair"],
    plan(ctx, stage) {
      const { db } = ctx.storage;
      if (stage === "segment") return readyDocs(db, ctx.job.course_id).map((d) => ({ key: `segment:${d.id}`, input: { docId: d.id } }));
      if (stage === "pair") return [{ key: "pair" }];
      return [];
    },
    run(ctx, task) {
      return task.stage === "segment" ? segment(ctx, task) : pair(ctx);
    },
    finish(ctx) {
      const { db } = ctx.storage;
      // knowledge layers (lecture notes, course map, chunks) are rebuilt from what is now known
      getRunner?.().enqueue("consolidate_course", { courseId: ctx.job.course_id, payload: { dedupeKey: "consolidate" } });
      return { exercises: docs.listExercises(db, ctx.job.course_id).length };
    }
  };
}
