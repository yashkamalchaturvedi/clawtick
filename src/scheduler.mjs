// The clock. `clawtick run` and the dashboard both drive checks through this,
// so there is one answer to "when does it next look at the price".
//
// Three things it does that a bare setInterval does not:
//
//   jitter    each sleep is the interval ±10%, so a dozen copies of this on a
//             dozen machines do not all hit CoinMarketCap on the minute.
//   backoff   a retryable failure (429, 5xx, a timeout) doubles the wait, up
//             to 8×, and a success resets it. A spent credit allowance stops
//             costing requests instead of hammering the limit.
//   drift     the next sleep is measured from the end of the check, so a slow
//             check does not stack the next one on top of it.

import { ClawtickError } from "./errors.mjs";

/** "45s", "5m", "2h", or a bare number of minutes. */
export function parseInterval(input, fallbackMs = 5 * 60_000) {
  if (input === undefined || input === null || input === "") return fallbackMs;
  const text = String(input).trim().toLowerCase();
  const m = /^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)?$/.exec(text);
  if (!m) throw new ClawtickError(`"${input}" is not an interval. Use 30s, 5m or 1h.`);
  const n = Number(m[1]);
  const unit = m[2] ?? "m";
  const ms = unit.startsWith("s") ? n * 1000 : unit.startsWith("h") ? n * 3_600_000 : n * 60_000;
  if (ms < 15_000) {
    throw new ClawtickError(
      `${text} is faster than CoinMarketCap updates prices (15s) and would waste credits. Use 30s or more.`,
    );
  }
  return Math.round(ms);
}

export const MAX_BACKOFF_FACTOR = 8;

/** Interval ±10%, so repeated runs do not land on the same second. */
export function jitter(ms, random = Math.random) {
  return Math.round(ms * (0.9 + random() * 0.2));
}

/**
 * Run `check` now and then every `intervalMs` until stopped.
 *
 * Returns a handle: { stop(), next(), state }. `onResult` and `onError` are
 * where the CLI prints and the dashboard records; the loop itself prints
 * nothing, so the same code serves both.
 */
export function startScheduler({
  intervalMs,
  check,
  onResult = () => {},
  onError = () => {},
  immediate = true,
  random = Math.random,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (typeof check !== "function") throw new ClawtickError("startScheduler needs a check function");

  let timer = null;
  let stopped = false;
  let running = false;
  const state = {
    intervalMs,
    backoffFactor: 1,
    runs: 0,
    failures: 0,
    consecutiveFailures: 0,
    startedAt: new Date().toISOString(),
    lastRunAt: null,
    lastError: null,
    nextRunAt: null,
  };

  const schedule = (waitMs) => {
    if (stopped) return;
    state.nextRunAt = new Date(Date.now() + waitMs).toISOString();
    timer = setTimer(tick, waitMs);
    // A pending check must not hold the process open on its own.
    timer?.unref?.();
  };

  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const result = await check();
      state.runs += 1;
      state.lastRunAt = new Date().toISOString();
      state.lastError = null;
      state.consecutiveFailures = 0;
      state.backoffFactor = 1;
      onResult(result, state);
    } catch (err) {
      state.failures += 1;
      state.consecutiveFailures += 1;
      state.lastRunAt = new Date().toISOString();
      state.lastError = { message: err?.message ?? String(err), at: state.lastRunAt };
      // Only slow down for failures that another attempt could fix.
      if (err?.retryable) state.backoffFactor = Math.min(state.backoffFactor * 2, MAX_BACKOFF_FACTOR);
      onError(err, state);
    } finally {
      running = false;
      schedule(jitter(state.intervalMs * state.backoffFactor, random));
    }
  }

  if (immediate) queueMicrotask(tick);
  else schedule(jitter(intervalMs, random));

  return {
    state,
    get nextRunAt() {
      return state.nextRunAt;
    },
    /** Run a check right now, resetting the timer. */
    next() {
      if (timer) clearTimer(timer);
      return tick();
    },
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
    },
  };
}
