// The CoinMarketCap Pro API client.
//
// The key is passed in as an argument on every call and is never stored in a
// module variable, never logged and never put in a URL — it travels only in
// the `X-CMC_PRO_API_KEY` header. The caller gets it from the 1Claw vault
// (src/client.mjs) immediately before the request and lets it fall out of
// scope afterwards.
//
// Response shapes
// ───────────────
// CoinMarketCap has changed the shape of `quotes/latest` twice, so the parser
// accepts all three rather than pinning one:
//
//   v1   data: { BTC: {…, quote: { USD: {price} } } }          object per symbol
//   v2   data: { BTC: [ {…, quote: { USD: {price} } } ] }      array per symbol
//   v3   data: [ {symbol:"BTC", quote: [ {symbol:"USD", price} ] } ]
//
// v3 is current and the default; v2 still works and is selectable with
// CLAWTICK_CMC_VERSION=v2 in case a key is pinned to it.
//
// Credits: one call returns every symbol in one request, which costs one
// credit per 250 coins on v3 (100 on v2) plus one per extra `convert`
// currency. clawtick uses a single convert currency per check, so a check of
// any number of watches costs one credit. See quotaNote().

import { ClawtickError } from "./errors.mjs";

export const CMC_BASE = "https://pro-api.coinmarketcap.com";
export const CMC_VERSION = "v3";

/** Documented CoinMarketCap error codes, turned into something actionable. */
const ERRORS = {
  1001: "the CoinMarketCap key in your vault is not valid (API_KEY_INVALID).",
  1002: "no CoinMarketCap key was sent (API_KEY_MISSING).",
  1003: "this key's plan requires a payment method (API_KEY_PLAN_REQUIRES_PAYMENT).",
  1004: "this key's subscription is past due (API_KEY_PLAN_PAYMENT_EXPIRED).",
  1005: "this key is not authorised for this endpoint (API_KEY_REQUIRED).",
  1006: "this key's plan does not include this endpoint (API_KEY_PLAN_NOT_AUTHORIZED).",
  1007: "this key has been disabled (API_KEY_DISABLED).",
  1008: "rate limit: more than 50 requests in a minute (API_KEY_PLAN_MINUTE_RATE_LIMIT_REACHED).",
  1009: "this key's daily credit allowance is spent (API_KEY_PLAN_DAILY_RATE_LIMIT_REACHED).",
  1010: "this key's monthly credit allowance is spent (API_KEY_PLAN_MONTHLY_RATE_LIMIT_REACHED).",
  1011: "rate limit on this IP address (IP_RATE_LIMIT_REACHED).",
};

export class PriceSourceError extends ClawtickError {
  constructor(message, { status = 502, code = null, retryable = false } = {}) {
    super(message, status);
    this.name = "PriceSourceError";
    this.code = code;
    this.retryable = retryable;
  }
}

/**
 * Latest quotes for a set of symbols, in one request.
 *
 * Returns { samples, credits, source, fetchedAt, missing }:
 *   samples  Map-like object keyed by UPPERCASE symbol
 *   credits  what this call cost, straight from the status envelope
 *   missing  symbols CoinMarketCap did not recognise
 */
export async function fetchQuotes(apiKey, symbols, { convert = "USD", version = CMC_VERSION, baseUrl = CMC_BASE, timeoutMs = 20_000, fetchImpl = fetch } = {}) {
  const wanted = [...new Set(symbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
  if (wanted.length === 0) return { samples: {}, credits: 0, missing: [], fetchedAt: new Date().toISOString(), source: `coinmarketcap ${version}` };
  if (!apiKey) throw new PriceSourceError("no CoinMarketCap key was supplied to the price source.", { status: 401 });

  const url = new URL(`/${version}/cryptocurrency/quotes/latest`, baseUrl);
  url.searchParams.set("symbol", wanted.join(","));
  url.searchParams.set("convert", convert.toUpperCase());
  // Without this, one delisted ticker in the list fails the whole check.
  url.searchParams.set("skip_invalid", "true");

  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, {
      headers: {
        "X-CMC_PRO_API_KEY": apiKey,
        Accept: "application/json",
        "Accept-Encoding": "deflate, gzip",
      },
      signal,
    });
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    throw new PriceSourceError(
      timedOut ? `CoinMarketCap did not answer within ${Math.round(timeoutMs / 1000)}s.` : `could not reach CoinMarketCap: ${err?.message ?? err}`,
      { retryable: true },
    );
  }

  let body = null;
  try {
    body = await res.json();
  } catch {
    /* an error page rather than JSON; handled below */
  }

  const status = body?.status ?? {};
  const code = Number(status.error_code ?? 0) || 0;
  if (!res.ok || code) {
    const known = ERRORS[code];
    const detail = known ?? status.error_message ?? `HTTP ${res.status}`;
    throw new PriceSourceError(`CoinMarketCap refused the request: ${detail}`, {
      status: res.status || 502,
      code: code || null,
      // 429 and 5xx are worth trying again on the next tick; a bad key is not.
      retryable: res.status === 429 || res.status >= 500,
    });
  }

  const samples = normalizeQuotes(body?.data, convert.toUpperCase());
  const missing = wanted.filter((s) => !samples[s]);
  return {
    samples,
    credits: Number(status.credit_count ?? 0) || 0,
    missing,
    fetchedAt: status.timestamp ?? new Date().toISOString(),
    source: `coinmarketcap ${version}`,
  };
}

/** Flatten any of the three documented `data` shapes into one sample per symbol. */
export function normalizeQuotes(data, convert = "USD") {
  const coins = [];
  if (Array.isArray(data)) coins.push(...data);
  else if (data && typeof data === "object") {
    for (const value of Object.values(data)) {
      if (Array.isArray(value)) coins.push(...value);
      else if (value && typeof value === "object") coins.push(value);
    }
  }

  const out = {};
  for (const coin of coins) {
    const symbol = String(coin?.symbol ?? "").toUpperCase();
    if (!symbol) continue;
    const q = pickQuote(coin?.quote, convert);
    if (!q || !Number.isFinite(Number(q.price))) continue;
    // More than one coin can share a ticker. CoinMarketCap orders by rank, so
    // keep the better-ranked one and ignore the impostors.
    const existing = out[symbol];
    const rank = Number(coin?.cmc_rank ?? Number.MAX_SAFE_INTEGER);
    if (existing && existing.cmcRank <= rank) continue;
    out[symbol] = {
      symbol,
      name: coin?.name ?? symbol,
      slug: coin?.slug ?? null,
      cmcRank: rank,
      quote: convert,
      price: Number(q.price),
      percentChange1h: num(q.percent_change_1h),
      percentChange24h: num(q.percent_change_24h),
      percentChange7d: num(q.percent_change_7d),
      volume24h: num(q.volume_24h),
      marketCap: num(q.market_cap),
      lastUpdated: q.last_updated ?? coin?.last_updated ?? null,
    };
  }
  return out;
}

/**
 * v1/v2 keep quotes in an object keyed by currency; v3 in an array.
 *
 * There is no "near enough" here: a quote in the wrong currency would be
 * compared against a threshold in the right one. The object form is keyed by
 * currency, so the key decides. The array form matches on `symbol`, and only
 * falls back to a lone unlabelled entry — which is a shape, not a guess at
 * what currency it is in.
 */
function pickQuote(quote, convert) {
  if (!quote) return null;
  if (Array.isArray(quote)) {
    const match = quote.find((q) => String(q?.symbol ?? "").toUpperCase() === convert);
    if (match) return match;
    return quote.length === 1 && !quote[0]?.symbol ? quote[0] : null;
  }
  if (typeof quote !== "object") return null;
  return quote[convert] ?? null;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * Whether a polling interval fits inside the free plan, in words.
 * Basic: 15,000 credits a month, 50 requests a minute.
 */
export function quotaNote(intervalMs, { monthlyCredits = 15_000 } = {}) {
  const perMonth = Math.round((30 * 24 * 60 * 60_000) / Math.max(intervalMs, 1));
  return {
    callsPerMonth: perMonth,
    monthlyCredits,
    // One check = one request = one credit, whatever the number of watches.
    fitsFreePlan: perMonth <= monthlyCredits,
    headroom: monthlyCredits - perMonth,
  };
}

/** A key-shaped check done before any network call, so typos fail fast. */
export function looksLikeCmcKey(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}
