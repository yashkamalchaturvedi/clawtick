import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAll } from "../src/engine.mjs";
import { parseWatch, watchId } from "../src/rules.mjs";

const watchOf = (over) => {
  const parsed = parseWatch({ symbol: "BTC", rule: "below", threshold: 60000, cooldownMinutes: 0, ...over });
  return { id: watchId(parsed), ...parsed, createdAt: new Date(0).toISOString() };
};

const sample = (price, change = null) => ({ BTC: { symbol: "BTC", name: "Bitcoin", price, percentChange24h: change, lastUpdated: "x" } });

test("a price walking through the threshold fires exactly once", () => {
  const watch = watchOf({ hysteresisPct: 0 });
  let state = {};
  const fired = [];
  // down through 60000, along the bottom, then back up and down again
  for (const [i, price] of [61000, 60500, 59900, 59000, 58500, 61000, 59000].entries()) {
    const result = evaluateAll([watch], sample(price), state, i * 60_000);
    state = result.nextState;
    fired.push(result.counts.fired);
  }
  assert.deepEqual(fired, [0, 0, 1, 0, 0, 0, 1], "one alert per crossing, not per check");
  assert.equal(state[watch.id].firedCount, 2);
});

test("an alert record says what happened, where it came from, and what it was before", () => {
  const watch = watchOf({ note: "re-entry level" });
  const first = evaluateAll([watch], sample(61000, 1.2), {}, 0);
  const second = evaluateAll([watch], sample(59000, -4.5), first.nextState, 60_000, { source: "coinmarketcap v3" });

  assert.equal(second.alerts.length, 1);
  const alert = second.alerts[0];
  assert.match(alert.sentence, /^BTC fell below 60000 USD \(now 59000 USD\)$/);
  assert.equal(alert.condition, "BTC falls below 60000 USD");
  assert.equal(alert.watchId, watch.id);
  assert.equal(alert.previousReading, 61000, "the alert carries the reading from the check before it");
  assert.equal(alert.price, 59000);
  assert.equal(alert.percentChange24h, -4.5);
  assert.equal(alert.note, "re-entry level");
  assert.equal(alert.source, "coinmarketcap v3");
  assert.equal(alert.acknowledgedAt, null);
  assert.match(alert.id, /^al_[0-9a-z]+_btc-below-60000$/);
});

test("a paused watch is reported but never evaluated", () => {
  const watch = watchOf({ enabled: false });
  const result = evaluateAll([watch], sample(1), {}, 0);
  assert.equal(result.counts.disabled, 1);
  assert.equal(result.counts.fired, 0);
  assert.equal(result.alerts.length, 0);
  assert.equal(result.rows[0].outcome, "disabled");
  assert.equal(result.nextState[watch.id], undefined, "a paused watch gains no state");
});

test("a held crossing is counted and remembered, not silently dropped", () => {
  const watch = watchOf({ cooldownMinutes: 60 });
  const first = evaluateAll([watch], sample(59000), {}, 0);
  assert.equal(first.counts.fired, 1);

  // back up, then down again inside the cooldown
  const up = evaluateAll([watch], sample(62000), first.nextState, 10 * 60_000);
  const again = evaluateAll([watch], sample(59000), up.nextState, 20 * 60_000);
  assert.equal(again.counts.fired, 0);
  assert.equal(again.counts.held, 1);
  assert.equal(again.nextState[watch.id].suppressedCount, 1);
  assert.equal(again.alerts.length, 0);
});

test("one missing symbol does not stop the other watches", () => {
  const btc = watchOf({});
  const sol = watchOf({ symbol: "SOL", rule: "above", threshold: 100 });
  const result = evaluateAll([btc, sol], sample(59000), {}, 0);
  assert.equal(result.counts.fired, 1);
  assert.equal(result.counts.stale, 1);
  assert.equal(result.rows.find((r) => r.watch.symbol === "SOL").outcome, "stale");
});

test("a 24h-change watch reads the change, not the price", () => {
  const watch = watchOf({ rule: "down", threshold: 5 });
  const quiet = evaluateAll([watch], sample(1000, -4.9), {}, 0);
  assert.equal(quiet.counts.fired, 0);
  const loud = evaluateAll([watch], sample(1000, -5.1), quiet.nextState, 60_000);
  assert.equal(loud.counts.fired, 1);
  assert.equal(loud.alerts[0].reading, -5.1);
  assert.equal(loud.alerts[0].unit, "percent");
});
