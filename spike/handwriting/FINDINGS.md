# Phase S findings

(Not run yet. Fill in after `node spike/handwriting/run.js` on the real samples.)

Samples: n (fr: a, en: b). Date. Models used per approach.

| Approach | mean CER | IoU>=0.5 | step count error | calls | tokens |
|---|---|---|---|---|---|
| A (boxes) | | | | | |
| B (grid) | | | | | |
| C (lines) | | | | | |

Failure patterns:
-

Decision: GO / GO (margin mode) / NO-GO, approach X.

Decision rule:
- **GO** if the best approach has `iou50Rate >= 0.85` and `meanCer <= 0.15` and mean `stepCountError <= 0.15`. Phase 7 uses that approach.
- **GO (margin mode)** if text is good (`meanCer <= 0.15`) but boxes are not: Phase 7 annotates in the margin at the step's approximate y only.
- **NO-GO** otherwise: Phase 7 is skipped or reduced to whole-answer feedback.

Notes for Phase 7: (segmentation thresholds, batch size, prompt changes)
