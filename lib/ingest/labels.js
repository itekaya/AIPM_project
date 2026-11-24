// Normalizes exercise labels ("Exercice 3 b)", "Problem 12", "Q4") to a comparable key.
const WORDS = /^(exercices?|exercises?|exos?|ex|problemes?|problems?|prob|questions?|q|aufgabe|task|parties?|part)(?![a-z])\.?\s*/;
const ROMAN = /^(i{1,3}|iv|v|vi{1,3}|ix|x)$/;

export function normalizeLabel(label) {
  const clean = String(label || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim()
    .replace(/^[\s:.\-#*]+|[\s:.\-#*]+$/g, "");
  const hadWord = WORDS.test(clean);
  const rest = clean.replace(WORDS, "");
  const m = rest.match(/^(\d+)\s*[.\-]?\s*(?:\(?([a-z]|\d+|i{1,3}|iv|v|vi{1,3}|ix|x)(?![a-z])\)?)?/);
  if (m) {
    let sub = m[2] || "";
    // "4.2" gives sub "2"; "3(a)" and "3 b)" give the letter; roman numerals stay as written.
    if (sub && !/^\d+$/.test(sub) && sub.length > 1 && !ROMAN.test(sub)) sub = "";
    return { key: `ex ${Number(m[1])}`, main: Number(m[1]), sub };
  }
  const slug = (rest || clean).replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, "-");
  return { key: `ex ?${slug || (hadWord ? "x" : "unlabeled")}`, main: null, sub: "" };
}
