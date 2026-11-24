// Guesses a document's type from its file name (French and English keywords).
export const DOC_TYPES = ["slides", "exercises", "solutions", "exercises_with_solutions", "past_exam", "past_exam_solutions", "notes", "other"];

// Lowercase, accents removed, "_-." turned into spaces.
export function normalizeName(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,4}$/, "")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const EXAM = /\b(exam|examen|midterm|final|partiel|test|quiz)\b/;
const EXAM_STRICT = /\b(exam|examen|midterm|final|partiel)\b/;
const SOLUTION = /\b(solution|solutions|corrige|corriges|correction|sol|answers|loesung)\b/;
const EXERCISE = /(\bserie\b|\bseries\b|\bexercises?\b|\bexercices?\b|\bex ?\d|\bexo\b|\bexos\b|\btd\b|\btp\b|problem set|\bpset\b|homework|\bhw ?\d|\bsheet\b|\bfeuille\b)/;
const SLIDES = /(\bslides?|\blecture|\blec ?\d|\bcours\b|\bchapitre|\bchapter|\bchap\b|\bchap ?\d|\bweek|\bsemaine|\btransparents)/;
const NOTES = /(\bnotes?\b|\bsummary\b|\bresume\b|cheat|formulaire|\bformula)/;

export function detectFromFilename(name) {
  const n = normalizeName(name);
  if (EXAM.test(n) && SOLUTION.test(n)) return { type: "past_exam_solutions", confident: true };
  if (EXAM_STRICT.test(n)) return { type: "past_exam", confident: true };
  if (SOLUTION.test(n)) return { type: "solutions", confident: true };
  if (EXERCISE.test(n)) return { type: "exercises", confident: true };
  if (SLIDES.test(n)) return { type: "slides", confident: true };
  if (NOTES.test(n)) return { type: "notes", confident: false };
  return { type: "other", confident: false };
}

export const STATEMENT_TYPES = ["exercises", "past_exam"];
export const SOLUTION_TYPES = ["solutions", "past_exam_solutions"];
// Types whose pages are segmented into exercises.
export const EXERCISE_TYPES = ["exercises", "solutions", "exercises_with_solutions", "past_exam", "past_exam_solutions"];
