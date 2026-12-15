// What the dashboard talks to. Two implementations behind one interface:
//
//   liveBackend  the real vault and the real price feed, the same calls the
//                CLI makes
//   demoBackend  fixture prices in memory, for showing the UI with nothing
//                installed (src/demo.mjs)
//
// Every method returns plain JSON, and every one of them returns a `trace`:
// the actual 1Claw SDK calls and HTTP requests it made. The Activity strip at
// the bottom of the dashboard is that trace, which is how you can watch
// `secrets.get` go past as a check runs instead of taking it on trust.

import { randomBytes } from "node:crypto";
import { performCheck } from "./check.mjs";
import { describeRow } from "./demo.mjs";
import { evaluateAll } from "./engine.mjs";
import { health as vaultHealth, keyReader } from "./client.mjs";
import { quotaNote } from "./cmc.mjs";
import {
  acknowledgeAlert,
  addWatch,
  loadAlerts,
  loadHistory,
  loadState,
  loadWatches,
  removeWatch,
  updateWatch,
} from "./store.mjs";

export { demoBackend } from "./demo.mjs";

const short = (id) => (typeof id === "string" && id.length > 12 ? `${id.slice(0, 8)}…` : String(id));

export function liveBackend(ctx, { scheduler = null } = {}) {
  const keys = keyReader(ctx);
  let lastCheck = null; // { at, credits, fired, source, error }

  const checkTrace = (result) => [
    `secrets.get(${short(ctx.config.vault_id ?? "vault")}, "${ctx.config.secret_path}") → plaintext, in memory for one request`,
    `GET /${ctx.config.cmc_version}/cryptocurrency/quotes/latest?symbol=${
      [...new Set(loadWatches().filter((w) => w.enabled).map((w) => w.symbol))].join(",") || "—"
    } → ${result?.quote?.credits ?? 0} credit`,
    `evaluateAll(${result?.rows?.length ?? 0} watches) → ${result?.counts?.fired ?? 0} fired, ${result?.counts?.held ?? 0} held`,
  ];

  return {
    mode: "live",
    keys,

    attachScheduler(s) {
      scheduler = s;
    },

    /**
     * Everything the dashboard draws, with no network calls: the watch list
     * evaluated against the prices already on disk. Fetching a fresh price is
     * `check()`, so opening the page does not spend a credit.
     */
    async state() {
      const watches = loadWatches();
      const history = loadHistory();
      const samples = {};
      for (const [symbol, series] of Object.entries(history)) {
        const last = series[series.length - 1];
        if (last) samples[symbol] = { symbol, price: last.p, percentChange24h: last.c, lastUpdated: last.t };
      }
      // Evaluated without applying: this is a view, it must not fire anything.
      const result = evaluateAll(watches, samples, loadState(), Date.now());
      const intervalMs = ctx.config.interval_minutes * 60_000;

      return {
        mode: "live",
        vault: ctx.config.vault_id ? { id: ctx.config.vault_id, name: ctx.config.vault_name ?? "?" } : null,
        agent: { id: ctx.creds.agent_id, source: ctx.creds.source },
        secretPath: ctx.config.secret_path,
        convert: ctx.config.convert,
        source: `coinmarketcap ${ctx.config.cmc_version}`,
        intervalMinutes: ctx.config.interval_minutes,
        quota: quotaNote(intervalMs),
        scheduler: scheduler
          ? {
              running: true,
              nextRunAt: scheduler.state.nextRunAt,
              runs: scheduler.state.runs,
              failures: scheduler.state.failures,
              backoffFactor: scheduler.state.backoffFactor,
              lastError: scheduler.state.lastError,
            }
          : { running: false },
        nextRunAt: scheduler?.state?.nextRunAt ?? null,
        lastCheck,
        lastCheckedAt: lastCheck?.at ?? null,
        rows: result.rows.map(describeRow),
        counts: result.counts,
        alerts: loadAlerts().slice(0, 50),
        history,
        trace: ["(no network: the page is drawn from the prices already on disk)"],
      };
    },

    /** Fetch a fresh price and fire anything that crossed. Costs one credit. */
    async check({ dryRun = false } = {}) {
      try {
        const result = await performCheck(ctx, keys, { dryRun });
        lastCheck = {
          at: result.at,
          credits: result.quote.credits,
          fired: result.counts.fired,
          source: result.quote.source,
          missing: result.quote.missing,
          error: null,
        };
        return {
          fired: result.counts.fired,
          counts: result.counts,
          alerts: result.alerts,
          credits: result.quote.credits,
          missing: result.quote.missing,
          rows: result.rows.map(describeRow),
          trace: checkTrace(result),
        };
      } catch (err) {
        lastCheck = { at: new Date().toISOString(), credits: 0, fired: 0, error: err?.message ?? String(err) };
        throw err;
      }
    },

    async addWatch(input) {
      const watch = addWatch(input);
      return { watch, trace: [`watch stored in ~/.clawtick/watches.json (no secret involved)`] };
    },

    async updateWatch(id, patch) {
      return { watch: updateWatch(id, patch), trace: [`watch ${id} updated`] };
    },

    async removeWatch(id) {
      const watch = removeWatch(id);
      return { id: watch.id, trace: [`watch ${watch.id} removed, runtime state dropped`] };
    },

    async acknowledge(alertId) {
      return { alert: acknowledgeAlert(alertId), trace: [`alert ${alertId} acknowledged`] };
    },

    async health() {
      const h = await vaultHealth(ctx);
      return {
        mode: "live",
        ...h,
        trace: [
          "agents.getSelf()",
          `access.listGrants(${short(h.vault?.id ?? "vault")})`,
          `secrets.get(${short(h.vault?.id ?? "vault")}, "${ctx.config.secret_path}") → value withheld`,
        ],
      };
    },
  };
}

/** The dashboard's one-time startup token. Server side only. */
export const newToken = () => randomBytes(24).toString("base64url");
