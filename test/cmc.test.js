import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchQuotes, normalizeQuotes, quotaNote, looksLikeCmcKey, PriceSourceError } from "../src/cmc.mjs";

const COIN = { id: 1, name: "Bitcoin", symbol: "BTC", cmc_rank: 1, last_updated: "2026-12-14T08:00:00Z" };
const QUOTE = { price: 61234.5, percent_change_1h: 0.4, percent_change_24h: -2.1, last_updated: "2026-12-14T08:00:00Z" };

test("every documented response shape lands on the same sample", () => {
  const shapes = {
    v1: { BTC: { ...COIN, quote: { USD: QUOTE } } },
    v2: { BTC: [{ ...COIN, quote: { USD: QUOTE } }] },
    v3: [{ ...COIN, quote: [{ id: 2781, symbol: "USD", ...QUOTE }] }],
  };
  for (const [name, data] of Object.entries(shapes)) {
    const sample = normalizeQuotes(data, "USD").BTC;
    assert.equal(sample.price, 61234.5, name);
    assert.equal(sample.percentChange24h, -2.1, name);
    assert.equal(sample.name, "Bitcoin", name);
    assert.equal(sample.quote, "USD", name);
  }
});

test("when two coins share a ticker the better-ranked one wins", () => {
  const data = {
    LUNA: [
      { ...COIN, symbol: "LUNA", name: "Impostor", cmc_rank: 4100, quote: { USD: { ...QUOTE, price: 0.0001 } } },
      { ...COIN, symbol: "LUNA", name: "Terra", cmc_rank: 90, quote: { USD: { ...QUOTE, price: 0.42 } } },
    ],
  };
  assert.equal(normalizeQuotes(data, "USD").LUNA.name, "Terra");
  assert.equal(normalizeQuotes(data, "USD").LUNA.price, 0.42);
});

test("a coin with no quote in the asked-for currency is left out, not faked", () => {
  const data = { BTC: [{ ...COIN, quote: { EUR: QUOTE } }] };
  assert.equal(normalizeQuotes(data, "USD").BTC, undefined);
});

test("the key travels in the header, never the URL", async () => {
  let seen = null;
  const fetchImpl = async (url, options) => {
    seen = { url: url.toString(), headers: options.headers };
    return new Response(JSON.stringify({ data: { BTC: [{ ...COIN, quote: { USD: QUOTE } }] }, status: { error_code: 0, credit_count: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const result = await fetchQuotes("secret-key-value", ["btc", "BTC", " eth "], { fetchImpl });

  assert.equal(seen.headers["X-CMC_PRO_API_KEY"], "secret-key-value");
  assert.ok(!seen.url.includes("secret-key-value"), "the key must never reach the query string");
  assert.match(seen.url, /symbol=BTC%2CETH/, "symbols are de-duplicated, upper-cased and batched into one call");
  assert.match(seen.url, /skip_invalid=true/);
  assert.equal(result.credits, 1);
  assert.deepEqual(result.missing, ["ETH"]);
});

test("documented error codes become advice, and only some are worth retrying", async () => {
  const refuse = (status, error_code) => async () =>
    new Response(JSON.stringify({ status: { error_code, error_message: "nope" } }), { status, headers: { "content-type": "application/json" } });

  await assert.rejects(fetchQuotes("k", ["BTC"], { fetchImpl: refuse(401, 1001) }), (err) => {
    assert.ok(err instanceof PriceSourceError);
    assert.match(err.message, /not valid/);
    assert.equal(err.retryable, false, "a bad key is not fixed by asking again");
    return true;
  });

  await assert.rejects(fetchQuotes("k", ["BTC"], { fetchImpl: refuse(429, 1008) }), (err) => {
    assert.match(err.message, /rate limit/);
    assert.equal(err.retryable, true);
    return true;
  });
});

test("no symbols means no request at all", async () => {
  const fetchImpl = () => assert.fail("should not have called the API");
  const result = await fetchQuotes("k", [], { fetchImpl });
  assert.deepEqual(result.samples, {});
  assert.equal(result.credits, 0);
});

test("the credit budget is arithmetic, not a guess", () => {
  assert.equal(quotaNote(5 * 60_000).callsPerMonth, 8640);
  assert.equal(quotaNote(5 * 60_000).fitsFreePlan, true);
  assert.equal(quotaNote(60_000).fitsFreePlan, false, "every minute does not fit 15,000 credits");
});

test("a key is shape-checked before it is spent on a request", () => {
  assert.equal(looksLikeCmcKey("b54bcf4d-1bca-4e8e-9a24-22ff2c3d462c"), true);
  assert.equal(looksLikeCmcKey("not-a-key"), false);
});
