// Grades a transcribed/multimodal answer against the marking scheme and produces professor-style visual annotations.
// Bump `version` on any change to text or validate().
import { sanitizeAnnotations } from "../tutor.js";

const SYSTEM = (input) => `You grade a student's answer to a university exam question fairly, like an experienced teaching assistant, using the marking scheme. Write feedback and annotation labels in ${input.language === "en" ? "English" : "French"}.
Rules:
- Award points criterion by criterion. Give partial credit for correct method with a computational slip, and follow-through credit when a later step correctly uses an earlier wrong result.
- Accept any correct method, not only the model solution's, and equivalent forms of the answer.
- Do not award points for things that are not written. The transcription may contain [?] for unreadable parts: do not penalize what may be a reading problem; mention it instead.
- Feedback: 2 to 4 sentences to the student: what was right, the main mistake, and what to review.
- List the concrete mistakes, each with the topic it reveals a gap in.
- Visual grading annotations ("annotations"): whenever the student submitted handwritten images, canvas rich-text notes, or typed text, include 1 to 5 crisp professor-style marks directly on their work:
  - Mark strong/correct steps with "kind": "tick" or "highlight", "color": "green", "label": e.g. "Correct setup (+2 pts)".
  - Circle or underline exact errors or missing justifications with "kind": "circle" or "underline", "color": "red" (or "yellow" for partial/unclear work), "label": e.g. "Sign error — check minus sign".
  - Targets:
    * Handwritten image slice: {"kind": "tick"|"highlight"|"circle"|"underline"|"callout", "target": "ink", "imageIndex": 0, "box_2d": [ymin, xmin, ymax, xmax], "color": "green"|"red"|"yellow"|"blue", "label": "<= 60 chars"} where imageIndex is 0-based matching the attached answer image and box_2d is normalized 0..1000 tightly around ONLY the specific step or term.
    * Canvas rich-text note: {"kind": ..., "target": "note", "noteId": "n_...", "phrase": "exact substring from that note", "color": ..., "label": "..."}.
    * Typed text answer: {"kind": ..., "target": "typed", "phrase": "exact substring from typed answer", "color": ..., "label": "..."}.
    * Overall answer-box comment: {"kind": "callout"|"tick", "target": "zone", "color": ..., "label": "..."}.
  - If there is nothing to mark visually, set "annotations": [].
Return one JSON object and nothing else:
{"criteria": [{"part": "a)", "criterion": "text from the marking scheme", "max": n, "awarded": n, "comment": "short"}], "feedback": "...", "mistakes": [{"description": "...", "topic": "..."}], "readingIssues": "unclear parts of the transcription, or \\"\\"", "annotations": [...]}`;

// input: { question: { statementMd, subparts, solutionMd, finalAnswers, markingScheme }, reading, language, images?, notes? }
export default {
  id: "exam_grade",
  version: 2,
  role: "reasoning",
  feature: "exam_grade",
  temperature: 0,
  maxTokens: 2800,
  requireKey: "criteria",
  system: SYSTEM,
  user(input) {
    const q = input.question;
    const lines = [
      q.statementMd, ...q.subparts.map((p) => `${p.label} (${p.points} pts) ${p.statementMd}`), "",
      "Model solution:", q.solutionMd, "", "Final answers:", ...q.finalAnswers.map((a) => `${a.part} ${a.answer}`), "",
      "Marking scheme:", ...q.markingScheme.map((m) => `${m.part} ${m.criterion} (${m.points} pts)`), "",
      `Student's answer (transcribed from handwriting):\n${input.reading || "(empty)"}`
    ];
    const notes = Array.isArray(input.notes)
      ? input.notes
        .slice(0, 20)
        .filter((n) => n && typeof n === "object" && typeof n.id === "string" && n.id.trim() && typeof n.text === "string" && n.text.trim())
      : [];
    if (notes.length) {
      lines.push("", 'Student canvas rich-text notes in this answer zone (mark them with target: "note", noteId, and exact phrase):');
      for (const n of notes) {
        lines.push(`- [noteId=${JSON.stringify(n.id.trim())}] ${JSON.stringify(n.text.trim().slice(0, 800))}`);
      }
    }
    const images = Array.isArray(input.images)
      ? input.images.filter((u) => typeof u === "string" && u).slice(0, 3)
      : [];
    if (!images.length) return lines.join("\n");
    lines.push(
      "",
      images.length === 1
        ? 'Attached handwritten answer image (imageIndex: 0): when adding target: "ink" annotations, use imageIndex: 0 and Gemini 2D normalized coordinates box_2d: [ymin, xmin, ymax, xmax] from 0 to 1000 on this image.'
        : `Attached handwritten answer images (${images.length} images in order, imageIndex 0 to ${images.length - 1}): when adding target: "ink" annotations, set the 0-based imageIndex and Gemini 2D normalized coordinates box_2d: [ymin, xmin, ymax, xmax] from 0 to 1000 on that image.`
    );
    return [
      { type: "text", text: lines.join("\n") },
      ...images.map((url) => ({ type: "image_url", image_url: { url } }))
    ];
  },
  // One entry per marking-scheme criterion, matched by part and order; awarded is clamped to [0, max].
  validate(obj, input) {
    if (!obj || !Array.isArray(obj.criteria)) return { ok: false, errors: ['the reply must contain a "criteria" list'] };
    const used = new Set();
    const criteria = [];
    const errors = [];
    input.question.markingScheme.forEach((m, i) => {
      let idx = obj.criteria.findIndex((c, k) => !used.has(k) && c?.part === m.part && String(c?.criterion ?? "").trim() === m.criterion);
      if (idx < 0) idx = obj.criteria.findIndex((c, k) => !used.has(k) && c?.part === m.part);
      if (idx < 0 && !used.has(i) && obj.criteria[i]) idx = i;
      if (idx < 0) {
        errors.push(`missing criterion ${m.part} "${m.criterion}"`);
        return;
      }
      used.add(idx);
      const c = obj.criteria[idx];
      const awarded = Math.min(m.points, Math.max(0, Number(c.awarded)));
      if (!Number.isFinite(awarded)) {
        errors.push(`awarded must be a number for ${m.part}`);
        return;
      }
      criteria.push({ part: m.part, criterion: m.criterion, max: m.points, awarded, comment: String(c.comment ?? "").slice(0, 300) });
    });
    if (typeof obj.feedback !== "string" || !obj.feedback.trim()) errors.push("feedback must be a non-empty string");
    if (errors.length) return { ok: false, errors };
    const allowedNoteIds = Array.isArray(input?.notes) && input.notes.length
      ? new Set(input.notes.map((n) => (typeof n?.id === "string" ? n.id.trim() : "")).filter(Boolean))
      : null;
    const rawAnnotations = sanitizeAnnotations(obj.annotations, {
      allowedNoteIds,
      allowImageIndex: true,
      allowTypedTarget: true
    });
    const imageCount = Array.isArray(input?.images) ? Math.min(3, input.images.filter((u) => typeof u === "string" && u).length) : null;
    const annotations = imageCount !== null
      ? rawAnnotations.filter((a) => a.target !== "ink" || a.imageIndex < imageCount)
      : rawAnnotations;
    return {
      ok: true,
      value: {
        criteria, feedback: obj.feedback.trim(),
        mistakes: (Array.isArray(obj.mistakes) ? obj.mistakes : []).filter((x) => x && typeof x.description === "string")
          .map((x) => ({ description: x.description.slice(0, 300), topic: String(x.topic ?? "").slice(0, 120) })).slice(0, 8),
        readingIssues: String(obj.readingIssues ?? "").slice(0, 300),
        annotations
      }
    };
  }
};
