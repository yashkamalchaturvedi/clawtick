// A full live check: read the key from the vault, ask CoinMarketCap once for
// every symbol being watched, evaluate, then persist state, history and alerts.
//
// This is the only file that touches all three — the vault, the price feed and
// the disk — and it is deliberately short, because everything interesting
// happens in src/engine.mjs where there is no I/O to get in the way.

import { fetchQuotes } from "./cmc.mjs";
import { evaluateAll } from "./engine.mjs";
import { loadWatches, loadState, saveState, pushAlerts, pushHistory } from "./store.mjs";

/**
 * One live check.
 *
 * The API key is a local `const` inside this function: it comes from the vault,
 * goes into one request header, and falls out of scope. It is never returned,
 * never logged and never written down.
 */
export async function performCheck(ctx, keys, { now = Date.now(), dryRun = false } = {}) {
  const watches = loadWatches();
  const enabled = watches.filter((w) => w.enabled);
  const symbols = [...new Set(enabled.map((w) => w.symbol))];

  if (symbols.length === 0) {
    return {
      ...evaluateAll(watches, {}, loadState(), now),
      quote: { credits: 0, missing: [], source: null, fetchedAt: new Date(now).toISOString() },
      empty: true,
      vaultReads: keys.callCount,
    };
  }

  const apiKey = await keys.read({ reason: `clawtick: price check for ${symbols.join(", ")}` });
  const quote = await fetchQuotes(apiKey, symbols, {
    convert: ctx.config.convert,
    version: ctx.config.cmc_version,
  });

  const result = evaluateAll(watches, quote.samples, loadState(), now, { source: quote.source });

  if (!dryRun) {
    saveState(result.nextState);
    pushHistory(quote.samples, result.at);
    if (result.alerts.length) pushAlerts(result.alerts);
  }

  return { ...result, quote, dryRun, vaultReads: keys.callCount };
}
