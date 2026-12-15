// The clock. Everything here runs on an injected timer and an injected random,
// so the suite never sleeps and never depends on wall time.

import assert from "node:assert/strict";
import test from "node:test";

import { MAX_BACKOFF_FACTOR, jitter, parseInterval, startScheduler } from "../src/scheduler.mjs";

test("parseInterval accepts the three units and a bare number of minutes", () => {
  assert.equal(parseInterval("30s"), 30_000);
  assert.equal(parseInterval("5m"), 300_000);
  assert.equal(parseInterval("1h"), 3_600_000);
  assert.equal(parseInterval("90 seconds"), 90_000);
  assert.equal(parseInterval("5"), 300_000, "no unit means minutes");
  assert.equal(parseInterval(""), 5 * 60_000, "empty falls back");
  assert.equal(parseInterval(undefined, 42), 42);
});

test("parseInterval refuses an interval faster than the feed updates", () => {
  // CoinMarketCap refreshes prices every 15s on the free plan, so anything
  // under that buys nothing and spends a credit doing it.
  assert.throws(() => parseInterval("10s"), /faster than CoinMarketCap/);
  assert.throws(() => parseInterval("0.1m"), /faster than CoinMarketCap/);
  assert.doesNotThrow(() => parseInterval("15s"));
});

test("parseInterval refuses what is not an interval at all", () => {
  assert.throws(() => parseInterval("banana"), /not an interval/);
  assert.throws(() => parseInterval("5 fortnights"), /not an interval/);
  assert.throws(() => parseInterval("-5m"), /not an interval/);
});

test("jitter stays inside ±10% and is exact at the ends", () => {
  assert.equal(jitter(60_000, () => 0), 54_000);
  assert.equal(jitter(60_000, () => 1), 66_000);
  assert.equal(jitter(60_000, () => 0.5), 60_000);
  for (let i = 0; i < 200; i++) {
    const ms = jitter(60_000);
    assert.ok(ms >= 54_000 && ms <= 66_000, `${ms} is outside the band`);
  }
});

/** A scheduler on a hand-cranked clock: nothing runs until `fire()` is called. */
function harness(options = {}) {
  let pending = null;
  const handle = startScheduler({
    intervalMs: 60_000,
    random: () => 0.5, // jitter becomes the identity, so the waits are exact
    immediate: false,
    setTimer: (fn, ms) => {
      pending = { fn, ms };
      return { unref() {} };
    },
    clearTimer: () => {
      pending = null;
    },
    ...options,
  });
  return {
    handle,
    get pending() {
      return pending;
    },
    async fire() {
      const due = pending;
      assert.ok(due, "nothing was scheduled");
      pending = null;
      await due.fn();
    },
  };
}

test("a retryable failure doubles the wait, a success resets it", async () => {
  let failing = true;
  const h = harness({
    check: async () => {
      if (failing) {
        const err = new Error("429 from the feed");
        err.retryable = true;
        throw err;
      }
      return { ok: true };
    },
  });

  assert.equal(h.pending.ms, 60_000, "the first sleep is the plain interval");

  await h.fire();
  assert.equal(h.handle.state.backoffFactor, 2);
  assert.equal(h.pending.ms, 120_000);

  await h.fire();
  assert.equal(h.handle.state.backoffFactor, 4);
  assert.equal(h.pending.ms, 240_000);

  failing = false;
  await h.fire();
  assert.equal(h.handle.state.backoffFactor, 1, "a good check clears the penalty");
  assert.equal(h.pending.ms, 60_000);
  assert.equal(h.handle.state.runs, 1);
  assert.equal(h.handle.state.failures, 2);
  assert.equal(h.handle.state.lastError, null);
  h.handle.stop();
});

test("the backoff is capped, so a long outage still checks hourly-ish", async () => {
  const h = harness({
    check: async () => {
      const err = new Error("503");
      err.retryable = true;
      throw err;
    },
  });
  for (let i = 0; i < 8; i++) await h.fire();
  assert.equal(h.handle.state.backoffFactor, MAX_BACKOFF_FACTOR);
  assert.equal(h.pending.ms, 60_000 * MAX_BACKOFF_FACTOR);
  h.handle.stop();
});

test("a failure another attempt cannot fix does not slow the loop down", async () => {
  // A bad API key is not going to fix itself, but backing off would hide the
  // error for an hour. The interval stays put and onError does the telling.
  const seen = [];
  const h = harness({
    check: async () => {
      throw Object.assign(new Error("API_KEY_INVALID"), { retryable: false });
    },
    onError: (err) => seen.push(err.message),
  });
  await h.fire();
  await h.fire();
  assert.equal(h.handle.state.backoffFactor, 1);
  assert.equal(h.pending.ms, 60_000);
  assert.deepEqual(seen, ["API_KEY_INVALID", "API_KEY_INVALID"]);
  assert.match(h.handle.state.lastError.message, /API_KEY_INVALID/);
  h.handle.stop();
});

test("next() checks now and stop() ends the loop", async () => {
  let runs = 0;
  const h = harness({ check: async () => ++runs });
  await h.handle.next();
  assert.equal(runs, 1);
  assert.ok(h.pending, "a fresh sleep is queued after a manual check");

  h.handle.stop();
  assert.equal(h.pending, null, "stop clears the pending timer");
  await h.handle.next().catch(() => {});
  assert.equal(h.pending, null, "a stopped scheduler never re-arms");
});

test("immediate:true runs a check without waiting for the first interval", async () => {
  let runs = 0;
  const h = harness({ immediate: true, check: async () => ++runs });
  await new Promise((resolve) => queueMicrotask(resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runs, 1);
  h.handle.stop();
});

test("startScheduler insists on something to run", () => {
  assert.throws(() => startScheduler({ intervalMs: 60_000 }), /needs a check function/);
});
