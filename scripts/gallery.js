// Prompt gallery: sends a fixed set of drawing requests to a running server and saves the replies,
// so drawings can be compared across prompt changes and across models.
//
//   node scripts/gallery.js [--label local-gemma3] [--only cell] [--url http://localhost:3000] [--code ACCESS_CODE]
//
// Results go to public/gallery-data/<run>.json (git-ignored) and the run is added to
// public/gallery-data/index.json. View them at http://localhost:3000/gallery.html with the server running.
// The server picks the model from config.js / PROVIDER_ORDER; the model name is recorded from each reply.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "gallery-data");

const args = process.argv.slice(2);
const opt = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_BASE = opt("url", "http://localhost:3000");
const CODE = opt("code");
const ONLY = opt("only").toLowerCase();
const LABEL = opt("label");

// Concept-style requests: they ask for an explanation plus a drawing, so the hint-first rules
// (which apply to exercises) do not hold the drawing back.
export const PROMPTS = [
  { id: "plant-cell", group: "biology", text: "Explain what a plant cell looks like and draw one with its main parts labelled." },
  { id: "animal-cell", group: "biology", text: "Draw an animal cell and label the nucleus, mitochondria, cell membrane and cytoplasm." },
  { id: "heart", group: "biology", text: "Show me the human heart with its four chambers labelled and arrows for the direction of blood flow." },
  { id: "neuron", group: "biology", text: "Draw a neuron and label the dendrites, cell body, axon and axon terminals." },
  { id: "dna", group: "biology", text: "Draw a DNA double helix and show how the base pairs connect the two strands." },
  { id: "mitochondrion", group: "biology", text: "Draw a mitochondrion in cross-section and label the inner membrane, outer membrane and matrix." },
  { id: "photosynthesis", group: "biology", text: "Draw a diagram of photosynthesis in a leaf: sunlight, water, CO2 in, O2 and glucose out." },
  { id: "flower", group: "biology", text: "Draw a flower in cross-section and label the petal, sepal, stamen, anther and pistil." },
  { id: "digestive", group: "biology", text: "Draw the human digestive system and label the mouth, stomach, small intestine and large intestine." },
  { id: "mitosis", group: "biology", text: "Show the stages of mitosis as a row of small drawings with a short label under each." },
  { id: "lungs", group: "biology", text: "Draw the lungs with the trachea, bronchi and an alveolus showing gas exchange." },
  { id: "food-web", group: "biology", text: "Draw a simple food web with grass, a rabbit, a mouse, a fox and an owl, using arrows for energy flow." },
  { id: "water-cycle", group: "earth", text: "Draw the water cycle with evaporation, condensation, precipitation and collection labelled." },
  { id: "right-triangle", group: "maths", text: "Explain what a right triangle is and draw one with the hypotenuse and the two legs labelled." },
  { id: "parabola", group: "maths", text: "Show me what the graph of y = x^2 looks like, with labelled axes and a few marked points." },
  { id: "sine", group: "maths", text: "Show me the graph of y = sin(x) from 0 to 2 pi with labelled axes." },
  { id: "circuit", group: "physics", text: "Draw a simple electric circuit with a battery, a switch, a bulb and wires, and label each part." },
  { id: "lever", group: "physics", text: "Draw a lever with the fulcrum, effort and load labelled." },
  // Candidates for a demo where the tutor explains with a picture.
  { id: "beam-fbd", group: "candidates", text: "I don't get free body diagrams. Draw one for a simply supported beam with a point load at midspan, with the supports and reaction forces labelled." },
  { id: "pythagoras", group: "candidates", text: "Can you show me with a picture why the Pythagorean theorem works for a right triangle with sides a, b and c?" },
  { id: "projectile", group: "candidates", text: "Draw the path of a ball thrown at an angle, with the launch angle, the highest point and the range labelled." },
  { id: "recursion-tree", group: "candidates", text: "Draw the recursion tree for T(n) = 2T(n/2) + n, showing the first three levels and the work done at each level." },
  { id: "refraction", group: "candidates", text: "Draw a ray of light passing from air into water, with the normal, the angle of incidence and the angle of refraction labelled." }
];

async function ask(text) {
  const started = Date.now();
  const res = await fetch(`${URL_BASE}/api/tutor`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(CODE ? { "x-access-code": CODE } : {}) },
    body: JSON.stringify({ text })
  });
  const data = await res.json().catch(() => null);
  const seconds = Number(((Date.now() - started) / 1000).toFixed(1));
  if (!res.ok || !data?.result) return { ok: false, seconds, error: data?.error || `HTTP ${res.status}`, model: data?.meta?.model || null };
  const reply = data.result.reply;
  return {
    ok: true,
    seconds,
    model: data.meta?.model || null,
    provider: data.meta?.provider || null,
    usage: data.meta?.usage || null,
    hint_level: data.result.hint_level,
    text: reply.text,
    drawing: reply.drawing || null,
    drawing_error: reply.drawing_error || null,
    diagram: reply.diagram || null
  };
}

async function main() {
  const prompts = PROMPTS.filter((p) => !ONLY || p.id.includes(ONLY) || p.group === ONLY);
  if (!prompts.length) {
    console.error(`No prompts match "${ONLY}". Ids: ${PROMPTS.map((p) => p.id).join(", ")}`);
    process.exit(1);
  }
  const results = [];
  for (const p of prompts) {
    process.stdout.write(`${p.id.padEnd(16)} `);
    let r;
    try {
      r = await ask(p.text);
    } catch (err) {
      r = { ok: false, seconds: 0, error: `server not reachable (${err.message})` };
    }
    results.push({ id: p.id, group: p.group, prompt: p.text, ...r });
    const drew = r.drawing ? `${r.drawing.shapes.length} shapes, ${r.drawing.texts.length} labels` : r.drawing_error ? "DRAWING REJECTED" : r.diagram ? "old-style diagram" : "no drawing";
    console.log(r.ok ? `${String(r.seconds).padStart(6)} s  ${drew}` : `FAILED  ${r.error}`);
    if (!r.ok && /No API keys|not configured|rate-limited|not reachable/i.test(r.error || "")) {
      console.error("Stopping: the server cannot answer right now.");
      break;
    }
  }

  const model = results.find((r) => r.model)?.model || "unknown";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const slug = (LABEL || model).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const run = { id: `${stamp}-${slug}`, label: LABEL || model, model, createdAt: new Date().toISOString(), results };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, `${run.id}.json`), JSON.stringify(run));
  const indexFile = path.join(OUT, "index.json");
  const index = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : [];
  index.push({ id: run.id, label: run.label, model: run.model, createdAt: run.createdAt, count: results.length });
  writeFileSync(indexFile, JSON.stringify(index, null, 1));

  const ok = results.filter((r) => r.ok);
  const drawn = ok.filter((r) => r.drawing);
  console.log(`\n${ok.length}/${results.length} answered, ${drawn.length} with a drawing, ${ok.filter((r) => r.drawing_error).length} drawings rejected, model ${model}`);
  if (ok.length) console.log(`average ${(ok.reduce((a, r) => a + r.seconds, 0) / ok.length).toFixed(1)} s per reply`);
  console.log(`Saved ${path.relative(ROOT, path.join(OUT, `${run.id}.json`))}\nView:  ${URL_BASE}/gallery.html`);
}

main();
