import { test } from "node:test";
import assert from "node:assert/strict";
import { boundaryOf, evaluate, gapPercent, parseWatch, rearmMargin, ruleSentence, watchId } from "../src/rules.mjs";

const make = (over = {}) => parseWatch({ symbol: "BTC", rule: "below", threshold: 60000, cooldownMinutes: 0, ...over });

test("parseWatch normalises the things people actually type", () => {
  const w = parseWatch({ symbol: " btc ", rule: "BELOW", threshold: "60,000" });
  assert.equal(w.symbol, "BTC");
  assert.equal(w.rule, "below");
  assert.equal(w.threshold, 60000);
  assert.equal(w.quote, "USD");
  assert.equal(parseWatch({ symbol: "eth", rule: "down", threshold: "5%" }).threshold, 5);
  assert.equal(parseWatch({ symbol: "btc", rule: "above", threshold: "$72000" }).threshold, 72000);
});

test("parseWatch refuses junk", () => {
  assert.throws(() => parseWatch({ symbol: "bit coin", rule: "below", threshold: 1 }), /ticker symbol/);
  assert.throws(() => parseWatch({ symbol: "BTC", rule: "sideways", threshold: 1 }), /rule must be/);
  assert.throws(() => parseWatch({ symbol: "BTC", rule: "below", threshold: "-5" }), /positive number/);
  assert.throws(() => parseWatch({ symbol: "BTC", rule: "below", threshold: "0" }), /positive number/);
  assert.throws(() => parseWatch({ symbol: "BTC", rule: "up", threshold: "400" }), /not a useful threshold/);
  assert.throws(() => parseWatch({ symbol: "BTC", rule: "below", threshold: 1, hysteresisPct: 80 }), /between 0 and 50/);
});

test("a percentage rule's boundary carries the sign; a price rule's does not", () => {
  assert.equal(boundaryOf(make({ rule: "above", threshold: 75000 })), 75000);
  assert.equal(boundaryOf(make({ rule: "below", threshold: 60000 })), 60000);
  assert.equal(boundaryOf(make({ rule: "up", threshold: 5 })), 5);
  assert.equal(boundaryOf(make({ rule: "down", threshold: 5 })), -5);
});

test("ids and sentences are stable and readable", () => {
  assert.equal(watchId(make({ rule: "above", threshold: 75000 })), "btc-above-75000");
  assert.equal(watchId(make({ rule: "down", threshold: 5 })), "btc-down-5pct");
  assert.equal(ruleSentence(make({ rule: "below", threshold: 60000 })), "BTC falls below 60000 USD");
  assert.equal(ruleSentence(make({ rule: "up", threshold: 5 })), "BTC is up more than 5% in 24h");
});

test("a watch fires on the crossing and then goes quiet", () => {
  const w = make();
  assert.equal(evaluate(w, { price: 61000 }, {}, 0).outcome, "wait");

  const fired = evaluate(w, { price: 59500 }, {}, 0);
  assert.equal(fired.outcome, "fire");
  assert.equal(fired.fired, true);
  assert.equal(fired.nextState, "triggered");

  // Still below: the edge has already been reported, so nothing more is said.
  const after = evaluate(w, { price: 55000 }, { state: "triggered", lastFiredAt: new Date(0).toISOString() }, 1000);
  assert.equal(after.outcome, "still");
  assert.equal(after.fired, false);
});

test("re-arming needs the hysteresis margin, not a touch of the line", () => {
  const w = make({ hysteresisPct: 1 }); // 1% of 60000 = 600
  const prior = { state: "triggered", lastFiredAt: null };
  assert.equal(rearmMargin(w), 600);

  // Back above the threshold but inside the band: still quiet, still triggered.
  assert.equal(evaluate(w, { price: 60300 }, prior, 0).outcome, "still");
  // Clear of the band: re-armed, and still no alert for re-arming.
  const rearmed = evaluate(w, { price: 60900 }, prior, 0);
  assert.equal(rearmed.outcome, "rearm");
  assert.equal(rearmed.nextState, "armed");
  assert.equal(rearmed.fired, false);
});

test("the cooldown holds a second crossing and lets the next one through", () => {
  const w = make({ cooldownMinutes: 60 });
  const firedAt = new Date("2026-12-14T00:00:00Z").toISOString();
  const prior = { state: "armed", lastFiredAt: firedAt };

  const tooSoon = evaluate(w, { price: 59000 }, prior, Date.parse("2026-12-14T00:30:00Z"));
  assert.equal(tooSoon.outcome, "hold");
  assert.equal(tooSoon.fired, false);
  assert.equal(tooSoon.nextState, "armed", "a held crossing must stay armed so it can fire later");
  assert.equal(tooSoon.cooldownRemainingMs, 30 * 60_000);

  const later = evaluate(w, { price: 59000 }, prior, Date.parse("2026-12-14T01:30:00Z"));
  assert.equal(later.outcome, "fire");
});

test("a sample with no usable reading is stale, not a crossing", () => {
  const w = make();
  assert.equal(evaluate(w, {}, {}, 0).outcome, "stale");
  assert.equal(evaluate(w, { price: null }, {}, 0).outcome, "stale");
  // A percentage rule needs the 24h change, not the price.
  assert.equal(evaluate(make({ rule: "down", threshold: 5 }), { price: 100 }, {}, 0).outcome, "stale");
});

test("the gap is a percentage of a price threshold and points on a 24h one", () => {
  const price = make({ rule: "below", threshold: 60000 });
  assert.equal(gapPercent(price, 61200).toFixed(2), "2.00"); // 2% above the line
  assert.equal(gapPercent(price, 59400).toFixed(2), "-1.00"); // 1% past it

  const change = make({ rule: "down", threshold: 5 });
  assert.equal(gapPercent(change, -3).toFixed(2), "2.00"); // 2 points to go
  assert.equal(gapPercent(change, -6).toFixed(2), "-1.00"); // 1 point past
});

test("percentage rules floor their re-arm margin so small thresholds still work", () => {
  assert.equal(rearmMargin(make({ rule: "down", threshold: 1, hysteresisPct: 0.25 })), 0.05);
});
