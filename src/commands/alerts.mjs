// clawtick alerts: the log of everything that fired.
//
// This is the delivery channel. There is no email and no webhook: an alert is
// a record on this machine, shown here and on the dashboard. That keeps the
// agent's blast radius to one read-only vault path — it has no credential for
// anything it could send a message with.

import { clearAlerts, loadAlerts, acknowledgeAlert } from "../store.mjs";
import { ClawtickError } from "../errors.mjs";
import { c, heading, hint, money, pct, relTime, sym, table } from "../ui.mjs";

export async function alerts(_ctx, args) {
  if (args.flags.clear) {
    if (!args.flags.yes) throw new ClawtickError("add --yes to clear the alert log");
    const n = clearAlerts();
    console.log(`\n  ${c.green(sym.ok)} cleared ${n} alert${n === 1 ? "" : "s"}\n`);
    return;
  }

  if (args.flags.ack) {
    const hit = acknowledgeAlert(String(args.flags.ack));
    console.log(`\n  ${c.green(sym.ok)} acknowledged ${c.bold(hit.id)} ${c.dim(hit.sentence)}\n`);
    return;
  }

  const limit = Number(args.flags.limit ?? 20);
  let log = loadAlerts();
  if (args.flags.unacknowledged) log = log.filter((a) => !a.acknowledgedAt);
  if (args.flags.all !== true) log = log.slice(0, Number.isFinite(limit) ? limit : 20);

  if (args.flags.json) {
    console.log(JSON.stringify({ alerts: log }, null, 2));
    return;
  }

  if (log.length === 0) {
    heading("No alerts yet");
    hint("nothing has crossed a threshold since the log was last cleared");
    console.log("");
    return;
  }

  heading(`${log.length} alert${log.length === 1 ? "" : "s"}`);
  console.log(
    table(
      log.map((a) => ({
        when: c.dim(relTime(a.at)),
        symbol: c.bold(a.symbol),
        what: a.sentence.replace(new RegExp(`^${a.symbol} `), ""),
        at: a.unit === "percent" ? pct(a.reading) : money(a.price, a.quote),
        seen: a.acknowledgedAt ? c.dim(sym.ok) : c.magenta(sym.dot),
      })),
      [
        { key: "when", label: "when" },
        { key: "symbol", label: "coin" },
        { key: "what", label: "what happened" },
        { key: "at", label: "price", align: "right" },
        { key: "seen", label: "" },
      ],
    ),
  );
  const unseen = loadAlerts().filter((a) => !a.acknowledgedAt).length;
  console.log("");
  hint(`${unseen} unacknowledged · "clawtick alerts --ack <id>" marks one read · "--json" for the full records`);
  console.log("");
}
