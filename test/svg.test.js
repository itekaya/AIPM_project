// Tests for the SVG parser: safety, supported shapes, transforms, limits, and reply integration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSvg, parsePath, parseTransform, parseColor, extractSvg, LIMITS } from "../svg.js";
import { validateTutorReply, SYSTEM_PROMPT } from "../tutor.js";

test("parseColor accepts hex, rgb and names, and rejects anything else", () => {
  assert.equal(parseColor("#abc"), "#aabbcc");
  assert.equal(parseColor("#A1B2C3"), "#a1b2c3");
  assert.equal(parseColor("rgb(255, 0, 128)"), "#ff0080");
  assert.equal(parseColor("LightGreen"), "#90ee90");
  assert.equal(parseColor("none"), null);
  assert.equal(parseColor("url(#grad)"), undefined);
  assert.equal(parseColor("javascript:alert(1)"), undefined);
  assert.equal(parseColor(undefined), undefined);
});

test("parsePath handles relative and absolute commands, smooth curves, quadratics and arcs", () => {
  assert.deepEqual(parsePath("m10 10 20 0 0 20 z"), [["M", 10, 10], ["L", 30, 10], ["L", 30, 30], ["Z"]]);
  const h = parsePath("M0 0 H10 V10");
  assert.deepEqual(h, [["M", 0, 0], ["L", 10, 0], ["L", 10, 10]]);
  const q = parsePath("M0 0 Q5 10 10 0");
  assert.equal(q[1][0], "C");
  assert.equal(q[1].at(-2), 10);
  const arc = parsePath("M0 0 A10 10 0 0 1 20 0");
  assert.ok(arc.slice(1).every((c) => c[0] === "C"));
  assert.equal(arc.at(-1).at(-2), 20);
  // compact arc flags ("01" with no separator)
  assert.equal(parsePath("M0 0 a5 5 0 01 10 0").length > 1, true);
  // a path with no leading M starts at its first point instead of being lost
  assert.deepEqual(parsePath("C 50,150 100,-50 150,150")[0], ["M", 50, 150]);
  assert.equal(parsePath("C 50,150 100,-50 150,150").length, 2);
  assert.deepEqual(parsePath("l 5 5")[0], ["M", 0, 0]);
  // garbage stops cleanly instead of throwing
  assert.deepEqual(parsePath("M0 0 L 5"), [["M", 0, 0]]);
  assert.deepEqual(parsePath("hello"), []);
});

test("parseTransform composes translate, scale and rotate", () => {
  assert.deepEqual(parseTransform("translate(10, 20)"), [1, 0, 0, 1, 10, 20]);
  assert.deepEqual(parseTransform("scale(2)"), [2, 0, 0, 2, 0, 0]);
  const m = parseTransform("translate(5 5) rotate(90)");
  assert.ok(Math.abs(m[0]) < 1e-9 && Math.abs(m[1] - 1) < 1e-9);
  assert.deepEqual(parseTransform(undefined), [1, 0, 0, 1, 0, 0]);
});

test("parseSvg keeps drawable shapes and texts and drops everything unsafe", () => {
  const d = parseSvg(`<svg viewBox='0 0 400 300' onload='alert(1)'>
    <script>alert(1)</script><style>*{display:none}</style>
    <image href='http://evil.example/x.png'/><foreignObject><div>hi</div></foreignObject>
    <use href='#a'/>
    <g transform='translate(10,20)'>
      <circle cx='50' cy='50' r='20' fill='lightblue' stroke='black'/>
      <rect x='0' y='0' width='30' height='10' rx='3' fill='#fed'/>
    </g>
    <text x='200' y='40' font-size='16' text-anchor='middle'>Nucleus &amp; <tspan>DNA</tspan></text>
  </svg>`);
  assert.equal(d.width, 400);
  assert.equal(d.height, 300);
  assert.equal(d.shapes.length, 2);
  assert.equal(d.shapes[0].fill, "#add8e6");
  assert.equal(d.shapes[0].stroke, "ink", "near-black outlines use the tutor's pen color");
  // the translate(10,20) moved the circle's start point (cx + r, cy) to (80, 70)
  assert.deepEqual(d.shapes[0].cmds[0], ["M", 80, 70]);
  assert.deepEqual(d.texts, [{ x: 200, y: 40, text: "Nucleus & DNA", size: 16, anchor: "middle", fill: "ink" }]);
  assert.equal(JSON.stringify(d).includes("evil.example"), false);
  assert.equal(JSON.stringify(d).includes("alert"), false);
});

test("parseSvg handles nesting, style attributes, opacity and arrowheads", () => {
  const d = parseSvg(`<svg viewBox='0 0 100 100'>
    <g fill='red' opacity='0.5'><rect width='10' height='10' style='fill:#00ff00;stroke-width:4'/></g>
    <line x1='0' y1='0' x2='50' y2='0' marker-end='arrow'/>
  </svg>`);
  assert.equal(d.shapes[0].fill, "#00ff00");
  assert.equal(d.shapes[0].strokeWidth, 4);
  assert.equal(d.shapes[0].opacity, 0.5);
  assert.equal(d.shapes[1].arrow.angle, 0);
  assert.equal(d.shapes[1].arrow.x, 50);
});

test("parseSvg uses viewBox origin, width/height fallback and returns null for non-drawings", () => {
  const shifted = parseSvg("<svg viewBox='100 100 50 50'><line x1='100' y1='100' x2='150' y2='150'/></svg>");
  assert.deepEqual(shifted.shapes[0].cmds[0], ["M", 0, 0]);
  const plain = parseSvg("<svg width='120' height='80'><circle cx='5' cy='5' r='3'/></svg>");
  assert.equal(plain.width, 120);
  assert.equal(plain.height, 80);
  assert.equal(parseSvg("not svg"), null);
  assert.equal(parseSvg("<svg></svg>"), null);
  assert.equal(parseSvg("<svg><script>alert(1)</script></svg>"), null);
  assert.equal(parseSvg(null), null);
  assert.equal(parseSvg("<svg>" + "x".repeat(300000) + "</svg>"), null);
});

test("parseSvg enforces its limits", () => {
  const many = "<svg viewBox='0 0 10 10'>" + "<circle cx='1' cy='1' r='1'/>".repeat(LIMITS.shapes + 50) + "</svg>";
  assert.equal(parseSvg(many).shapes.length, LIMITS.shapes);
  const texts = "<svg viewBox='0 0 10 10'>" + "<text x='1' y='1'>t</text>".repeat(LIMITS.texts + 10) + "</svg>";
  assert.equal(parseSvg(texts).texts.length, LIMITS.texts);
  const long = parseSvg(`<svg><text x='0' y='0'>${"a".repeat(200)}</text></svg>`);
  assert.equal(long.texts[0].text.length, LIMITS.textLength);
  const huge = parseSvg("<svg viewBox='0 0 10 10'><line x1='-9999999' y1='0' x2='9999999' y2='0'/></svg>");
  assert.ok(huge.shapes[0].cmds.every((c) => c.slice(1).every((n) => Math.abs(n) <= LIMITS.coordinate)));
  const deep = "<svg>" + "<g>".repeat(200) + "<circle r='5'/>" + "</g>".repeat(200) + "</svg>";
  assert.doesNotThrow(() => parseSvg(deep));
});

test("extractSvg pulls an inline svg out of message text", () => {
  const r = extractSvg("Here you go: <svg viewBox='0 0 1 1'><circle r='1'/></svg> Hope it helps.");
  assert.match(r.svg, /^<svg/);
  assert.equal(r.rest, "Here you go:  Hope it helps.");
  assert.equal(extractSvg("no drawing here"), null);
});

test("validateTutorReply parses reply.svg into a drawing and keeps the text", () => {
  const r = validateTutorReply({ reply: { text: "A cell.", svg: "<svg viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>" } });
  assert.equal(r.ok, true);
  assert.equal(r.value.reply.text, "A cell.");
  assert.equal(r.value.reply.drawing.shapes.length, 1);
  assert.equal(r.value.reply.drawing_error, undefined);
});

test("validateTutorReply moves an inline svg out of the text, and flags an unreadable drawing", () => {
  const inline = validateTutorReply({ reply: { text: "Look: <svg viewBox='0 0 10 10'><rect width='5' height='5'/></svg> done" } });
  assert.equal(inline.value.reply.text, "Look:  done");
  assert.equal(inline.value.reply.drawing.shapes.length, 1);

  const bad = validateTutorReply({ reply: { text: "Here.", svg: "<svg><script>alert(1)</script></svg>" } });
  assert.equal(bad.ok, true, "a bad drawing must not discard a good message");
  assert.equal(bad.value.reply.drawing, null);
  assert.match(bad.value.reply.drawing_error, /could not be read/);

  const none = validateTutorReply({ reply: { text: "Hi.", svg: null } });
  assert.equal(none.value.reply.drawing, null);
  assert.equal(none.value.reply.drawing_error, undefined);

  // the drawing is also stripped from the text when the svg field is set too (models do both)
  const both = validateTutorReply({ reply: { text: "Sketch:\n<svg viewBox='0 0 10 10'><circle r='3'/></svg>\nNow what is the range?", svg: "<svg viewBox='0 0 10 10'><rect width='5' height='5'/></svg>" } });
  assert.equal(both.value.reply.text.includes("<svg"), false);
  assert.match(both.value.reply.text, /Now what is the range\?/);
  assert.equal(both.value.reply.drawing.shapes[0].cmds.length, 5, "the svg field wins over the inline copy");

  // a message that is only a drawing has no text and is rejected so the model retries
  assert.equal(validateTutorReply({ reply: { text: "<svg><circle r='1'/></svg>" } }).ok, false);
});

test("the prompt asks for SVG drawings in a JSON-safe way", () => {
  assert.match(SYSTEM_PROMPT, /"svg" is one SVG document/);
  assert.match(SYSTEM_PROMPT, /single quotes/);
  assert.match(SYSTEM_PROMPT, /marker-end='arrow'/);
  assert.match(SYSTEM_PROMPT, /Never draw the answer/);
});
