# Evaluations

Manual scripts that use your real API keys and your own data (the `data/` folder, or `--data <dir>`). None of them runs in `npm test`. Each prints a table and, where noted, saves `eval/results/<name>-<date>.json` (gitignored).

| Command | What it measures | Input |
|---|---|---|
| `npm run eval:retrieval -- --course <id> --file eval/retrieval.json` | Whether search finds the right slide: hit@1, hit@5, MRR, with and without embeddings, and the misses with their top 3 results | A JSON list `[{ "question", "expected": [{ "documentId" or "filename", "page" }] }]`. Write 20 to 30 questions per course, in French and English. See `retrieval.example.json`. |
| `npm run eval:exams -- --course <id> --n 3 --preset full` | Exam generation: questions kept vs planned, verification outcomes, model calls per question, topic distribution vs the map weights (total variation distance, 0 = identical), total minutes and points | A course with a course map. This makes many model calls. |
| `npm run eval:explain` | Explain mode: the first probe targets a real flaw (>= 6/7), no leaks (10/10), no false errors on correct explanations (>= 2/3) | `test/fixtures/explain/samples.json` |
| `npm run eval:review` | Check my work: recall >= 0.7, false-alarm rate <= 0.1, location accuracy >= 0.8 | The Phase S samples (`spike/handwriting/samples` and `truth`); add `"errorSteps": [0-based step indices]` to each truth file |

How to read them:
- **hit@k**: share of questions whose expected page is among the top k results. MRR: average of 1/rank of the first correct result.
- **Verification** (exams): `ok` questions passed the independent solves; others were repaired or regenerated; dropped questions are listed in the exam notes.
- If a number is low, look at the listed failures first: they show what the model or the search got wrong and usually point to a prompt or a setting.

Usage and cost for a normal session are in the app: open **API keys**, then the **Usage** tab. `node scripts/export-usage.js` writes anonymised counts for user tests.
