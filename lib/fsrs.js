// FSRS-5 spaced-repetition scheduler with the default weights. Pure functions, no I/O.
// Ratings: 1 Again, 2 Hard, 3 Good, 4 Easy. Times are ms since epoch.
export const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
  1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const DECAY = -0.5;
const FACTOR = 19 / 81;
const DAY = 86400000;
const MIN10 = 10 * 60 * 1000;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const R = (t, S) => Math.pow(1 + (FACTOR * t) / S, DECAY);
export const interval = (S, r) => (S / FACTOR) * (Math.pow(r, 1 / DECAY) - 1);
const S0 = (G) => W[G - 1];
const D0 = (G) => clamp(W[4] - Math.exp(W[5] * (G - 1)) + 1, 1, 10);
const nextD = (D, G) => clamp(W[7] * D0(4) + (1 - W[7]) * (D + ((-W[6] * (G - 3)) * (10 - D)) / 9), 1, 10);
const recallS = (D, S, r, G) => S * (Math.exp(W[8]) * (11 - D) * Math.pow(S, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1)
  * (G === 2 ? W[15] : 1) * (G === 4 ? W[16] : 1) + 1);
const forgetS = (D, S, r) => Math.min(S, W[11] * Math.pow(D, -W[12]) * (Math.pow(S + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r)));
const shortTermS = (S, G) => S * Math.exp(W[17] * (G - 3 + W[18]));

export function initCard() {
  return { state: "new", stability: null, difficulty: null, dueAt: null, lastReviewAt: null, reps: 0, lapses: 0 };
}

// Probability of recalling the card now (1 for a card that was never reviewed).
export function retrievability(card, now) {
  if (card.state === "new" || !card.lastReviewAt || !card.stability) return 1;
  return R(Math.max(0, now - card.lastReviewAt) / DAY, card.stability);
}

// Returns { card: next state, log: { rating, elapsedDays, stability, difficulty } } without touching the input.
export function schedule(card, rating, now, { retention = 0.9, maxIntervalDays = 365 } = {}) {
  const G = rating;
  const next = { ...card };
  let S;
  let D;
  let t = 0;
  const days = (S2) => clamp(Math.round(interval(S2, retention)), 1, maxIntervalDays);
  if (card.state === "new" || card.stability == null) {
    S = S0(G);
    D = D0(G);
    if (G === 1) {
      next.state = "learning";
      next.dueAt = now + MIN10;
    } else {
      next.state = "review";
      next.dueAt = now + days(S) * DAY;
    }
  } else {
    t = Math.max(0, now - card.lastReviewAt) / DAY;
    if (t < 1) {
      S = shortTermS(card.stability, G);
      D = nextD(card.difficulty, G);
    } else {
      const r = R(t, card.stability);
      D = nextD(card.difficulty, G);
      S = G === 1 ? forgetS(card.difficulty, card.stability, r) : recallS(card.difficulty, card.stability, r, G);
    }
    if (G === 1) {
      next.lapses = card.lapses + 1;
      next.state = "learning";
      next.dueAt = now + MIN10;
    } else {
      let d = days(S);
      const prev = card.dueAt && card.lastReviewAt ? Math.round((card.dueAt - card.lastReviewAt) / DAY) : 0;
      if (G === 2 && prev >= 1 && prev < d) d = prev;
      if (G === 4) d = Math.min(maxIntervalDays, Math.max(d, prev + 1));
      next.state = "review";
      next.dueAt = now + d * DAY;
    }
  }
  next.stability = S;
  next.difficulty = D;
  next.reps = card.reps + 1;
  next.lastReviewAt = now;
  return { card: next, log: { rating, elapsedDays: t, stability: S, difficulty: D } };
}
