// Exam slot planning: how many questions, on which topics, of which type, difficulty, points and time. Pure and seeded.
export function hashSeed(s) {
  let h = 1779033703 ^ String(s).length;
  for (let i = 0; i < String(s).length; i++) {
    h = Math.imul(h ^ String(s).charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}

// mulberry32
export function rng(seed) {
  let a = typeof seed === "number" ? seed >>> 0 : hashSeed(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const half = (v) => Math.round(v * 2) / 2;

// items: [{ key, weight }] -> picks one key
function pickWeighted(items, rand) {
  const total = items.reduce((a, i) => a + Math.max(0, i.weight), 0);
  if (total <= 0) return items[Math.floor(rand() * items.length)].key;
  let r = rand() * total;
  for (const i of items) {
    r -= Math.max(0, i.weight);
    if (r <= 0) return i.key;
  }
  return items.at(-1).key;
}

function sampleTopics(topics, count, rand) {
  const out = [];
  let pool = [...topics];
  while (out.length < count) {
    if (!pool.length) pool = [...topics];   // repeats only after every topic was used
    const id = pickWeighted(pool.map((t) => ({ key: t.id, weight: t.weight ?? 1 })), rand);
    out.push(topics.find((t) => t.id === id));
    pool = pool.filter((t) => t.id !== id);
  }
  return out;
}

// Prerequisites first when both are present; otherwise the sampled order is kept.
function orderByPrerequisites(list) {
  const present = new Set(list.map((t) => t.id));
  const placed = new Set();
  const rest = [...list];
  const out = [];
  while (rest.length) {
    let i = rest.findIndex((t) => (t.prerequisites || []).every((p) => !present.has(p) || placed.has(p) || p === t.id));
    if (i < 0) i = 0;   // a cycle: keep the order
    const [t] = rest.splice(i, 1);
    placed.add(t.id);
    out.push(t);
  }
  return out;
}

// Scales weights to a budget, rounded by `round`, remainder on the last slot.
function distribute(weights, budget, round) {
  const sum = weights.reduce((a, b) => a + b, 0) || weights.length;
  const norm = weights.map((w) => (sum === weights.length && !weights.some((x) => x > 0) ? 1 : w));
  const total = norm.reduce((a, b) => a + b, 0);
  const vals = norm.map((w) => round((w / total) * budget));
  const rest = round(budget - vals.reduce((a, b) => a + b, 0));
  vals[vals.length - 1] = round(vals.at(-1) + rest);
  return vals;
}

// planSlots({ profile, map, preset, topicId, difficulty, minutes, seed }) -> [slot]
export function planSlots({ profile, map, preset = "full", topicId = null, difficulty = "exam", minutes = null, seed = "seed" }) {
  const rand = rng(seed);
  const topics = map?.topics?.length ? map.topics : [{ id: null, name: "General", weight: 1, prerequisites: [] }];
  const structure = Array.isArray(profile.structure) ? profile.structure : [];

  let count;
  let budgetMin;
  let budgetPts;
  let quiz = false;
  if (preset === "topic") {
    count = 3; budgetMin = minutes ?? 45; budgetPts = 30;
  } else if (preset === "quiz") {
    count = 4; budgetMin = minutes ?? 15; budgetPts = 20; quiz = true;
  } else {
    count = Math.round((profile.questionCount.min + profile.questionCount.max) / 2);
    budgetMin = minutes ?? profile.durationMinutes;
    budgetPts = profile.totalPoints;
    if (minutes) count = clamp(Math.round((count * minutes) / profile.durationMinutes), 1, 12);
  }

  let chosen;
  if (preset === "topic") {
    const t = topics.find((x) => x.id === topicId) || topics[0];
    chosen = Array.from({ length: count }, () => t);
  } else {
    chosen = orderByPrerequisites(sampleTopics(topics, count, rand));
  }

  const useStructure = preset === "full" && structure.length >= count;
  const typeItems = Object.entries(profile.typeMix || { computation: 1 })
    .filter(([t]) => !quiz || ["conceptual", "computation", "multiple_choice"].includes(t))
    .map(([key, weight]) => ({ key, weight }));
  const shift = difficulty === "easier" ? -1 : difficulty === "harder" ? 1 : 0;

  const slots = chosen.map((t, i) => {
    const s = useStructure ? structure[i] : null;
    const type = s?.type || pickWeighted(typeItems.length ? typeItems : [{ key: "computation", weight: 1 }], rand);
    const base = Math.round(s?.difficulty ?? profile.difficultyMean ?? 3);
    return {
      index: i, topicId: t.id, topicName: t.name, type,
      difficulty: clamp(base + shift + (quiz ? -1 : 0), 1, 5),
      subparts: quiz ? 1 : clamp(Math.round(s?.subparts ?? profile.subpartsTypical ?? 2), 1, 5)
    };
  });

  const w = (key) => slots.map((_, i) => (useStructure && structure[i]?.[key] > 0 ? structure[i][key] : 1));
  const points = distribute(w("points"), budgetPts, half);
  const mins = distribute(w("minutes"), budgetMin, Math.round);
  const fr = profile.language !== "en";
  return slots.map((s, i) => ({
    ...s, points: points[i], minutes: mins[i],
    label: quiz ? `Q${i + 1}` : `${fr ? "Exercice" : "Question"} ${i + 1}`
  }));
}
