// Tests for reply extraction, validation, message building, input checks, and the JSON retry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJson, validateTutorReply, sanitizeDiagram, buildMessages, checkTurnInput, runTurn, SYSTEM_PROMPT } from "../tutor.js";
import { compileFormula } from "../public/mathexpr.js";
import { createLlm } from "../lib/llm.js";
import { makeStorage } from "./helpers.js";

const reply = {
  student_ink_reading: "why is the area pi r^2",
  reply: { text: "Cut the circle into thin rings and unroll them into a triangle of base 2 pi r and height r.", diagram: null }
};

test("extractJson handles code fences, surrounding text and reasoning blocks", () => {
  const raw = `<think>{"not": "this"}</think>Here is the reply:\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`\nDone.`;
  assert.deepEqual(extractJson(raw), reply);
  assert.deepEqual(extractJson(`text before ${JSON.stringify(reply)} text after`), reply);
  const tricky = { ...reply, reply: { text: "Is {a} a set? Use \"quotes\" and }", diagram: null } };
  assert.deepEqual(extractJson(`x ${JSON.stringify(tricky)}`), tricky);
  assert.equal(extractJson("no json here"), null);
});

test("extractJson repairs raw newlines and unescaped LaTeX backslashes in outer exam JSON", () => {
  const brokenLatexJson = "```json\n{\n  \"statementMd\": \"On considère $f: [0,2] \\to \\mathbb{R}$ par\n$$f(x) = \\frac{1}{2}x^3$$\",\n  \"subparts\": [{\"label\": \"a)\", \"statementMd\": \"Montrer $c \\in ]0,2[$\", \"points\": 5}],\n  \"solutionMd\": \"Par le TVI sur $\\mathbb{R}$.\"\n}\n```";
  const parsed = extractJson(brokenLatexJson, { requireKey: "solutionMd" });
  assert.ok(parsed);
  assert.equal(parsed.solutionMd, "Par le TVI sur $\\mathbb{R}$.");
  assert.equal(parsed.subparts.length, 1);
  assert.ok(parsed.statementMd.includes("\\to"));
  assert.ok(parsed.statementMd.includes("\\mathbb{R}"));
  assert.ok(parsed.statementMd.includes("\\frac{1}{2}"));
});

test("a reply validates and keeps the text and reading", () => {
  const r = validateTutorReply(reply);
  assert.equal(r.ok, true);
  assert.equal(r.value.reply.text, reply.reply.text);
  assert.equal(r.value.student_ink_reading, reply.student_ink_reading);
  assert.equal(r.value.reply.diagram, null);
});

test("a bare string reply and a missing reading are accepted", () => {
  const r = validateTutorReply({ reply: "Hello! What would you like to work on?" });
  assert.equal(r.ok, true);
  assert.equal(r.value.reply.text, "Hello! What would you like to work on?");
  assert.equal(r.value.student_ink_reading, "");
});

test("missing reply text fails validation with a readable error", () => {
  const r = validateTutorReply({ student_ink_reading: "x", reply: {} });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("reply.text")));
  assert.equal(validateTutorReply([]).ok, false);
});

test("sanitizeDiagram keeps valid elements and drops invalid ones", () => {
  const d = sanitizeDiagram({
    width: 200,
    height: 100,
    elements: [
      { type: "line", x1: 0, y1: 0, x2: 10, y2: 10 },
      { type: "fill", points: [[0, 0], [10, 0], [10, 10]], color: "RED" },
      { type: "label", x: 5, y: 5, text: "r" },
      { type: "curve", points: [{ x: 0, y: 0 }, { x: 5, y: 5 }] },
      { type: "spiral" },
      { type: "rect", x: "a" }
    ]
  });
  assert.deepEqual(d.elements.map((e) => e.type), ["line", "fill", "label", "curve"]);
  assert.equal(d.elements[1].color, "red");
  assert.equal(sanitizeDiagram({ width: 0, height: 10, elements: [] }), null);
  assert.equal(sanitizeDiagram(null), null);
});

test("compileFormula reads usual math notation and rejects anything else", () => {
  const cases = [
    ["x^2 - 3x + 2", 2, 0], ["2sin(x)", Math.PI / 2, 2], ["y = e^(-x)", 0, 1], ["-x^2", 3, -9],
    ["(x-1)(x+1)", 3, 8], ["f(x) = 1/x", 4, 0.25], ["|x - 2|", 0, 2], ["sin^2(x) + cos^2(x)", 0.7, 1],
    ["ln(x)", Math.E, 1], ["log(100)", 0, 2], ["x**3", 2, 8], ["sqrt(x)", 9, 3]
  ];
  for (const [src, x, want] of cases) {
    const f = compileFormula(src);
    assert.ok(f, `could not read ${src}`);
    assert.ok(Math.abs(f(x) - want) < 1e-9, `${src} at ${x} gave ${f(x)}`);
  }
  for (const bad of ["alert(1)", "x; process.exit()", "constructor", "x +", "", "x".repeat(200)]) {
    assert.equal(compileFormula(bad), null, `accepted ${JSON.stringify(bad)}`);
  }
});

test("sanitizeDiagram keeps graphs, angles and polygons, and drops unreadable formulas", () => {
  const d = sanitizeDiagram({
    width: 400,
    height: 300,
    elements: [
      {
        type: "graph", x: 20, y: 20, w: 360, h: 260, xmin: -3, xmax: 3,
        functions: [{ fn: "x^2 - 1", color: "red", label: "y = x^2 - 1" }, { fn: "require('fs')" }],
        points: [{ x: 1, y: 0, label: "(1, 0)" }, { x: "a", y: 0 }],
        areas: [{ fn: "x^2 - 1", from: -1, to: 1, color: "yellow" }]
      },
      { type: "graph", x: 0, y: 0, w: 10, h: 10, xmin: 3, xmax: 1, functions: ["x"] },
      { type: "angle", x: 0, y: 0, x1: 10, y1: 0, x2: 0, y2: -10, right: true, label: "90°" },
      { type: "polygon", points: [[0, 0], [10, 0], [5, 8]], fill: "yellow", color: "green" }
    ]
  });
  assert.deepEqual(d.elements.map((e) => e.type), ["graph", "angle", "polygon"]);
  const g = d.elements[0];
  assert.deepEqual(g.functions, [{ fn: "x^2 - 1", color: "red", label: "y = x^2 - 1" }]);
  assert.deepEqual(g.points, [{ x: 1, y: 0, label: "(1, 0)" }]);
  assert.equal(g.areas[0].color, "yellow");
  assert.equal(d.elements[1].right, true);
  assert.equal(d.elements[2].fill, "yellow");
  assert.equal(d.elements[2].color, "green");
});

test("the default system prompt enforces Socratic hinting and disables freehand diagrams", () => {
  assert.match(SYSTEM_PROMPT, /Socratic Hint Ladder/);
  assert.match(SYSTEM_PROMPT, /NEVER state the final numerical or symbolic answer/);
  assert.match(SYSTEM_PROMPT, /Worked Analogous Example/);
  assert.match(SYSTEM_PROMPT, /Solo Mastery Check/);
  assert.doesNotMatch(SYSTEM_PROMPT, /Making a good diagram/);
  assert.doesNotMatch(SYSTEM_PROMPT, /Answer questions directly/);
});

test("buildMessages sends typed text, history, and only the images that are present", () => {
  const textOnly = buildMessages({ text: "hello" });
  assert.equal(textOnly[0].role, "system");
  assert.equal(textOnly[1].content.length, 1);
  assert.match(textOnly[1].content[0].text, /Typed: "hello"/);

  const both = buildMessages({
    text: "what is this?",
    regionImage: "data:image/jpeg;base64,BBB",
    inkImage: "data:image/png;base64,AAA",
    history: [{ student: "hi", tutor: "Hello, how can I help?", had_diagram: false }]
  });
  const parts = both[1].content;
  assert.deepEqual(parts.filter((p) => p.type === "image_url").map((p) => p.image_url.url), ["data:image/jpeg;base64,BBB", "data:image/png;base64,AAA"]);
  assert.match(parts[0].text, /Student: "hi"\nTutor: "Hello, how can I help\?"/);
  assert.match(parts[0].text, /Image 1 is the region/);
  assert.match(parts[0].text, /Image 2 is the student's new handwriting/);
});

test("checkTurnInput accepts any single input and rejects an empty turn", () => {
  assert.equal(checkTurnInput({ text: "hello" }), null);
  assert.equal(checkTurnInput({ inkImage: "data:image/png;base64,AAA" }), null);
  assert.equal(checkTurnInput({ regionImage: "data:image/jpeg;base64,AAA" }), null);
  assert.match(checkTurnInput({ text: "   " }), /Type a message/);
  assert.match(checkTurnInput({ text: "x", inkImage: "http://example.com/a.png" }), /inkImage/);
  assert.match(checkTurnInput({ text: "x", history: "nope" }), /history/);
});

test("runTurn retries once with a JSON instruction, then fails plainly", async () => {
  const storage = makeStorage();
  try {
    const replies = ["Sorry, here you go: not json", JSON.stringify(reply)];
    const seen = [];
    const pool = {
      async chat(body) {
        seen.push(body.messages);
        return { data: { choices: [{ message: { content: replies.shift() } }] }, meta: { keyLabel: "OpenRouter key 1", switches: [] } };
      }
    };
    const llm = createLlm({ pool, storage, logger: { log() {}, error() {} } });
    const input = { text: "why is the area pi r^2?" };
    const { result } = await runTurn(llm, input);
    assert.equal(result.reply.text, reply.reply.text);
    assert.equal(seen.length, 2);
    assert.match(seen[1].at(-1).content, /Return only one JSON object/);

    const badPool = { async chat() { return { data: { choices: [{ message: { content: "nope" } }] }, meta: { switches: [] } }; } };
    const badLlm = createLlm({ pool: badPool, storage, logger: { log() {}, error() {} } });
    await assert.rejects(runTurn(badLlm, input), /not in the expected format after one retry/);
  } finally {
    storage.cleanup();
  }
});
