// FSRS-5 scheduler.
import { test } from "node:test";
import assert from "node:assert/strict";
import { initCard, schedule, retrievability, W, R } from "../lib/fsrs.js";

const DAY = 86400000;
const T0 = Date.UTC(2026, 0, 1, 12);

test("a new card rated Good gets S = w[2], D0(3) and is due in 3 days", () => {
  const { card, log } = schedule(initCard(), 3, T0);
  assert.equal(card.stability, W[2]);
  assert.ok(Math.abs(card.difficulty - (W[4] - Math.exp(W[5] * 2) + 1)) < 1e-9);
  assert.equal(card.state, "review");
  assert.equal(card.dueAt, T0 + 3 * DAY);
  assert.equal(card.reps, 1);
  assert.equal(log.rating, 3);
});

test("Again on a new card goes to learning, due in 10 minutes", () => {
  const { card } = schedule(initCard(), 1, T0);
  assert.equal(card.state, "learning");
  assert.equal(card.dueAt, T0 + 10 * 60 * 1000);
});

test("a Good review after exactly S days has R about 0.9 and raises stability", () => {
  const first = schedule(initCard(), 3, T0).card;
  const at = T0 + first.stability * DAY;
  assert.ok(Math.abs(retrievability(first, at) - 0.9) < 1e-6);
  const next = schedule(first, 3, at).card;
  assert.ok(next.stability > first.stability);
});

test("Again after the interval adds a lapse and does not raise stability", () => {
  const first = schedule(initCard(), 3, T0).card;
  const later = T0 + 5 * DAY;
  const next = schedule(first, 1, later).card;
  assert.equal(next.lapses, 1);
  assert.equal(next.state, "learning");
  assert.ok(next.stability <= first.stability);
});

test("a same-day review uses the short-term formula", () => {
  const first = schedule(initCard(), 3, T0).card;
  const next = schedule(first, 3, T0 + 3600000).card;
  assert.ok(Math.abs(next.stability - first.stability * Math.exp(W[17] * (3 - 3 + W[18]))) < 1e-9);
});

test("difficulty stays within [1, 10] and intervals within the maximum over 100 random ratings", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let card = initCard();
  let now = T0;
  for (let i = 0; i < 100; i++) {
    card = schedule(card, 1 + Math.floor(rnd() * 4), now, { maxIntervalDays: 365 }).card;
    assert.ok(card.difficulty >= 1 && card.difficulty <= 10);
    assert.ok(card.dueAt - now <= 365 * DAY);
    now = card.dueAt;
  }
});

test("Hard <= Good <= Easy intervals for the same state", () => {
  const first = schedule(initCard(), 3, T0).card;
  const at = T0 + 4 * DAY;
  const [h, g, e] = [2, 3, 4].map((r) => schedule(first, r, at).card.dueAt);
  assert.ok(h <= g && g <= e);
  assert.ok(R(4, first.stability) < 1);
});
