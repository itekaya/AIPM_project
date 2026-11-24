// Exam generation quality on your own course: generates n exams through the real job runner and reports verification, cost,
// topic coverage and totals.
// Usage: node eval/exams.js --course <courseId> [--n 3] [--preset full|topic|quiz] [--data <dir>]
import { openDeps, arg, printTable, saveResults } from "./lib.js";
import * as repo from "../lib/exams/repo.js";
import { getCourseMap } from "../lib/knowledge/courseMap.js";
import { usageSummary } from "../lib/llm.js";

const courseId = arg("--course");
const n = Number(arg("--n", 3));
const preset = arg("--preset", "full");
if (!courseId) {
  console.error("Usage: node eval/exams.js --course <courseId> [--n 3] [--preset full|topic|quiz] [--data <dir>]");
  process.exit(1);
}

const { storage, runner, config } = openDeps();
const { db } = storage;
const map = getCourseMap(db, courseId)?.map;
if (!map) {
  console.error("This course has no course map yet. Upload material and wait for consolidation first.");
  process.exit(1);
}
const topicId = preset === "topic" ? map.topics[0]?.id : null;
const since = Date.now();

const exams = [];
for (let i = 0; i < n; i++) {
  const exam = repo.createExam(db, { courseId, title: "…", preset, options: { topicId, difficulty: "exam", minutes: null } });
  const jobId = runner.enqueue("exam_generate", { courseId, payload: { examId: exam.id, dedupeKey: exam.id } });
  repo.updateExam(db, exam.id, { jobId });
  exams.push(exam.id);
}
console.log(`Generating ${n} ${preset} exam(s)... this makes many model calls.`);
await runner.drain();

const totalWeight = map.topics.reduce((a, t) => a + (t.weight || 0), 0) || 1;
const rows = [];
const counts = new Map();
let planned = 0, kept = 0, minutes = 0, points = 0;
const verification = {};
for (const id of exams) {
  const e = repo.getExam(db, id, { withSolutions: true });
  planned += e.slots.length;
  kept += e.questions.length;
  minutes += e.minutes || 0;
  points += e.totalPoints || 0;
  for (const q of e.questions) {
    counts.set(q.topicId, (counts.get(q.topicId) || 0) + 1);
    const v = q.verification?.status || "unknown";
    verification[v] = (verification[v] || 0) + 1;
  }
  rows.push([e.title, e.status, `${e.questions.length}/${e.slots.length}`, `${e.totalPoints ?? "-"} pts`, `${e.minutes ?? "-"} min`, (e.notes || []).length]);
}
printTable(["exam", "status", "kept/planned", "points", "minutes", "dropped"], rows);

const total = [...counts.values()].reduce((a, b) => a + b, 0) || 1;
const tv = 0.5 * map.topics.reduce((a, t) => a + Math.abs((counts.get(t.id) || 0) / total - (t.weight || 0) / totalWeight), 0);
const calls = usageSummary(storage, { since, courseId }).filter((r) => r.feature.startsWith("exam"));
const callCount = calls.reduce((a, r) => a + r.calls, 0);
const tokens = calls.reduce((a, r) => a + r.promptTokens + r.completionTokens, 0);
console.log(`\nQuestions kept: ${kept}/${planned} (${planned ? Math.round((kept / planned) * 100) : 0}%)   verification: ${JSON.stringify(verification)}`);
console.log(`Topic distribution vs map weights, total variation distance: ${tv.toFixed(2)} (0 = identical)`);
console.log(`Model calls: ${callCount} (${kept ? (callCount / kept).toFixed(1) : "n/a"} per kept question), tokens: ${tokens.toLocaleString("en-US")}`);
console.log(`Average per exam: ${(minutes / n).toFixed(0)} min, ${(points / n).toFixed(0)} points (compare with the exam profile)`);
console.log("\nChecklist to fill in by hand on each exam (open it in the app with solutions shown):");
for (const item of [
  "The statement is clear and has one meaning.",
  "The solution is correct (spot-check 3 questions yourself).",
  "The style matches your past exams (length, tone, formatting).",
  "No question copies an existing exercise.",
  "Points and time are plausible for the difficulty.",
  "The topics covered are the ones you expect from the course."
]) console.log(`  [ ] ${item}`);

console.log(`\nSaved ${saveResults("exams", { n, preset, planned, kept, verification, tv, callCount, tokens, exams })}`);
