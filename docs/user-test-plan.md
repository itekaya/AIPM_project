# User-test plan: Tutor canvas vs. the usual chatbot workflow

## Question
Do students learn more, for the same study time, with Tutor canvas than with their usual workflow (copy-pasting course material into a general chatbot)?

## Participants
- 8 to 12 students taking the same course (one of the team's test courses), recruited before an exam period.
- Informed consent (template below). They can stop at any time without giving a reason.

## Design
- **Within-subject.** Two comparable topics, A and B, from the course: similar weight in the course map and similar difficulty, chosen by the team.
- Each student studies one topic with Tutor canvas and the other with their own chatbot.
- Topic-to-tool assignment and order are counterbalanced over 4 groups:

| Group | Session 1 | Session 2 |
|---|---|---|
| 1 | A with Tutor canvas | B with chatbot |
| 2 | B with Tutor canvas | A with chatbot |
| 3 | A with chatbot | B with Tutor canvas |
| 4 | B with chatbot | A with Tutor canvas |

## Session (about 90 minutes)
1. **Onboarding, 10 min.** The course is already uploaded and processed by the team. Show the course map, an Ask page, Explain mode, a mock exam, flashcards. No coaching after this.
2. **Study block 1, 30 min**, then a 5-question immediate quiz on that topic.
3. **Study block 2, 30 min** with the other tool and topic, then the immediate quiz on that topic.
4. **SUS questionnaire** (for Tutor canvas) and 3 open questions: what helped, what got in the way, what they would change.

Same instruction for both blocks: "Prepare for an exam question on this topic." Students may use any feature of the assigned tool; the chatbot condition may use any chatbot they normally use.

## Delayed quiz (primary outcome)
- 3 to 7 days later, 6 new questions per topic, written by the team in the style of the course's past exams.
- Graded blind (the grader does not know the condition) by two team members with the rubric below; disagreements are discussed and resolved.
- Primary outcome: delayed quiz score per condition.

## Secondary outcomes
- Immediate quiz score per condition.
- SUS score and perceived learning (1 to 7, per condition).
- Feature usage from `node scripts/export-usage.js` (anonymised counts only).
- Observed problems, logged by the observer: misreadings shown by the "Read as" line, bad placements of replies, wrong or unclear exam questions, rate-limit waits.

## Analysis
- Paired comparison of the delayed scores (Wilcoxon signed-rank test). With such a small n, report the effect size and show every individual pair of scores rather than only a p-value.
- Qualitative coding of the open answers (two coders, themes agreed together).

## Data handling
- Pages and course data stay on the team laptop. Only anonymised exports and quiz scores leave it.
- Participants are identified by a code (P01, P02, ...). The key linking codes to names is kept separately and deleted after analysis.
- Delete per-participant data (pages, chatbot transcripts shown for observation) after the analysis.

## Pilot
Run the full protocol with 2 students before the real sessions. Fix blocking issues (rate limits, bad extraction of the course, confusing onboarding) and adjust the timing.

## Templates

### Consent text
> We are testing a study tool. You will study two topics for 30 minutes each, once with our tool and once with a chatbot you already use, then answer short quizzes now and in a few days. Your quiz answers and usage counts are stored under a code, not your name. The study pages stay on our laptop and are deleted after the analysis. You can stop at any time. By signing you confirm you understand this and agree to take part.

### Task sheet
"Prepare for an exam question on **<topic>**. You have 30 minutes and may use <tool>. At the end there is a short quiz. Study however you normally would."

### Quiz rubric
For each question: 0 = missing or wrong, 1 = right idea but a significant gap or error, 2 = correct with a minor slip, 3 = complete and correct. Write the reference answer and the 3 to 4 key points per question before the sessions, and grade each key point.

### SUS questionnaire
Use the standard 10-item System Usability Scale (5-point agreement scale); link the team's copy here: `<add link>`.

### Observation sheet
| Time | What the student did | Problem seen (misreading, placement, wrong question, rate limit, other) | Quote |
|---|---|---|---|
