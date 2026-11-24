// Text normalization for lexical search: accents folded, French and English stopwords, a very light stemmer.
export function normalize(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const FR = `le la les un une des du de et ou est sont que qui quoi dans pour par sur avec ce cet cette ces il elle on nous vous ils elles au aux en ne pas plus se sa son ses leur leurs comme donc si mais tout tous toute toutes etre avoir fait faire peut peuvent entre sans sous apres avant aussi alors tres ainsi cela ceci celui celle ceux dont ou ni car or puis lors vers chez selon tel telle tels telles meme autre autres quel quelle quels quelles quand comment pourquoi ete sera seront sont etait etaient soit soient ai as avons avez ont avait avaient aura auront fut fait faits faite faites doit doivent dois devons peut pouvons pouvez y a l d j m n s t c qu`;
const EN = `the a an and or is are of to in for on with by as at be this that these those it we you they from not can will if then which what how who whom whose where when why was were been being has have had do does did done so such than too very just but also into over under out up down about between without within each any all some no nor only own same other more most less least both either neither its their our your his her him them us me my i he she there here let may might must shall should would could one`;

export const STOPWORDS = new Set(`${FR} ${EN}`.split(/\s+/).map(normalize).filter(Boolean));

// Light on purpose: consistency between indexing and querying matters more than linguistics.
export function stem(t) {
  if (t.length > 4 && /[sx]$/.test(t)) t = t.slice(0, -1);
  if (t.length > 6) {
    if (t.endsWith("ement")) t = t.slice(0, -5);
    else if (t.endsWith("ation")) t = t.slice(0, -5) + "at";
    else if (t.endsWith("ing")) t = t.slice(0, -3);
    else if (t.endsWith("ed")) t = t.slice(0, -2);
    else if (t.endsWith("ly")) t = t.slice(0, -2);
    else if (t.endsWith("ite")) t = t.slice(0, -3);
  }
  return t;
}

export function tokenize(s) {
  const out = [];
  for (const tok of normalize(s).split(" ")) {
    if (!tok) continue;
    if (tok.length < 2 && !/\d/.test(tok)) continue;
    if (STOPWORDS.has(tok)) continue;
    out.push(stem(tok));
  }
  return out;
}
