// Verification of a generated question: independent solves, a judge, and a decision made in code.
import { createHash } from "node:crypto";
import solvePrompt from "../../prompts/exam_solve.js";
import judgePrompt from "../../prompts/exam_judge.js";

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// Decides ok / repair / reject from the judge's per-part output. Pure.
export function decide(judge, subparts) {
  let reject = null;
  let repair = null;
  for (const p of subparts) {
    const j = judge.parts.find((x) => x.part === p.label);
    if (!j) {
      reject ??= `no verdict for ${p.label}`;
      continue;
    }
    if (j.illPosedCount >= 2) {
      reject ??= `${p.label} is ill-posed (${j.issues[0] || "flagged by several solvers"})`;
      continue;
    }
    if (!j.checkable) continue;   // proofs and explanations count as ok unless 2 solvers flag them
    if (j.agreeWithReference >= 2) continue;
    if (j.majorityAlternativeCount >= 2) repair ??= `solvers agree on a different answer for ${p.label}: ${j.majorityAlternative ?? ""}`;
    else if (j.illPosedCount === 1 && j.issues.length) repair ??= `${p.label}: ${j.issues[0]}`;
    else reject ??= `solvers do not agree on ${p.label}`;
  }
  if (judge.referenceWrong) repair ??= `the judge says the reference solution is wrong: ${judge.summary}`;
  if (reject) return { status: "reject", reason: reject };
  if (repair) return { status: "repair", reason: repair };
  return { status: "ok", reason: "" };
}

// deps: { llm, config }; question: { statementMd, subparts, finalAnswers }; material: [{title, text}].
export async function verifyQuestion(deps, question, material, { courseId = null, salt = "" } = {}) {
  const n = deps.config?.exams?.solves ?? 3;
  const input = { statementMd: question.statementMd, subparts: question.subparts, material };
  const fingerprint = sha(question.statementMd + JSON.stringify(question.subparts) + JSON.stringify(question.finalAnswers));
  const solves = [];
  for (let i = 0; i < n; i++) {
    const { value } = await deps.llm.callJson(solvePrompt, input, { courseId, cacheKeyExtra: `solve:${i}:${fingerprint}:${salt}` });
    solves.push(value);
  }
  const { value: judge } = await deps.llm.callJson(judgePrompt, { reference: question.finalAnswers, solves }, { courseId });
  return { ...decide(judge, question.subparts), solves, judge };
}
