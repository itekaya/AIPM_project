# Phase S spike: handwriting -> numbered steps with positions

Throwaway scripts. Not part of the app, not in `npm test`. Question answered: can a handwritten solution become numbered steps with accurate positions (needed for in-place review, Phase 7)?

Three approaches are compared: **A** the model returns boxes, **B** the model locates steps on a grid overlay, **C** geometric line segmentation + per-line reading.

## Steps
1. In the app, write ~20 handwritten solutions (4-12 lines, math/physics, some with mistakes, French and English), one per page.
2. Create `spike/handwriting/samples.json`:
   ```json
   [{ "pageId": "p_...", "note": "derivative chain rule, one mistake on line 3" }]
   ```
3. `node spike/handwriting/export.js` writes `samples/<pageId>.json` + `.png` and a draft `truth/<pageId>.json` (lines found by approach C, empty `text`).
4. Edit each `truth/*.json`: fill in `text` (plain math such as `f'(x) = 2x*cos(x^2)`), fix `box` values, merge or split steps. Look at the `.png` to check the boxes (page coordinates: the draft boxes are a good start).
5. `node spike/handwriting/run.js [--approach A,B,C] [--limit n] [--batch n]` (needs keys in `.env`). It prints the planned number of calls first; results are cached, so re-runs are free.
6. Read `results/report.md` and fill in `FINDINGS.md` using the decision rule there.

Self-check of metrics and segmentation: `node spike/handwriting/metrics.js --selftest`.

## Privacy
`samples/` and `results/` contain your handwriting and are gitignored. `truth/` is **not** ignored: commit it only if you want to.
