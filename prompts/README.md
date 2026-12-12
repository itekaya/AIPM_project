# Prompts

One module per prompt in this folder (`prompts/<id>.js`, default export). See `plan/architecture.md` §6.1.

| id | version | role | feature | used by |
|---|---|---|---|---|
| cards_generate | 1 | reasoning | cards | lib/cardsJob.js (topics stage) |
| cards_from_mistakes | 1 | reasoning | cards | lib/cardsJob.js (mistakes stage) |
| train_grade | 1 | fast | train_grade | routes/cards.js (POST /api/train/grade) |
| review_read | 1 | tutor | review | lib/review/review.js (transcription of the lines of a worked solution) |
| review_check | 1 | reasoning | review | lib/review/review.js (explains code-flagged steps, judges unchecked ones) |
| explain_analyze | 2 | reasoning | explain | lib/explain.js (v2: honors enableFreehandDiagram kill-switch) |
| explain_classmate | 2 | tutor | explain | lib/explain.js (v2: honors enableFreehandDiagram kill-switch) |
| explain_leak_check | 1 | fast | explain | lib/explain.js |
| explain_summary | 1 | reasoning | explain | lib/explain.js |
| exam_read | 1 | tutor | exam_grade | lib/exams/grade.js |
| exam_grade | 1 | reasoning | exam_grade | lib/exams/grade.js |
| exam_profile | 1 | reasoning | exam_profile | lib/exams/profile.js |
| exam_generate | 1 | reasoning | exam_generate | lib/exams/generate.js |
| exam_solve | 1 | reasoning | exam_verify | lib/exams/verify.js |
| exam_judge | 1 | fast | exam_verify | lib/exams/verify.js |
| exam_repair | 1 | reasoning | exam_generate | lib/exams/generate.js |
| tutor | 6 | tutor | tutor | tutor.js runTurn (v3: Socratic MAX_HINTS=3 ladder, post-Hint-#3 analogous + solo check, diagram kill-switch, grounding & abstention; v4: French lock + jailbreak stage fix; v5: canvas visual marks; v6: noteIds only in reply.annotations, never in reply.text) |
| tutor_query | 1 | fast | query | lib/grounding.js |
| doc_classify | 1 | fast | classify | lib/ingest/extract.js (classify stage) |
| slide_extract | 1 | vision_bulk | ingest | lib/ingest/extract.js (pages with figures; shares prompts/slideExtractShared.js) |
| slide_extract_text | 1 | fast | ingest | lib/ingest/extract.js (text-only pages; shares prompts/slideExtractShared.js) |
| doc_pairing | 1 | reasoning | pairing | lib/ingest/exercises.js (pair stage) |
| lecture_notes_map | 1 | reasoning | consolidate | lib/knowledge/lectures.js |
| lecture_notes_reduce | 1 | reasoning | consolidate | lib/knowledge/lectures.js |
| exercise_knowledge | 1 | reasoning | consolidate | lib/knowledge/exerciseKnowledge.js |
| course_map | 1 | reasoning | consolidate | lib/knowledge/courseMap.js |

Rule: bump `version` whenever you change a prompt's text or validate(); add a row for every new prompt.
