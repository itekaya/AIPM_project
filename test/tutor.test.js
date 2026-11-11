// Tests for reply extraction, validation, message building, input checks, and the JSON retry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJson, validateTutorReply, sanitizeDiagram, buildMessages, checkTurnInput, runTurn, hintsUsed, capHintLevel, MAX_HINTS, SYSTEM_PROMPT } from "../tutor.js";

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

test("the system prompt asks for a guiding question first, caps hints, and never gives the answer", () => {
  assert.equal(MAX_HINTS, 3);
  assert.match(SYSTEM_PROMPT, /first reply to a new problem is a guiding question/);
  assert.match(SYSTEM_PROMPT, /at most 3 hints per problem/);
  assert.match(SYSTEM_PROMPT, /never give the final answer or the full solution/);
  assert.match(SYSTEM_PROMPT, /only the single next operation/);
  assert.match(SYSTEM_PROMPT, /"hint_level"/);
});

test("hintsUsed follows the latest turn that was part of a problem", () => {
  assert.equal(hintsUsed(undefined), 0);
  assert.equal(hintsUsed([]), 0);
  assert.equal(hintsUsed([{ hint_level: 1 }, { hint_level: 2 }]), 2);
  assert.equal(hintsUsed([{ hint_level: 2 }, { hint_level: 0 }]), 2); // small talk does not reset
  assert.equal(hintsUsed([{ hint_level: 3 }, { hint_level: 1 }]), 1); // a new problem restarts
  assert.equal(hintsUsed([{ hint_level: 9 }]), 3);
});

test("capHintLevel lets a reply move up at most one step and never past the limit", () => {
  assert.equal(capHintLevel(3, []), 1);
  assert.equal(capHintLevel(2, [{ hint_level: 1 }]), 2);
  assert.equal(capHintLevel(3, [{ hint_level: 1 }]), 2);
  assert.equal(capHintLevel(3, [{ hint_level: 3 }]), 3);
  assert.equal(capHintLevel(1, [{ hint_level: 3 }]), 1);
  assert.equal(capHintLevel(0, [{ hint_level: 2 }]), 0);
});

test("hint_level is validated: whole number from 0 to 3, missing means 0", () => {
  assert.equal(validateTutorReply({ reply: "hi" }).value.hint_level, 0);
  assert.equal(validateTutorReply({ hint_level: "2", reply: "hi" }).value.hint_level, 2);
  for (const bad of [4, -1, 1.5, "lots"]) {
    const r = validateTutorReply({ hint_level: bad, reply: "hi" });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes("hint_level")));
  }
});

test("buildMessages tells the model how many hints were already given", () => {
  const text = (input) => buildMessages(input)[1].content[0].text;
  assert.match(text({ text: "help" }), /Hints already given on the current problem: 0 of 3\./);
  const history = [{ student: "a", tutor: "b", hint_level: 1 }, { student: "c", tutor: "d", hint_level: 2 }];
  assert.match(text({ text: "just tell me", history }), /Hints already given on the current problem: 2 of 3\./);
});

test("runTurn caps a hint_level that jumps ahead of the hints actually given", async () => {
  const jumpy = { hint_level: 3, reply: { text: "What is given in the problem?", diagram: null } };
  const pool = { async chat() { return { data: { choices: [{ message: { content: JSON.stringify(jumpy) } }] }, meta: { switches: [] } }; } };
  const { result } = await runTurn(pool, { text: "solve 3x+5=20", history: [] });
  assert.equal(result.hint_level, 1);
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
  const replies = ["Sorry, here you go: not json", JSON.stringify(reply)];
  const seen = [];
  const pool = {
    async chat(body) {
      seen.push(body.messages);
      return { data: { choices: [{ message: { content: replies.shift() } }] }, meta: { keyLabel: "OpenRouter key 1", switches: [] } };
    }
  };
  const input = { text: "why is the area pi r^2?" };
  const { result } = await runTurn(pool, input);
  assert.equal(result.reply.text, reply.reply.text);
  assert.equal(seen.length, 2);
  assert.match(seen[1].at(-1).content, /Return only one JSON object/);

  const badPool = { async chat() { return { data: { choices: [{ message: { content: "nope" } }] }, meta: { switches: [] } }; } };
  await assert.rejects(runTurn(badPool, input), /not in the expected format after one retry/);
});
