// Demo mode: fixture prices, no vault, no network, nothing to set up.
//
// The point of this file is what it does *not* fake. It generates a plausible
// two-day price series with a seeded random walk, then runs the real
// `evaluateAll` over every step of it. The watch states and the alert log you
// see in `clawtick serve --demo` were produced by the same engine that fires
// real alerts, so the demo cannot drift away from the behaviour it is
// demonstrating. Only the prices are invented.
//
// Browser-safe on purpose: build-static.mjs ships this to a static host.

import { evaluateAll } from "./engine.mjs";
import { parseWatch, watchId } from "./rules.mjs";

const STEP_MS = 5 * 60_000; // the default check interval
const DAY_STEPS = (24 * 60 * 60_000) / STEP_MS; // 288
const SERIES_STEPS = DAY_STEPS * 2; // two days, so 24h change exists for every shown point

const COINS = [
  { symbol: "BTC", name: "Bitcoin", start: 68_420, vol: 0.0045, drift: 0.00004, rank: 1 },
  { symbol: "ETH", name: "Ethereum", start: 3_180, vol: 0.0062, drift: -0.00002, rank: 2 },
  { symbol: "SOL", name: "Solana", start: 148.6, vol: 0.0095, drift: 0.00011, rank: 5 },
  { symbol: "DOGE", name: "Dogecoin", start: 0.1683, vol: 0.0121, drift: -0.00008, rank: 9 },
  { symbol: "LINK", name: "Chainlink", start: 22.47, vol: 0.0078, drift: 0.00003, rank: 14 },
];

/** mulberry32: a small seeded PRNG, so the demo looks the same every time. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box–Muller: normal noise, because real prices are not uniformly random. */
function gauss(random) {
  const u = Math.max(random(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

function walk(coin, random) {
  const series = [coin.start];
  for (let i = 1; i < SERIES_STEPS; i++) {
    const shock = coin.drift + coin.vol * gauss(random);
    series.push(Math.max(series[i - 1] * (1 + shock), coin.start * 0.2));
  }
  return series;
}

const upThreshold = (changes) => Math.max(1, nice(Math.max(...changes, 0) * 0.55));
const downThreshold = (changes) => Math.max(1, nice(Math.abs(Math.min(...changes, 0)) * 0.55));

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** Three significant figures: a threshold a person would actually have typed. */
function nice(n) {
  if (!Number.isFinite(n) || n === 0) return n;
  const mag = Math.pow(10, Math.floor(Math.log10(Math.abs(n))) - 2);
  return Math.round(n / mag) * mag;
}

/**
 * Build the demo world: price series, watches whose thresholds the series
 * genuinely crosses, and the alert log the engine produces from replaying it.
 */
export function buildDemoWorld({ seed = 7, now = Date.now() } = {}) {
  const random = rng(seed);
  const series = new Map();
  for (const coin of COINS) series.set(coin.symbol, walk(coin, random));

  // Thresholds are read off each series so the replay always has crossings to
  // find. A random walk recrosses its own quartiles many times, which is also
  // what makes the cooldown and hysteresis visible in the log.
  const pctChange = (symbol, i) => {
    const s = series.get(symbol);
    const back = i - DAY_STEPS;
    if (back < 0) return null;
    return (s[i] / s[back] - 1) * 100;
  };

  const shown = [];
  for (let i = DAY_STEPS; i < SERIES_STEPS; i++) shown.push(i);
  const changesOf = (symbol) => shown.map((i) => pctChange(symbol, i)).filter((v) => v !== null);
  const pricesOf = (symbol) => shown.map((i) => series.get(symbol)[i]);

  const specs = [
    { symbol: "BTC", rule: "above", threshold: nice(quantile(pricesOf("BTC"), 0.72)), note: "take profit level" },
    { symbol: "BTC", rule: "below", threshold: nice(quantile(pricesOf("BTC"), 0.2)), note: "re-entry level", cooldownMinutes: 90 },
    // A percentage threshold is set from the series' own worst/best 24h move,
    // scaled back, so the walk is certain to cross it rather than merely likely.
    { symbol: "ETH", rule: "down", threshold: downThreshold(changesOf("ETH")), note: "24h drawdown" },
    { symbol: "SOL", rule: "up", threshold: upThreshold(changesOf("SOL")), note: "momentum" },
    { symbol: "DOGE", rule: "above", threshold: nice(quantile(pricesOf("DOGE"), 0.85)), cooldownMinutes: 15, note: "the silly one" },
    { symbol: "LINK", rule: "below", threshold: nice(quantile(pricesOf("LINK"), 0.1)), enabled: false, note: "paused for now" },
  ];

  const startedAt = now - (SERIES_STEPS - DAY_STEPS) * STEP_MS;
  const watches = specs.map((spec) => {
    const parsed = parseWatch(spec);
    return { id: watchId(parsed), ...parsed, createdAt: new Date(startedAt).toISOString() };
  });

  // Replay: run the real engine over every step of the last 24 hours.
  let state = {};
  let alerts = [];
  const history = {};
  for (const symbol of series.keys()) history[symbol] = [];

  for (const i of shown) {
    const at = startedAt + (i - DAY_STEPS) * STEP_MS;
    const samples = sampleAt(series, i, pctChange, at);
    const result = evaluateAll(watches, samples, state, at, { source: "demo fixture" });
    state = result.nextState;
    alerts = [...result.alerts, ...alerts];
    for (const [symbol, sample] of Object.entries(samples)) {
      history[symbol].push({ t: new Date(at).toISOString(), p: sample.price, c: sample.percentChange24h });
    }
  }

  return { series, watches, state, alerts, history, shown, startedAt, pctChange, cursor: SERIES_STEPS - 1 };
}

function sampleAt(series, i, pctChange, atMs) {
  const samples = {};
  for (const coin of COINS) {
    const s = series.get(coin.symbol);
    const price = s[i];
    const hourBack = Math.max(0, i - 12);
    samples[coin.symbol] = {
      symbol: coin.symbol,
      name: coin.name,
      slug: coin.name.toLowerCase(),
      cmcRank: coin.rank,
      quote: "USD",
      price,
      percentChange1h: (price / s[hourBack] - 1) * 100,
      percentChange24h: pctChange(coin.symbol, i),
      percentChange7d: null,
      volume24h: price * 1_000_000 * (coin.rank === 1 ? 420 : 30),
      marketCap: price * (coin.rank === 1 ? 19_800_000 : 120_000_000),
      lastUpdated: new Date(atMs).toISOString(),
    };
  }
  return samples;
}

/**
 * The demo backend. Same method names as the live one, so the dashboard does
 * not know the difference; `mode: "demo"` is the only thing it reads, and it
 * uses it to put a badge in the corner.
 */
export function demoBackend({ seed = 7, now = Date.now() } = {}) {
  const world = buildDemoWorld({ seed, now });
  let { watches, state, alerts, history } = world;
  let cursor = world.cursor;
  let lastCheckedAt = new Date(now).toISOString();
  let checks = world.shown.length;
  let credits = 0; // the demo spends none, and says so

  const samplesNow = () => sampleAt(world.series, cursor, world.pctChange, Date.now());

  function extendSeries() {
    // Keep walking so a dashboard left open keeps moving.
    const random = rng(Date.now() & 0xffff);
    for (const coin of COINS) {
      const s = world.series.get(coin.symbol);
      const shock = coin.drift + coin.vol * gauss(random);
      s.push(Math.max(s[s.length - 1] * (1 + shock), coin.start * 0.2));
    }
    cursor += 1;
  }

  return {
    mode: "demo",

    async state() {
      const samples = samplesNow();
      const result = evaluateAll(watches, samples, state, Date.now(), { source: "demo fixture" });
      return {
        mode: "demo",
        vault: { name: "demo", id: "demo-vault" },
        agent: { name: "clawtick-demo", id: "demo-agent", authenticated: true, source: "fixture" },
        secretPath: "clawtick/coinmarketcap-key",
        keyReadable: true,
        convert: "USD",
        source: "demo fixture (no network, no vault)",
        intervalMinutes: 5,
        // Nothing is driving a clock in demo mode, so there is no next check
        // to count down to. The page says "manual" rather than inventing one.
        scheduler: { running: false },
        nextRunAt: null,
        lastCheckedAt,
        checks,
        credits,
        rows: result.rows.map(describeRow),
        counts: result.counts,
        alerts: alerts.slice(0, 50),
        history,
        trace: ["[simulated] secrets.get(demo-vault, \"clawtick/coinmarketcap-key\")", "[simulated] GET /v3/cryptocurrency/quotes/latest"],
      };
    },

    async check() {
      extendSeries();
      const at = Date.now();
      const samples = sampleAt(world.series, cursor, world.pctChange, at);
      const result = evaluateAll(watches, samples, state, at, { source: "demo fixture" });
      state = result.nextState;
      alerts = [...result.alerts, ...alerts].slice(0, 200);
      for (const [symbol, sample] of Object.entries(samples)) {
        history[symbol] = [...(history[symbol] ?? []), { t: new Date(at).toISOString(), p: sample.price, c: sample.percentChange24h }].slice(-DAY_STEPS);
      }
      lastCheckedAt = new Date(at).toISOString();
      checks += 1;
      return {
        fired: result.alerts.length,
        counts: result.counts,
        alerts: result.alerts,
        credits: 0,
        trace: ["[simulated] secrets.get(demo-vault, \"clawtick/coinmarketcap-key\") → in memory only", "[simulated] GET /v3/cryptocurrency/quotes/latest → 1 credit"],
      };
    },

    async addWatch(input) {
      const parsed = parseWatch(input);
      const id = watchId(parsed);
      if (watches.some((w) => w.id === id)) throw new Error(`${id} already exists`);
      if (!world.series.has(parsed.symbol)) {
        throw new Error(`the demo only carries ${COINS.map((c) => c.symbol).join(", ")} — the live dashboard takes any CoinMarketCap symbol`);
      }
      const watch = { id, ...parsed, createdAt: new Date().toISOString() };
      watches = [...watches, watch];
      return { watch, trace: ["[simulated] watch stored in memory"] };
    },

    async updateWatch(id, patch) {
      watches = watches.map((w) => (w.id === id ? { ...w, ...patch } : w));
      return { watch: watches.find((w) => w.id === id), trace: ["[simulated] watch updated"] };
    },

    async removeWatch(id) {
      watches = watches.filter((w) => w.id !== id);
      delete state[id];
      return { id, trace: ["[simulated] watch removed"] };
    },

    async acknowledge(alertId) {
      const hit = alerts.find((a) => a.id === alertId);
      if (hit) hit.acknowledgedAt = new Date().toISOString();
      return { alert: hit ?? null, trace: ["[simulated] alert acknowledged"] };
    },

    async health() {
      return {
        mode: "demo",
        agent: { name: "clawtick-demo", authenticated: true, active: true, source: "fixture" },
        vault: { name: "demo", id: "demo-vault" },
        secretPath: "clawtick/coinmarketcap-key",
        keyReadable: true,
        policies: [{ pattern: "clawtick/*", permissions: ["read"], effect: "allow" }],
        detail: "demo data: nothing here has opened a socket to 1Claw or CoinMarketCap.",
        checkedAt: new Date().toISOString(),
        trace: ["[simulated] agents.getSelf()", "[simulated] access.listGrants(demo-vault)"],
      };
    },
  };
}

/** The display shape the dashboard and `clawtick list` both consume. */
export function describeRow({ watch, sample, decision, prior, outcome }) {
  return {
    ...watch,
    outcome,
    state: decision?.nextState ?? prior?.state ?? "armed",
    reading: decision?.reading ?? null,
    boundary: decision?.boundary ?? null,
    gapPct: decision?.gapPct ?? null,
    direction: decision?.direction ?? null,
    unit: decision?.unit ?? null,
    cooldownRemainingMs: decision?.cooldownRemainingMs ?? 0,
    price: sample?.price ?? prior?.lastPrice ?? null,
    percentChange1h: sample?.percentChange1h ?? null,
    percentChange24h: sample?.percentChange24h ?? null,
    coinName: sample?.name ?? watch.symbol,
    lastFiredAt: prior?.lastFiredAt ?? null,
    firedCount: prior?.firedCount ?? 0,
    suppressedCount: prior?.suppressedCount ?? 0,
    lastCheckedAt: prior?.lastCheckedAt ?? null,
    priceAt: sample?.lastUpdated ?? null,
  };
}

export const DEMO_SYMBOLS = COINS.map((c) => c.symbol);
