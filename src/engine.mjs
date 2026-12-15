// One check cycle: take the watch list and a set of price samples, decide what
// each watch does, and turn the ones that fired into alert records.
//
// Pure and browser-safe — it takes the clock as an argument and writes
// nothing — so the tests drive whole price sequences through it, and the
// dashboard's demo mode runs the real engine over fake prices rather than
// faking the engine. Reading prices and persisting the result is
// src/check.mjs's job.

import { evaluate, ruleSentence, RULES } from "./rules.mjs";

/** A watch that has never been checked. */
export function stateOf(state, id) {
  return (
    state[id] ?? {
      state: "armed",
      lastFiredAt: null,
      lastReading: null,
      lastPrice: null,
      lastCheckedAt: null,
      firedCount: 0,
      suppressedCount: 0,
    }
  );
}

/** What the engine did to one watch, in the past tense, for the alert record. */
function firedSentence(watch, decision) {
  const rule = RULES[watch.rule];
  const past = { above: "rose above", below: "fell below", up: "is up more than", down: "is down more than" }[watch.rule];
  const amount =
    rule.unit === "percent" ? `${Math.abs(watch.threshold)}% in 24h` : `${watch.threshold} ${watch.quote}`;
  const at = rule.unit === "percent" ? `(now ${fmtPct(decision.reading)})` : `(now ${trim(decision.reading)} ${watch.quote})`;
  return `${watch.symbol} ${past} ${amount} ${at}`;
}

const trim = (n) => (n === null ? "?" : Number(n.toFixed(n >= 100 ? 2 : 6)).toString());
const fmtPct = (n) => (n === null ? "?" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`);

/**
 * Run every enabled watch against the samples.
 *
 * Returns:
 *   rows       one per watch, for display: watch, sample, decision
 *   alerts     the records for watches that fired, newest-first order
 *   nextState  the state object to persist
 *   counts     { fired, held, rearmed, armed, triggered, stale }
 */
export function evaluateAll(watches, samples, state = {}, now = Date.now(), meta = {}) {
  const at = new Date(now).toISOString();
  const rows = [];
  const alerts = [];
  const nextState = { ...state };
  const counts = { fired: 0, held: 0, rearmed: 0, armed: 0, triggered: 0, stale: 0, disabled: 0 };

  for (const watch of watches) {
    const prior = stateOf(state, watch.id);
    if (!watch.enabled) {
      counts.disabled += 1;
      rows.push({ watch, sample: samples[watch.symbol] ?? null, decision: null, prior, outcome: "disabled" });
      continue;
    }

    const sample = samples[watch.symbol] ?? null;
    const decision = evaluate(watch, sample ?? {}, prior, now);

    const entry = {
      ...prior,
      state: decision.nextState,
      lastReading: decision.reading ?? prior.lastReading,
      lastPrice: sample?.price ?? prior.lastPrice,
      lastCheckedAt: at,
    };

    if (decision.outcome === "fire") {
      counts.fired += 1;
      entry.lastFiredAt = at;
      entry.firedCount = (prior.firedCount ?? 0) + 1;
      alerts.push({
        id: `al_${new Date(now).getTime().toString(36)}_${watch.id}`,
        at,
        watchId: watch.id,
        symbol: watch.symbol,
        name: sample?.name ?? watch.symbol,
        rule: watch.rule,
        unit: RULES[watch.rule].unit,
        threshold: watch.threshold,
        quote: watch.quote,
        reading: decision.reading,
        price: sample?.price ?? null,
        percentChange1h: sample?.percentChange1h ?? null,
        percentChange24h: sample?.percentChange24h ?? null,
        previousReading: prior.lastReading ?? null,
        previousAt: prior.lastCheckedAt ?? null,
        sentence: firedSentence(watch, decision),
        condition: ruleSentence(watch),
        note: watch.note || null,
        source: meta.source ?? null,
        priceAt: sample?.lastUpdated ?? null,
        acknowledgedAt: null,
      });
    } else if (decision.outcome === "hold") {
      counts.held += 1;
      entry.suppressedCount = (prior.suppressedCount ?? 0) + 1;
    } else if (decision.outcome === "rearm") {
      counts.rearmed += 1;
    } else if (decision.outcome === "stale") {
      counts.stale += 1;
    }

    if (decision.nextState === "triggered") counts.triggered += 1;
    else counts.armed += 1;

    nextState[watch.id] = entry;
    rows.push({ watch, sample, decision, prior, outcome: decision.outcome });
  }

  return { rows, alerts, nextState, counts, at };
}
