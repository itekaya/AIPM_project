// Job handler "cards_generate": cards per course topic, plus cards from the student's mistakes. Group "cards".
import { getCourseMap } from "./knowledge/courseMap.js";
import { retrieve } from "./search/retrieve.js";
import { tokenize, normalize } from "./search/text.js";
import { getCourse } from "./courses.js";
import { createCards, listCards, detectLanguage } from "./cards.js";
import { latexToPlain } from "../public/latex.js";
import generatePrompt from "../prompts/cards_generate.js";
import mistakesPrompt from "../prompts/cards_from_mistakes.js";

const SIXTY_DAYS = 60 * 86400000;
const nameKey = (n) => tokenize(n).join(" ") || normalize(n);

const parse = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};

// Mistakes of graded attempts of the last 60 days, with the question excerpt and topic.
export function collectMistakes(db, courseId, now = Date.now()) {
  const rows = db.prepare(`SELECT a.mistakes, q.statement_md, q.topic_name FROM attempt_answers a
    JOIN exam_attempts t ON t.id = a.attempt_id LEFT JOIN exam_questions q ON q.id = a.question_id
    WHERE t.course_id = ? AND t.status = 'graded' AND t.graded_at >= ? AND a.status = 'graded' ORDER BY t.graded_at DESC`).all(courseId, now - SIXTY_DAYS);
  const out = [];
  for (const r of rows) {
    for (const m of parse(r.mistakes, [])) {
      if (m?.description) out.push({ description: m.description, topic: m.topic || r.topic_name || "", question: latexToPlain(String(r.statement_md || "")).slice(0, 600) });
    }
  }
  return out.slice(0, 40);
}

// The "what was missing or wrong" part of finished explain summaries.
export function collectGaps(db, courseId) {
  const rows = db.prepare("SELECT topic_text, summary FROM explain_sessions WHERE course_id = ? AND status = 'finished' AND summary IS NOT NULL ORDER BY updated_at DESC LIMIT 10").all(courseId);
  const out = [];
  for (const r of rows) {
    const m = /(?:what was missing or wrong|ce qui manquait|ce qui manque)[^\n]*\n?([\s\S]*?)(?:\n\s*\n|what to review|à revoir|$)/i.exec(r.summary);
    const part = m?.[1]?.trim();
    if (part) out.push(`${r.topic_text}: ${part.slice(0, 600)}`);
  }
  return out;
}

export function createCardsHandler({ config }) {
  const perTopic = () => config.cards?.perTopic ?? 8;
  const mapOf = (ctx) => getCourseMap(ctx.storage.db, ctx.job.course_id)?.map;

  return {
    group: "cards",
    role: "reasoning",
    stages: ["topics", "mistakes"],

    plan(ctx, stage) {
      const p = ctx.payload || {};
      if (stage === "topics") {
        if (p.fromMistakes && !p.topicIds) return [];
        const topics = mapOf(ctx)?.topics || [];
        return topics.filter((t) => !p.topicIds || p.topicIds.includes(t.id)).map((t) => ({ key: `topic:${t.id}`, input: { topicId: t.id } }));
      }
      return p.fromMistakes ? [{ key: "mistakes" }] : [];
    },

    async run(ctx, task) {
      const { db } = ctx.storage;
      const courseId = ctx.job.course_id;
      const deps = { storage: ctx.storage, llm: ctx.llm, pool: ctx.pool, logger: ctx.logger, config };
      const course = getCourse(db, courseId);

      if (task.stage === "topics") {
        const map = mapOf(ctx);
        const topic = map?.topics.find((t) => t.id === task.input.topicId);
        if (!topic) return { skipped: true };
        const found = await retrieve(deps, courseId, { query: `${topic.name} ${topic.summary || ""}`, levels: ["lecture"], topicIds: [topic.id], k: 5 });
        const glossary = (map.glossary || []).filter((g) => g.topicId === topic.id).slice(0, 15);
        const formulas = (map.formulas || []).filter((f) => f.topicId === topic.id).slice(0, 10);
        const existing = listCards(db, courseId, { topicId: topic.id }).map((c) => c.front);
        const material = found.map((f) => f.text.slice(0, 1500));
        const { value } = await ctx.llm.callJson(generatePrompt, {
          n: perTopic(), topic: topic.name, summary: topic.summary || "", glossary, formulas, material, existing
        }, { courseId });
        const language = course?.language && course.language !== "auto" ? course.language : detectLanguage(`${topic.name} ${topic.summary || ""} ${material.join(" ")}`);
        const made = createCards(db, value.cards.map((c) => ({
          courseId, topicId: topic.id, topicName: topic.name, front: c.front, back: c.back, kind: c.kind, language, origin: "course",
          source: { ...(topic.slideRefs?.[0] ? { documentId: topic.slideRefs[0].documentId, page: topic.slideRefs[0].pageFrom ?? topic.slideRefs[0].page } : {}), ...(c.spoken ? { spoken: c.spoken } : {}) }
        })));
        return { created: made.length };
      }

      const mistakes = collectMistakes(db, courseId);
      const gaps = collectGaps(db, courseId);
      if (!mistakes.length && !gaps.length) return { created: 0, note: "no mistakes yet" };
      const existing = listCards(db, courseId).filter((c) => c.origin === "mistake").map((c) => c.front);
      const { value } = await ctx.llm.callJson(mistakesPrompt, { mistakes, gaps, existing }, { courseId });
      const topics = mapOf(ctx)?.topics || [];
      const byName = new Map(topics.map((t) => [nameKey(t.name), t]));
      const language = course?.language && course.language !== "auto" ? course.language : detectLanguage(value.cards.map((c) => c.front).join(" "));
      const made = createCards(db, value.cards.map((c) => {
        const t = byName.get(nameKey(c.topic));
        return {
          courseId, topicId: t?.id || null, topicName: t?.name || c.topic, front: c.front, back: c.back, kind: "mistake", language, origin: "mistake",
          source: c.spoken ? { spoken: c.spoken } : {}
        };
      }));
      return { created: made.length };
    },

    finish(ctx) {
      const { db } = ctx.storage;
      const n = db.prepare("SELECT COUNT(*) AS n FROM cards WHERE course_id = ?").get(ctx.job.course_id).n;
      return { cards: n };
    }
  };
}
