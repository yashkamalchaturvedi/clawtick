// The alert logic, kept pure: no clock, no network, no filesystem. Everything
// it needs arrives as an argument, so the same code runs in the CLI, in the
// dashboard's demo mode inside a page, and in the tests.
//
// Four rules, reduced to one shape
// ───────────────────────────────
// Each rule becomes a *boundary* and a *direction* on one reading:
//
//   above 75000   price,     boundary  75000, direction +1   fires when price >  75000
//   below 60000   price,     boundary  60000, direction -1   fires when price <  60000
//   up 5%         24h change, boundary  +5,   direction +1   fires when change >  +5
//   down 5%       24h change, boundary  -5,   direction -1   fires when change <  -5
//
// so there is one comparison in the engine instead of four.
//
// Why a state machine and not just "price < threshold"
// ────────────────────────────────────────────────────
// A watch is *edge triggered*. "BTC below 60000" is interesting the moment it
// becomes true, not once every five minutes for the rest of the week, so a
// watch that fires moves to `triggered` and stays quiet until the price comes
// back. Two guards keep a price sitting exactly on the boundary from rattling:
//
//   hysteresis  re-arming needs the reading to come back past the boundary by
//               a margin, not merely to touch it.
//   cooldown    after firing, a watch will not fire again for N minutes even
//               if it re-arms and crosses again.
//
// Both are per-watch, and both are visible in the dashboard, because an alert
// you did not get is as important as one you did.

import { ClawtickError } from "./errors.mjs";

/** How a rule reads a price sample, and which way it has to go to fire. */
export const RULES = {
  above: { reads: "price", direction: 1, unit: "price", phrase: "rises above" },
  below: { reads: "price", direction: -1, unit: "price", phrase: "falls below" },
  up: { reads: "percentChange24h", direction: 1, unit: "percent", phrase: "is up more than" },
  down: { reads: "percentChange24h", direction: -1, unit: "percent", phrase: "is down more than" },
};

export const RULE_NAMES = Object.keys(RULES);

export const DEFAULT_COOLDOWN_MINUTES = 60;
export const DEFAULT_HYSTERESIS_PCT = 0.25;

/** The boundary a rule compares against, signed for the percentage rules. */
export function boundaryOf(watch) {
  const rule = RULES[watch.rule];
  if (!rule) throw new ClawtickError(`unknown rule "${watch.rule}"`);
  if (rule.unit === "percent") return rule.direction * Math.abs(watch.threshold);
  return watch.threshold;
}

/** The number this watch cares about, pulled out of a price sample. */
export function readingOf(watch, sample) {
  const rule = RULES[watch.rule];
  if (!rule) throw new ClawtickError(`unknown rule "${watch.rule}"`);
  const value = sample?.[rule.reads];
  return Number.isFinite(value) ? value : null;
}

/**
 * How far the reading still has to travel, signed so that a positive number
 * always means "not there yet" and a negative one means "past the line".
 *
 * The unit follows the rule, because a percentage of a percentage is a trap:
 * a price rule gives a percentage of the threshold ("2.4% to go"), and a 24h
 * change rule gives percentage points ("1.01pp to go").
 */
export function gapPercent(watch, reading) {
  const boundary = boundaryOf(watch);
  if (reading === null) return null;
  const rule = RULES[watch.rule];
  if (rule.unit === "percent") return (boundary - reading) * rule.direction;
  if (boundary === 0) return null;
  return ((boundary - reading) / Math.abs(boundary)) * 100 * rule.direction;
}

/** The margin a reading must clear to re-arm a triggered watch. */
export function rearmMargin(watch) {
  const pct = Number.isFinite(watch.hysteresisPct) ? watch.hysteresisPct : DEFAULT_HYSTERESIS_PCT;
  const boundary = boundaryOf(watch);
  const margin = (Math.abs(boundary) * pct) / 100;
  // A percentage rule's boundary can be small (down 1%), where a proportional
  // margin rounds to nothing. Floor it at a twentieth of a percentage point.
  return RULES[watch.rule].unit === "percent" ? Math.max(margin, 0.05) : margin;
}

export function cooldownMs(watch) {
  const minutes = Number.isFinite(watch.cooldownMinutes) ? watch.cooldownMinutes : DEFAULT_COOLDOWN_MINUTES;
  return Math.max(0, minutes) * 60_000;
}

/**
 * Decide what one watch does about one sample.
 *
 * `prior` is that watch's runtime state from the last check
 * ({ state, lastFiredAt }); `now` is epoch milliseconds. Nothing is written
 * here — the caller applies `nextState` and logs `fired`.
 *
 * outcome is one of:
 *   fire      the condition just became true and the watch may speak  → alert
 *   hold      the condition became true inside the cooldown window    → suppressed
 *   still     already triggered and still true                        → silence
 *   rearm     came back past the boundary by the margin               → re-armed
 *   wait      not true, nothing to do
 *   stale     no usable reading in the sample
 */
export function evaluate(watch, sample, prior = {}, now = Date.now()) {
  const rule = RULES[watch.rule];
  if (!rule) throw new ClawtickError(`unknown rule "${watch.rule}"`);

  const boundary = boundaryOf(watch);
  const reading = readingOf(watch, sample);
  const state = prior.state === "triggered" ? "triggered" : "armed";
  const base = {
    reading,
    boundary,
    direction: rule.direction,
    unit: rule.unit,
    gapPct: gapPercent(watch, reading),
    state,
    nextState: state,
    met: false,
    fired: false,
    cooldownRemainingMs: 0,
    outcome: "wait",
  };

  if (reading === null) return { ...base, outcome: "stale" };

  const met = rule.direction > 0 ? reading > boundary : reading < boundary;
  const margin = rearmMargin(watch);
  const backPastBoundary =
    rule.direction > 0 ? reading < boundary - margin : reading > boundary + margin;

  if (state === "triggered") {
    if (met) return { ...base, met: true, outcome: "still" };
    if (backPastBoundary) return { ...base, nextState: "armed", margin, outcome: "rearm" };
    // Inside the hysteresis band: no longer true, but not far enough back to
    // trust it. Stay triggered so a price hovering on the line stays quiet.
    return { ...base, margin, outcome: "still" };
  }

  if (!met) return { ...base, margin, outcome: "wait" };

  const since = prior.lastFiredAt ? now - new Date(prior.lastFiredAt).getTime() : Infinity;
  const cool = cooldownMs(watch);
  if (since < cool) {
    // Crossed again too soon. Stay armed: when the cooldown runs out and the
    // condition still holds, the next check fires it.
    return { ...base, met: true, cooldownRemainingMs: cool - since, outcome: "hold" };
  }

  return { ...base, met: true, fired: true, nextState: "triggered", outcome: "fire" };
}

/** "BTC rises above 75000" — the rule as a sentence, no formatting applied. */
export function ruleSentence(watch) {
  const rule = RULES[watch.rule];
  if (!rule) return `${watch.symbol} ${watch.rule} ${watch.threshold}`;
  const amount =
    rule.unit === "percent"
      ? `${Math.abs(watch.threshold)}% in 24h`
      : `${watch.threshold} ${watch.quote ?? "USD"}`;
  return `${watch.symbol} ${rule.phrase} ${amount}`;
}

// ── parsing and validation ───────────────────────────────────────────────────

const SYMBOL_RE = /^[A-Z0-9]{1,20}$/;

/** Turn CLI or form input into a stored watch. Throws ClawtickError on junk. */
export function parseWatch(input = {}) {
  const symbol = String(input.symbol ?? "").trim().toUpperCase();
  if (!SYMBOL_RE.test(symbol)) {
    throw new ClawtickError(
      `"${input.symbol ?? ""}" is not a ticker symbol. Use the CoinMarketCap symbol, e.g. BTC or ETH.`,
    );
  }

  const rule = String(input.rule ?? "").trim().toLowerCase();
  if (!RULES[rule]) {
    throw new ClawtickError(`rule must be one of ${RULE_NAMES.join(", ")} — got "${input.rule ?? ""}"`);
  }

  const raw = String(input.threshold ?? "").trim().replace(/[,_$]/g, "").replace(/%$/, "");
  const threshold = Number(raw);
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new ClawtickError(`"${input.threshold ?? ""}" is not a positive number`);
  }
  if (RULES[rule].unit === "percent" && threshold > 100) {
    throw new ClawtickError(`a 24h move of ${threshold}% is not a useful threshold`);
  }

  const quote = String(input.quote ?? "USD").trim().toUpperCase();
  if (!SYMBOL_RE.test(quote)) throw new ClawtickError(`"${input.quote}" is not a currency symbol`);

  const cooldownMinutes = numberOr(input.cooldownMinutes, DEFAULT_COOLDOWN_MINUTES, "cooldown");
  const hysteresisPct = numberOr(input.hysteresisPct, DEFAULT_HYSTERESIS_PCT, "hysteresis");
  if (cooldownMinutes < 0) throw new ClawtickError("cooldown cannot be negative");
  if (hysteresisPct < 0 || hysteresisPct > 50) throw new ClawtickError("hysteresis must be between 0 and 50 percent");

  const note = String(input.note ?? "").trim().slice(0, 200);

  return {
    symbol,
    rule,
    threshold,
    quote,
    cooldownMinutes,
    hysteresisPct,
    note,
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
  };
}

function numberOr(value, fallback, what) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new ClawtickError(`${what} must be a number, got "${value}"`);
  return n;
}

/** A short, stable, human-readable id: btc-above-75000. */
export function watchId(watch) {
  const amount = RULES[watch.rule].unit === "percent" ? `${Math.abs(watch.threshold)}pct` : trimNumber(watch.threshold);
  return `${watch.symbol}-${watch.rule}-${amount}`.toLowerCase();
}

function trimNumber(n) {
  return String(n).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}
