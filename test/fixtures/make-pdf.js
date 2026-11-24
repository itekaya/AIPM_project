// Writes test/fixtures/two-pages.pdf (2 pages of plain text) with mupdf. Run: node test/fixtures/make-pdf.js
import * as mupdf from "mupdf";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// pages: array of pages, each an array of text lines (the first line is drawn larger).
export function makePdf(pages) {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const resources = { Font: { F1: font } };
  for (const lines of pages) {
    const body = lines
      .map((l, k) => `BT /F1 ${k === 0 ? 24 : 14} Tf 56 ${760 - k * 28} Td (${String(l).replace(/[()\\]/g, "")}) Tj ET`)
      .join("\n");
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, resources, body));
  }
  return Buffer.from(doc.saveToBuffer("").asUint8Array());
}

export const TWO_PAGES = [
  [
    "Serie 1",
    "Exercice 1: Calculer la derivee de x^2 par rapport a x.",
    "Donner le resultat et justifier chaque etape du calcul avec soin.",
    "On rappelle que la derivee d une puissance se calcule avec",
    "la regle usuelle vue en cours. Verifier ensuite le resultat",
    "en comparant avec la definition de la derivee."
  ],
  [
    "Serie 1 (suite)",
    "Exercice 2: Calculer la derivee de sin(x) par rapport a x.",
    "Donner le resultat et justifier chaque etape du calcul avec soin.",
    "On peut utiliser la definition de la derivee comme limite",
    "du taux d accroissement. Verifier ensuite le resultat",
    "en comparant avec la table des derivees usuelles."
  ]
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pdf = makePdf(TWO_PAGES);
  fs.writeFileSync(path.join(here, "two-pages.pdf"), pdf);
  console.log(`wrote two-pages.pdf (${pdf.length} bytes)`);
}
