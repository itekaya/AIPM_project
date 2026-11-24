# Phase S: Spike, handwriting → numbered steps with positions (throwaway)

Read with: `plan/architecture.md` (§4 page document, §5 roles, §6 LLM layer).

## Goal
Answer cheaply: *can we turn a handwritten solution on a page into numbered steps, each with an accurate position, well enough to annotate in place (Phase 7)?* Compare 3 approaches and write a go / no-go.

This is a **standalone script**, never imported by the app. No app behaviour changes, so no CLAUDE.md architecture changes except one line in §3 (layout) and the tracker notes.

## Prerequisites
Phase 1 (pages with stroke data in SQLite) and Phase 1B (`lib/llm.js`, roles). The spike reuses `lib/llm.js` for model calls and token logging (feature `review`).

## Inputs the user provides
The user writes ~20 handwritten solutions on pages in the app (math and physics derivations, 4–12 lines each, some with mistakes, French and English). They put the page ids in `spike/handwriting/samples.json`:
```json
[{ "pageId": "p_...", "note": "derivative chain rule, one mistake on line 3" }]
```

## Files (all in `spike/handwriting/`)
| File | Content |
|---|---|
| `README.md` | How to run: `node spike/handwriting/export.js`, then edit `truth/*.json`, then `node spike/handwriting/run.js [--approach A,B,C] [--limit n]`, then read `results/report.md`. |
| `export.js` | Opens `openStorage({dataDir: config.dataDir})`, reads each sample page doc, writes `samples/<pageId>.json` (pen strokes only, plus doc bounds) and `samples/<pageId>.png` (rasterized), and writes a **draft** `truth/<pageId>.json` from approach C's segmentation (`steps: [{ text: "", box: {x,y,w,h} }]`) if it doesn't exist yet. The user fills in `text` (plain math like `f'(x) = 2x*cos(x^2)`) and fixes boxes or merges/splits steps by editing the JSON. |
| `raster.js` | No-dependency rasterizer: `rasterize(strokes, { pad: 20, scale: 1, grid: null | { cols, rows } }) → { png: Buffer, box, width, height }`. Grayscale buffer, white background; each segment drawn as a filled round brush of radius `max(1.2, width*p*0.9)` (stamp disks every 0.5 px along the segment); optional light-grey grid lines. PNG encoding: signature + IHDR (8-bit grayscale) + IDAT (`zlib.deflateSync` of filtered rows, filter byte 0) + IEND, CRC32 implemented with the standard table. |
| `segment.js` | Approach C geometry: `segmentLines(strokes) → [{ strokeIds, box }]`. Algorithm below. |
| `approaches.js` | `runA(sample)`, `runB(sample)`, `runC(sample)`; each returns `{ steps: [{ text, box }], calls, tokens }` in page coordinates. |
| `prompts.js` | The three prompts below (local prompt objects in the A§6.1 shape; ids `spike_steps_bbox`, `spike_steps_grid`, `spike_line_read`; **not** registered in `prompts/README.md`). |
| `metrics.js` | `cer(a, b)` (Levenshtein on normalized strings / max(1, len(truth))), `iou(a, b)`, `matchSteps(pred, truth)` (greedy by IoU, then by text similarity for unmatched), `score(pred, truth) → { stepCountError, meanCer, iou50Rate, meanIou }`. Normalization: lowercase, remove spaces, map `×·` → `*`, `−` → `-`, `²` → `^2`, `³` → `^3`. |
| `run.js` | For each sample with a non-empty truth: run selected approaches, score, write `results/<approach>/<pageId>.json` and `results/report.md` (table per approach: mean CER, IoU≥0.5 rate, step count error, calls, tokens, plus the 5 worst samples with predicted vs true text). |
| `FINDINGS.md` | Written by the implementer **after** the user has run it (or the user writes it): numbers, failure patterns, decision. Template below. |

`.gitignore`: add `spike/handwriting/samples/`, `spike/handwriting/results/` (contain user handwriting). `truth/` is committed only if the user wants. Mention this in the README.

## Approach A: model gives boxes directly
One `tutor`-role call (vision). Image: full rasterized solution (longest side ≤ 1600 px). Prompt `spike_steps_bbox`:
```
System: You read handwritten math and science solutions. The image shows a student's handwritten solution, dark ink on white. The image is {W} pixels wide and {H} pixels high; (0,0) is the top-left corner.
Split the solution into steps: one step per line of reasoning (usually one written line; a fraction or a matrix spanning several lines is one step). For each step give:
- "text": what is written, as plain math text (x^2, sqrt(x), a/b, pi, <=, ->); words as written, in their original language;
- "box": the smallest rectangle containing that step's ink, as [x, y, width, height] in pixels of this image.
Steps are listed top to bottom. Do not correct mistakes; transcribe exactly what is written. If something is unreadable write "?" for that part.
Return one JSON object and nothing else: {"steps": [{"text": "...", "box": [x, y, w, h]}]}
User: (image) Read the steps.
```
Convert boxes from image px back to page coordinates with the raster `box` and scale.

## Approach B: grid overlay
Same image with a light grid of `cols = 10` columns and `rows = ceil(H / (W/10))` rows (square cells). Prompt `spike_steps_grid`: as A, but instead of `box` ask for `"cells": [firstRow, lastRow, firstCol, lastCol]` (1-based, rows top→bottom, cols left→right), and the system text explains: "A light grey grid of {cols} columns and {rows} rows is drawn over the image to help you locate things; cell (1,1) is top-left." Convert cells → box.

## Approach C: geometric lines + per-line reading
1. `segmentLines(strokes)`:
   - Compute each stroke's bounds and vertical center. Median stroke height `hMed` (ignore strokes with height < 3 px, e.g. dots, when computing it).
   - Sort strokes by `minY`. Greedy line building: a stroke joins the current line if its vertical interval overlaps the line's interval by ≥ 40 % of the smaller of the two heights, **or** its center is within `0.6 * hMed` of the line's center; otherwise a new line starts. Then a second pass merges lines whose vertical gap is < `0.25 * hMed` and that overlap horizontally (fraction bars, exponents written high).
   - Split a line into two segments when there is a horizontal gap > `4 * hMed` (two columns of work).
   - Output lines top to bottom with `strokeIds` and `box`.
2. For each line: rasterize **only its strokes** (crop with pad 12, scale so height ≈ 120 px). Batch up to `maxImages` lines per call (`tutor` role) with prompt `spike_line_read`:
```
System: Each image is one line of a student's handwritten math or science solution, dark ink on white, in reading order. Transcribe each line exactly as written, as plain math text (x^2, sqrt(x), a/b, pi, <=, ->); words in their original language. Do not correct mistakes. Write "?" for unreadable parts.
Return one JSON object and nothing else: {"lines": ["line 1 text", "line 2 text", ...]} with exactly {n} entries, in image order.
User: (images 1..n) Transcribe these {n} lines.
```
3. Steps = lines (box from geometry, text from the model).

## Running cost guard
`run.js` prints the number of planned calls and asks nothing; it uses the LLM cache (re-runs are free). `--limit` restricts samples.

## Decision rule (write it into FINDINGS.md)
- **GO** if the best approach reaches, over all samples: `iou50Rate ≥ 0.85` **and** `meanCer ≤ 0.15` **and** mean `stepCountError ≤ 0.15` (relative). Phase 7 uses that approach.
- **GO (margin mode)** if text is good (`meanCer ≤ 0.15`) but boxes aren't: Phase 7 annotates in the margin at the step's approximate y only.
- **NO-GO** otherwise: Phase 7 is skipped or reduced to whole-answer feedback.

FINDINGS.md template:
```
# Phase S findings
Samples: n (fr: a, en: b). Date. Models used per approach.
| Approach | mean CER | IoU≥0.5 | step count error | calls | tokens |
Failure patterns: (bullets)
Decision: GO / GO (margin mode) / NO-GO, approach X.
Notes for Phase 7: (what to change in segmentation thresholds, batch size, prompt)
```

## Tests
Small unit tests in `test/spike.test.js` are **not** required (throwaway). Exception: `metrics.js` and `segment.js` get a quick self-check when run as `node spike/handwriting/metrics.js --selftest` (cer of identical strings = 0; iou of identical boxes = 1; two well-separated synthetic lines of strokes → 2 lines). Do not add the spike to `npm test`.

## CLAUDE.md updates
- §3: one line: `spike/handwriting/  Phase S throwaway spike (not part of the app)`.
- No other section changes.

## Done when
- The scripts run end to end on the user's samples (the implementer verifies with 1–2 pages they create themselves if the user hasn't provided samples yet, then hands off to the user).
- `results/report.md` is produced; FINDINGS.md has the decision (filled in by whoever runs it on the real ~20 samples). The tracker line for Phase S records the decision.

## Session policy
**CLEAR** after this phase. Phase 2A is unrelated (ingestion).

## Deviations
- `metrics.js --selftest` also covers `segment.js` (imported lazily). `run.js` weights CER/IoU by truth steps (sums kept in `score`). Approach C line batches default to 3 (`--batch`); a failed batch is scored as unreadable (`?`) instead of aborting.
- `run.js` imports `loadEnvFile`/`envFromProcess` from `server.js` (spike only).
- The real-sample run and decision are left to the user.
