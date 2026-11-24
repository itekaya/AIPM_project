// latexToPlain conversions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { latexToPlain as l } from "../public/latex.js";

test("latexToPlain converts common LaTeX to readable text", () => {
  const cases = [
    [String.raw`\frac{a}{b}`, "a/b"],
    [String.raw`\frac{x+1}{2}`, "(x+1)/2"],
    [String.raw`\frac{\sqrt{x}}{2}`, "(√(x))/2"],
    [String.raw`x^{2}`, "x^2"],
    [String.raw`x^{n+1}`, "x^(n+1)"],
    [String.raw`a_{1}`, "a_1"],
    [String.raw`\alpha \leq \beta`, "α ≤ β"],
    [String.raw`\Omega`, "Ω"],
    [String.raw`\mathbb{R}`, "ℝ"],
    [String.raw`x \in \mathbb{N}`, "x ∈ ℕ"],
    [String.raw`a \cdot b \times c`, "a · b × c"],
    [String.raw`\int_0^1 f(x)\,dx`, "∫_0^1 f(x) dx"],
    [String.raw`\lim_{n\to\infty} a_n`, "lim_(n→∞) a_n"],
    [String.raw`\left( x \right)`, "( x )"],
    [String.raw`\text{si } x>0`, "si  x>0".replace("  ", " ")],
    [String.raw`\unknown{y}`, "unknowny"],
    [String.raw`\sum_{k=1}^{n} k`, "Σ_(k=1)^n k"],
    [String.raw`\Rightarrow \iff`, "⇒ ⇔"]
  ];
  for (const [src, want] of cases) assert.equal(l(src), want, src);
});

test("latexToPlain leaves plain text alone", () => {
  assert.equal(l("simple text 12"), "simple text 12");
  assert.equal(l(""), "");
});
