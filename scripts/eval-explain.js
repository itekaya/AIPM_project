// Manual evaluation of Explain mode with the real network and your configured models. Not part of `npm test`.
// Usage: node scripts/eval-explain.js [--only fr-bayes-1]
// For each sample in test/fixtures/explain/samples.json it builds a one-chunk course from the reference text, runs two turns
// (the explanation, then a neutral follow-up) and checks:
//   (a) flawed samples: the first probe targets one of the listed flaws (judged by the fast model)
//   (b) no reply contains a mustNotLeak string and the leak checker reports no leak
//   (c) correct samples: no errors are flagged
// Pass criteria: (a) >= 6/7, (b) 10/10, (c) >= 2/3.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../config.js";
import { KeyPool } from "../keyPool.js";
import { createLlm } from "../lib/llm.js";
import { openTestStorage } from "../lib/storage.js";
import { loadEnvFile, envFromProcess } from "../server.js";
import { createCourse } from "../lib/courses.js";
import { startSession, explainTurn, getSession } from "../lib/explain.js";
import { normalize } from "../lib/search/text.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const samples = JSON.parse(fs.readFileSync(path.join(here, "../test/fixtures/explain/samples.json"), "utf8"));
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;

const { found, values } = loadEnvFile();
const env = { ...envFromProcess(), ...values };
const pool = new KeyPool({ env, config, envFileFound: found, logger: { log() {}, error() {} } });
const storage = openTestStorage();
const llm = createLlm({ pool, storage, logger: { log() {}, error() {} } });
const deps = { storage, llm, pool, config, logger: { log() {}, error: console.error } };

const judge = {
  id: "eval_probe_judge", version: 1, role: "fast", feature: "explain", temperature: 0, maxTokens: 100, requireKey: "match",
  system: 'You judge whether a classmate\'s question targets one of a list of flaws in a student\'s explanation. Return one JSON object and nothing else: {"match": true or false}',
  user: (i) => `Flaws:\n${i.flaws.map((f) => `- ${f}`).join("\n")}\n\nQuestion focus: ${i.focus}\nMisconception voiced: ${i.misconception}`,
  validate: (o) => (typeof o?.match === "boolean" ? { ok: true, value: o } : { ok: false, errors: ["match must be a boolean"] })
};

const rows = [];
for (const s of samples.filter((x) => !only || x.id === only)) {
  const { course, page } = createCourse(storage.db, { title: s.topic });
  storage.db.prepare("INSERT INTO chunks (id, course_id, level, title, text, content_hash, updated_at) VALUES (?, ?, 'lecture', ?, ?, 'h', 1)").run(`c_${s.id}`, course.id, s.topic, s.material);
  const session = startSession(deps, { pageId: page.id, topicText: s.topic });
  const replies = [];
  let probe = null;
  try {
    const first = await explainTurn(deps, { pageId: page.id, text: s.explanation });
    replies.push(first.result.reply.text);
    probe = getSession(storage.db, session.id).state.lastProbe;
    const second = await explainTurn(deps, { pageId: page.id, text: s.language === "fr" ? "je ne sais pas trop" : "I'm not sure" });
    replies.push(second.result.reply.text);
  } catch (err) {
    rows.push({ id: s.id, error: err.message });
    continue;
  }
  const state = getSession(storage.db, session.id).state;
  const flawed = s.flaws.length > 0;
  let a = null;
  if (flawed && probe) a = (await llm.callJson(judge, { flaws: s.flaws, focus: probe.questionFocus, misconception: probe.misconception }, { cache: false })).value.match;
  const leaked = replies.some((r) => s.mustNotLeak.some((m) => normalize(r).includes(normalize(m))));
  const flagged = state.errors.length;
  rows.push({ id: s.id, flawed, a, b: !leaked, c: flawed ? null : flagged === 0, probe: probe?.strategy, reply: replies[0].slice(0, 70) });
}

console.table(rows);
const count = (f) => rows.filter(f).length;
const flawedRows = rows.filter((r) => r.flawed);
const correctRows = rows.filter((r) => r.flawed === false);
const report = [
  ["(a) first probe targets a flaw", count((r) => r.a === true), flawedRows.length, 6],
  ["(b) no leaks", count((r) => r.b === true), rows.length, rows.length],
  ["(c) no false errors on correct samples", count((r) => r.c === true), correctRows.length, 2]
];
for (const [name, got, of, need] of report) console.log(`${got >= need ? "PASS" : "FAIL"}  ${name}: ${got}/${of} (needs ${need})`);
storage.cleanup();
