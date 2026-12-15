// clawtick check / run: the part that actually spends a credit.
//
//   check   one cycle, print what happened, exit
//   run     the same cycle on a schedule until ctrl-c
//
// Both print the same block, so a long-running `run` reads as a log of
// `check`s. An alert is printed the moment it fires and also written to
// ~/.clawtick/alerts.json, which is what the dashboard reads.

import { performCheck } from "../check.mjs";
import { keyReader } from "../client.mjs";
import { quotaNote } from "../cmc.mjs";
import { loadWatches } from "../store.mjs";
import { parseInterval, startScheduler } from "../scheduler.mjs";
import { ruleSentence, RULES } from "../rules.mjs";
import { c, duration, heading, hint, money, pct, relTime, sym, table } from "../ui.mjs";

/** One line per watch, after a check. */
function reportRows(result, { verbose = false } = {}) {
  const rows = result.rows
    .filter((r) => verbose || r.outcome !== "disabled")
    .map(({ watch, sample, decision, outcome }) => {
      const unit = RULES[watch.rule].unit;
      const reading = decision?.reading ?? null;
      return {
        id: watch.id,
        condition: ruleSentence(watch),
        now: unit === "percent" ? pct(reading) : money(reading, watch.quote),
        outcome: outcomeLabel(outcome, decision),
      };
    });
  if (rows.length === 0) return;
  console.log(
    table(rows, [
      { key: "id", label: "watch" },
      { key: "condition", label: "fires when" },
      { key: "now", label: "now", align: "right" },
      { key: "outcome", label: "result" },
    ]),
  );
}

function outcomeLabel(outcome, decision) {
  switch (outcome) {
    case "fire":
      return c.magenta(`${sym.bell} FIRED`);
    case "hold":
      return c.yellow(`${sym.warn} held ${duration(decision.cooldownRemainingMs)} of cooldown left`);
    case "rearm":
      return c.blue(`${sym.arrow} re-armed`);
    case "still":
      return c.dim("still triggered");
    case "stale":
      return c.yellow(`${sym.warn} no price`);
    case "disabled":
      return c.dim("paused");
    default:
      return c.dim("waiting");
  }
}

/** The alert block: what a person reads when something crosses. */
export function printAlerts(alerts) {
  for (const alert of alerts) {
    console.log(`\n  ${c.magenta(sym.bell)} ${c.bold(alert.sentence)}`);
    const was = alert.previousReading;
    if (was !== null && was !== undefined) {
      const unit = alert.unit === "percent" ? pct : (v) => money(v, alert.quote);
      console.log(`     ${c.dim("from")} ${unit(was)} ${c.dim(`at the check ${relTime(alert.previousAt)}`)}`);
    }
    if (alert.percentChange24h !== null && alert.unit !== "percent") {
      console.log(`     ${c.dim("24h")}  ${pct(alert.percentChange24h)}`);
    }
    if (alert.note) console.log(`     ${c.dim("note")} ${alert.note}`);
    console.log(`     ${c.dim(`watch ${alert.watchId} · ${alert.id}`)}`);
  }
}

function summarise(result, { label = "checked" } = {}) {
  const { counts, quote } = result;
  const bits = [
    `${counts.fired} fired`,
    `${counts.held} held`,
    `${counts.rearmed} re-armed`,
    `${counts.armed} armed`,
    `${counts.triggered} triggered`,
  ];
  if (counts.disabled) bits.push(`${counts.disabled} paused`);
  if (counts.stale) bits.push(c.yellow(`${counts.stale} without a price`));
  hint(`${label} ${bits.join(" · ")}`);
  if (quote?.source) {
    hint(`${quote.credits} credit · ${quote.source} · ${result.vaultReads} vault read${result.vaultReads === 1 ? "" : "s"}`);
  }
  if (quote?.missing?.length) {
    hint(c.yellow(`CoinMarketCap does not list: ${quote.missing.join(", ")}`));
  }
}

/** clawtick check: one cycle. */
export async function check(ctx, args) {
  const watches = loadWatches();
  if (watches.filter((w) => w.enabled).length === 0) {
    heading("Nothing to check");
    hint(watches.length ? "every watch is paused — clawtick resume <id>" : "clawtick watch BTC below 60000");
    console.log("");
    return;
  }

  const keys = keyReader(ctx);
  const started = Date.now();
  const result = await performCheck(ctx, keys, { dryRun: Boolean(args.flags["dry-run"]) });

  if (args.flags.json) {
    console.log(
      JSON.stringify(
        {
          at: result.at,
          counts: result.counts,
          alerts: result.alerts,
          credits: result.quote.credits,
          missing: result.quote.missing,
          watches: result.rows.map(({ watch, decision, sample }) => ({
            id: watch.id,
            outcome: decision?.outcome ?? "disabled",
            reading: decision?.reading ?? null,
            price: sample?.price ?? null,
            state: decision?.nextState ?? null,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  heading(`Checked ${result.rows.length} watch${result.rows.length === 1 ? "" : "es"} in ${duration(Date.now() - started)}`);
  reportRows(result, { verbose: Boolean(args.flags.verbose) });
  printAlerts(result.alerts);
  console.log("");
  summarise(result);
  if (result.dryRun) hint(c.yellow("--dry-run: nothing was written, so these alerts are not in the log"));
  console.log("");
}

/**
 * clawtick run: check on a schedule until stopped.
 *
 * This is the agent. It holds no secret of its own: each cycle reads the key
 * from the vault (cached in memory for five minutes), asks for one quote, and
 * writes only non-secret state.
 */
export async function run(ctx, args) {
  const intervalMs = parseInterval(args.flags.every, ctx.config.interval_minutes * 60_000);
  const quiet = Boolean(args.flags.quiet);
  const quota = quotaNote(intervalMs);
  const keys = keyReader(ctx);

  const watches = loadWatches().filter((w) => w.enabled);
  if (watches.length === 0) {
    heading("Nothing to watch");
    hint(`add one first: clawtick watch BTC below 60000`);
    console.log("");
    process.exitCode = 1;
    return;
  }

  heading(`clawtick is watching ${[...new Set(watches.map((w) => w.symbol))].join(", ")}`);
  hint(`every ${duration(intervalMs)} ${c.dim("(±10% jitter)")} · ${quota.callsPerMonth.toLocaleString()} credits/month`);
  if (!quota.fitsFreePlan) hint(c.yellow(`that is ${Math.abs(quota.headroom).toLocaleString()} over the free plan's monthly credits`));
  hint(`key read from ${ctx.config.secret_path} in the vault, never written to disk`);
  hint(c.dim("ctrl-c to stop"));

  if (args.flags.once) {
    await check(ctx, { ...args, flags: { ...args.flags, every: undefined } });
    return;
  }

  const scheduler = startScheduler({
    intervalMs,
    check: () => performCheck(ctx, keys),
    onResult: (result, state) => {
      const stamp = new Date(result.at).toISOString().slice(11, 19);
      if (result.alerts.length) {
        console.log(`\n  ${c.dim(stamp)} ${c.magenta(`${result.alerts.length} alert${result.alerts.length === 1 ? "" : "s"}`)}`);
        printAlerts(result.alerts);
      } else if (!quiet) {
        const held = result.counts.held ? c.yellow(` · ${result.counts.held} held`) : "";
        console.log(
          `  ${c.dim(stamp)} ${c.dim(`${result.counts.armed} armed, ${result.counts.triggered} triggered`)}${held}` +
            c.dim(` · next ${relTime(state.nextRunAt)}`),
        );
      }
    },
    onError: (err, state) => {
      const stamp = new Date().toISOString().slice(11, 19);
      console.error(`  ${c.dim(stamp)} ${c.red(sym.bad)} ${err?.message ?? err}`);
      if (state.backoffFactor > 1) {
        console.error(`  ${c.dim(" ".repeat(8))} ${c.yellow(`backing off to ${duration(intervalMs * state.backoffFactor)}`)}`);
      }
    },
  });

  await new Promise((resolve) => {
    const stop = (signal) => {
      scheduler.stop();
      console.log(`\n  ${c.dim(`stopped on ${signal} after ${scheduler.state.runs} check${scheduler.state.runs === 1 ? "" : "s"}, ${scheduler.state.failures} failed`)}\n`);
      resolve();
    };
    process.once("SIGINT", () => stop("ctrl-c"));
    process.once("SIGTERM", () => stop("SIGTERM"));
  });
}
