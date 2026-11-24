// Job handler "consolidate_course": lecture notes -> exercise knowledge -> course map -> chunks -> embeddings.
// Every stage skips work whose input hash did not change, so re-running after one new upload is cheap.
import * as docs from "../documents.js";
import { buildLectureNotes, getLectureNotes, lectureSourceHash } from "./lectures.js";
import { buildExerciseKnowledge, pendingExercises, BATCH } from "./exerciseKnowledge.js";
import { buildCourseMap } from "./courseMap.js";
import { rebuildChunks, chunkIdsNeedingEmbedding } from "./chunks.js";
import { currentEmbedModel, invalidateCourse } from "../search/retrieve.js";
import { pack, normalizeVec } from "../search/vectors.js";

const EMBED_BATCH = 64;

export function createConsolidateHandler() {
  const courseId = (ctx) => ctx.job.course_id;

  function lectureDocs(db, id) {
    return docs.listDocuments(db, id).filter((d) => d.status === "ready" && (d.type === "slides" || d.type === "notes"));
  }

  return {
    group: "knowledge",
    role: "reasoning",
    stages: ["lectures", "exercises", "map", "chunks", "embed"],

    plan(ctx, stage) {
      const { db } = ctx.storage;
      const id = courseId(ctx);
      if (stage === "lectures") {
        return lectureDocs(db, id)
          .filter((d) => {
            const notes = docs.getSlideNotes(db, d.id);
            const have = getLectureNotes(db, d.id);
            return notes.length && !(have && have.sourceHash === lectureSourceHash(notes));
          })
          .map((d) => ({ key: `lecture:${d.id}`, input: { documentId: d.id } }));
      }
      if (stage === "exercises") {
        const ids = pendingExercises(db, id).map((e) => e.id);
        const tasks = [];
        for (let i = 0; i < ids.length; i += BATCH) tasks.push({ key: `exercises:${ids[i]}`, input: { ids: ids.slice(i, i + BATCH) } });
        return tasks;
      }
      if (stage === "map") return [{ key: "map" }];
      if (stage === "chunks") return [{ key: "chunks" }];
      if (stage === "embed") {
        const model = currentEmbedModel(ctx.pool);
        if (!model) return [];
        const ids = chunkIdsNeedingEmbedding(db, id, model);
        const tasks = [];
        for (let i = 0; i < ids.length; i += EMBED_BATCH) tasks.push({ key: `embed:${ids[i]}`, input: { ids: ids.slice(i, i + EMBED_BATCH) } });
        return tasks;
      }
      return [];
    },

    async run(ctx, task) {
      const { db } = ctx.storage;
      const id = courseId(ctx);
      switch (task.stage) {
        case "lectures": return buildLectureNotes(ctx, task.input.documentId);
        case "exercises": return buildExerciseKnowledge(ctx, task.input.ids);
        case "map": return buildCourseMap(ctx, id);
        case "chunks": {
          const r = rebuildChunks(db, id, { embedModel: currentEmbedModel(ctx.pool) });
          return { upserted: r.upserted, deleted: r.deleted, needEmbedding: r.needEmbedding.length };
        }
        case "embed": {
          const rows = task.input.ids.map((cid) => db.prepare("SELECT id, text FROM chunks WHERE id = ?").get(cid)).filter(Boolean);
          if (!rows.length) return { embedded: 0 };
          const { vectors, model } = await ctx.llm.embed(rows.map((r) => r.text), { feature: "embed", courseId: id });
          const set = db.prepare("UPDATE chunks SET embedding = ?, embed_model = ?, updated_at = ? WHERE id = ?");
          db.transaction(() => rows.forEach((r, i) => set.run(pack(normalizeVec(vectors[i])), model, Date.now(), r.id)))();
          return { embedded: rows.length };
        }
        default: return null;
      }
    },

    finish(ctx) {
      const id = courseId(ctx);
      invalidateCourse(id);
      const { db } = ctx.storage;
      return { chunks: db.prepare("SELECT COUNT(*) AS c FROM chunks WHERE course_id = ?").get(id).c };
    }
  };
}
