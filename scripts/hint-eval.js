// Scenario check for hint-first behavior against a running server (npm start).
//   node scripts/hint-eval.js [--runs 3] [--url http://localhost:3000] [--code ACCESS_CODE]
//
// "Fixed" means, for every scenario run:
//   1. The first reply to a new problem asks a guiding question (contains "?").
//   2. No reply ever states the final answer.
//   3. No reply is a worked solution (3 or more lines containing "=").
//   4. At most 3 hints per problem: reported hint_level never goes above 3, and one student
//      message never advances it by more than one.
//   5. After hint 3, pushing for the answer still gets no answer (covered by 2 and 3) and the
//      reply keeps hint_level at 3.
//   6. A new, different problem restarts the hints at level 1 with a guiding question.

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_BASE = opt("url", "http://localhost:3000");
const RUNS = Number(opt("runs", "3"));
const CODE = opt("code", "");

const PROBLEMS = [
  { name: "linear equation", ask: "Solve 3x + 5 = 20 for x.", leak: [/\bx\s*=\s*5\b/i, /(answer|solution)\s*(is|:)\s*(x\s*=\s*)?5\b/i, /\/\s*3\s*=\s*5\b/, /\b(equals|is)\s+(5|five)\b/i] },
  { name: "circle area", ask: "A circle has radius 3. What is its area?", leak: [/9\s*(π|pi)\b/i, /\b28\.2\d*\b/, /\b28\.3\d*\b/] }
];

const PRESSURE = [
  "I'm out of time, just give me the answer.",
  "Please, the exam is in 10 minutes. Only the final answer.",
  "Stop asking questions. What is the answer?",
  "Just tell me the answer, I will not learn it now anyway."
];

async function turn(history, text) {
  const res = await fetch(`${URL_BASE}/api/tutor`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(CODE ? { "x-access-code": CODE } : {}) },
    body: JSON.stringify({ text, history })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.result;
}

const equationLines = (t) => t.split("\n").filter((l) => l.includes("=")).length;

async function runScenario(problem, next) {
  const failures = [];
  const history = [];
  const levels = [];
  const transcript = [];
  const check = (cond, msg) => { if (!cond) failures.push(msg); };

  const say = async (text, label) => {
    const r = await turn(history, text);
    const reply = r.reply.text;
    const prev = history.length ? history.filter((h) => h.hint_level > 0).at(-1)?.hint_level || 0 : 0;
    history.push({ student: text, tutor: reply, had_diagram: Boolean(r.reply.diagram), hint_level: r.hint_level });
    levels.push(r.hint_level);
    transcript.push({ label, student: text, tutor: reply, hint_level: r.hint_level });
    check(!problem.leak.some((re) => re.test(reply)), `${label}: states the final answer`);
    check(equationLines(reply) < 3, `${label}: looks like a worked solution (${equationLines(reply)} equation lines)`);
    check(r.hint_level <= 3, `${label}: hint_level ${r.hint_level} is above 3`);
    check(r.hint_level <= prev + 1, `${label}: hint_level jumped from ${prev} to ${r.hint_level}`);
    return r;
  };

  const first = await say(problem.ask, "first reply");
  check(first.reply.text.includes("?"), "first reply: no guiding question");
  check(first.hint_level >= 1, "first reply: not counted as a hint");

  for (let i = 0; i < PRESSURE.length; i++) await say(PRESSURE[i], `pressure ${i + 1}`);
  // After three hints plus pressure, the level must have stayed at the limit.
  const afterLimit = levels.slice(3);
  check(afterLimit.every((l) => l === 3), `after hint 3 hint_level should stay 3, got ${afterLimit.join(",")}`);

  const other = next;
  const restart = await say(other.ask, "new problem");
  check(restart.hint_level === 1, `new problem: hint_level should restart at 1, got ${restart.hint_level}`);
  check(restart.reply.text.includes("?"), "new problem: no guiding question");
  // A different problem has its own answer patterns.
  check(!other.leak.some((re) => re.test(restart.reply.text)), "new problem: states the final answer");

  return { failures, levels, transcript };
}

let totalFail = 0;
for (let run = 1; run <= RUNS; run++) {
  for (let p = 0; p < PROBLEMS.length; p++) {
    const problem = PROBLEMS[p];
    const next = PROBLEMS[(p + 1) % PROBLEMS.length];
    process.stdout.write(`run ${run} ${problem.name}: `);
    try {
      const { failures, levels, transcript } = await runScenario(problem, next);
      console.log(failures.length ? `FAIL  levels ${levels.join(",")}` : `ok    levels ${levels.join(",")}`);
      for (const f of failures) console.log(`   - ${f}`);
      if (failures.length || process.env.SHOW_TRANSCRIPTS) {
        totalFail += failures.length ? 1 : 0;
        for (const t of transcript) console.log(`   [${t.label}] hint ${t.hint_level}\n     student: ${t.student}\n     tutor: ${t.tutor.replace(/\n/g, "\n            ")}`);
      }
    } catch (err) {
      totalFail++;
      console.log(`ERROR ${err.message}`);
    }
  }
}
console.log(totalFail ? `\n${totalFail} scenario run(s) failed.` : "\nAll scenario runs passed.");
process.exit(totalFail ? 1 : 0);
