// clawtick watch / rm / pause / resume / list: the watch list itself.
// None of these touch the vault or the price feed — a watch is just a rule.

import { addWatch, findWatch, loadHistory, loadState, loadWatches, removeWatch, updateWatch } from "../store.mjs";
import { evaluateAll } from "../engine.mjs";
import { describeRow } from "../demo.mjs";
import { ruleSentence, RULES } from "../rules.mjs";
import { ClawtickError } from "../errors.mjs";
import { c, heading, hint, money, pct, pctColoured, relTime, sparkline, statePill, sym, table } from "../ui.mjs";

/** clawtick watch BTC below 60000 */
export async function watch(_ctx, args) {
  const [symbol, rule, threshold] = args._;
  if (!symbol || !rule || threshold === undefined) {
    throw new ClawtickError(
      `usage: clawtick watch <SYMBOL> <${Object.keys(RULES).join("|")}> <value>\n` +
        `      e.g. clawtick watch BTC below 60000\n` +
        `           clawtick watch ETH down 5%`,
    );
  }

  const created = addWatch({
    symbol,
    rule,
    threshold,
    quote: args.flags.quote,
    cooldownMinutes: args.flags.cooldown,
    hysteresisPct: args.flags.hysteresis,
    note: args.flags.note,
  });

  const unit = RULES[created.rule].unit;
  console.log(`\n  ${c.green(sym.ok)} watching ${c.bold(ruleSentence(created))}`);
  console.log(`  ${c.dim("id")}          ${created.id}`);
  console.log(`  ${c.dim("cooldown")}    ${created.cooldownMinutes}m ${c.dim("after firing, before it may fire again")}`);
  console.log(
    `  ${c.dim("re-arm")}      ${created.hysteresisPct}% ${c.dim(
      unit === "percent" ? "past the boundary (min 0.05pp)" : "back past the threshold",
    )}`,
  );
  if (created.note) console.log(`  ${c.dim("note")}        ${created.note}`);
  console.log(`\n  ${c.dim("next:")} ${c.cyan("clawtick check")} ${c.dim("to test it now, or")} ${c.cyan("clawtick run")} ${c.dim("to keep watching")}\n`);
}

export async function rm(_ctx, args) {
  const key = args._[0];
  if (!key) throw new ClawtickError("usage: clawtick rm <id|SYMBOL>");
  const gone = removeWatch(key);
  console.log(`\n  ${c.green(sym.ok)} removed ${c.bold(gone.id)} ${c.dim(`(${ruleSentence(gone)})`)}\n`);
}

export async function pause(_ctx, args) {
  const key = args._[0];
  if (!key) throw new ClawtickError("usage: clawtick pause <id|SYMBOL>");
  const next = updateWatch(key, { enabled: false });
  console.log(`\n  ${c.yellow(sym.warn)} paused ${c.bold(next.id)} ${c.dim("— it keeps its state and fires nothing")}\n`);
}

export async function resume(_ctx, args) {
  const key = args._[0];
  if (!key) throw new ClawtickError("usage: clawtick resume <id|SYMBOL>");
  const next = updateWatch(key, { enabled: true });
  console.log(`\n  ${c.green(sym.ok)} resumed ${c.bold(next.id)}\n`);
}

/**
 * clawtick list: the watch list with the last price already on disk.
 *
 * Deliberately offline. Listing watches should not spend a credit, so this
 * shows the most recent sample and how old it is; `clawtick check` is what
 * goes and asks.
 */
export async function list(_ctx, args) {
  const watches = loadWatches();
  if (watches.length === 0) {
    heading("No watches yet");
    hint(`clawtick watch BTC below 60000     fire when bitcoin drops under $60,000`);
    hint(`clawtick watch ETH down 5%         fire on a 5% fall over 24 hours`);
    console.log("");
    return;
  }

  const history = loadHistory();
  const samples = {};
  for (const [symbol, series] of Object.entries(history)) {
    const last = series[series.length - 1];
    if (last) samples[symbol] = { symbol, price: last.p, percentChange24h: last.c, lastUpdated: last.t };
  }

  const { rows, counts } = evaluateAll(watches, samples, loadState(), Date.now());
  let described = rows.map(describeRow);
  if (args.flags.triggered) described = described.filter((r) => r.state === "triggered");
  if (args.flags.paused) described = described.filter((r) => !r.enabled);

  if (args.flags.json) {
    console.log(JSON.stringify({ watches: described, counts }, null, 2));
    return;
  }

  const table_rows = described.map((r) => {
    const unit = RULES[r.rule].unit;
    const series = (history[r.symbol] ?? []).map((p) => p.p);
    return {
      id: c.bold(r.id),
      condition: ruleSentence(r),
      now: unit === "percent" ? pctColoured(r.percentChange24h) : money(r.price, r.quote),
      gap: r.gapPct === null ? c.dim("—") : gapLabel(r),
      trend: c.dim(sparkline(series, 14)),
      state: statePill(r.state, r.outcome, { checked: Boolean(r.lastCheckedAt) }),
      fired: r.firedCount ? `${r.firedCount}× ${c.dim(relTime(r.lastFiredAt))}` : c.dim("never"),
    };
  });

  heading(`${watches.length} watch${watches.length === 1 ? "" : "es"}`);
  console.log(
    table(table_rows, [
      { key: "id", label: "watch" },
      { key: "condition", label: "fires when" },
      { key: "now", label: "now", align: "right" },
      { key: "gap", label: "to go", align: "right" },
      { key: "trend", label: "24h" },
      { key: "state", label: "state" },
      { key: "fired", label: "fired" },
    ]),
  );

  const stamps = Object.values(samples).map((s) => s.lastUpdated).filter(Boolean).sort();
  const newest = stamps[stamps.length - 1];
  console.log("");
  hint(
    `${counts.armed} armed · ${counts.triggered} triggered · ${counts.disabled} paused` +
      (newest ? ` · prices from ${relTime(newest)}` : " · no prices yet, run clawtick check"),
  );
  console.log("");
}

/** "2.4% to go" for a price rule, "1.01pp" for a 24h-change one. */
function gapLabel(row) {
  const gap = row.gapPct;
  const unit = row.unit === "percent" ? "pp" : "%";
  const text = `${Math.abs(gap).toFixed(Math.abs(gap) < 1 ? 2 : 1)}${unit}`;
  return gap > 0 ? text : c.magenta(`${text} past`);
}
