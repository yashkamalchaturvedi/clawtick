#!/usr/bin/env node
// clawtick: a crypto price-alert agent whose price-feed key lives in the
// 1Claw vault and nowhere else.
//
// The agent holds one read-only policy on one vault path. It reads the
// CoinMarketCap key into memory for the length of one HTTPS request, decides
// which of your watches have crossed, and writes the alerts where the
// dashboard can show them. No key is written to disk, printed, or put in a URL.

import { readFileSync } from "node:fs";
import { parseArgs } from "../src/args.mjs";
import { getContext } from "../src/client.mjs";
import { loadConfig } from "../src/config.mjs";
import { c, die, sym } from "../src/ui.mjs";

import { pair, init, doctor } from "../src/commands/setup.mjs";
import { watch, rm, pause, resume, list } from "../src/commands/watches.mjs";
import { check, run } from "../src/commands/check.mjs";
import { alerts } from "../src/commands/alerts.mjs";
import { serve } from "../src/commands/serve.mjs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// needsClient: false for the commands that work before credentials exist, and
// for the ones that only touch the local watch list.
const COMMANDS = {
  pair: { run: pair, needsClient: false, summary: "pair this machine with your 1Claw account" },
  init: { run: init, needsClient: false, summary: "choose the vault, secret path and interval" },
  doctor: { run: doctor, needsClient: false, summary: "check every link in the chain" },
  // serve builds its own context so it can fail in the terminal, not the browser.
  serve: { run: serve, needsClient: false, summary: "dashboard, with the agent running behind it" },
  watch: { run: watch, needsClient: false, summary: "add a price watch" },
  list: { run: list, needsClient: false, summary: "show watches and the last price seen" },
  rm: { run: rm, needsClient: false, summary: "remove a watch" },
  pause: { run: pause, needsClient: false, summary: "stop a watch firing, keep its state" },
  resume: { run: resume, needsClient: false, summary: "start it again" },
  alerts: { run: alerts, needsClient: false, summary: "the log of what has fired" },
  check: { run: check, needsClient: true, summary: "check the prices once, now" },
  run: { run: run, needsClient: true, summary: "keep checking on a schedule" },
};

const ALIASES = { ls: "list", add: "watch", del: "rm", remove: "rm", log: "alerts", dashboard: "serve", start: "run" };

function usage() {
  const config = (() => {
    try {
      return loadConfig();
    } catch {
      return { secret_path: "clawtick/coinmarketcap-key", interval_minutes: 5 };
    }
  })();

  console.log(`
  ${c.bold("clawtick")} ${c.dim("v" + version)} · crypto price alerts, with the API key kept in 1Claw

  ${c.dim("The CoinMarketCap key lives at")} ${c.bold(config.secret_path)} ${c.dim("in your vault.")}
  ${c.dim("This agent can read it and nothing else: no write, no delete, no other path.")}

  ${c.bold("DASHBOARD")}
    clawtick serve [--port 7430] [--open]   ${c.dim("watches, alerts and the live 1Claw status")}
    clawtick serve --demo                   ${c.dim("fixture prices, no vault, nothing to set up")}

  ${c.bold("SETUP")}
    clawtick pair [name]                    ${c.dim("pair this machine (you approve the fingerprint)")}
    clawtick init                           ${c.dim("vault, secret path, quote currency, interval")}
    clawtick doctor                         ${c.dim("auth, policy, key, price feed, credit budget")}

  ${c.bold("WATCHES")}
    clawtick watch <SYMBOL> above <price>   ${c.dim("fire when it rises through a price")}
    clawtick watch <SYMBOL> below <price>   ${c.dim("fire when it falls through a price")}
    clawtick watch <SYMBOL> up <pct>%       ${c.dim("fire on a 24h gain over this much")}
    clawtick watch <SYMBOL> down <pct>%     ${c.dim("fire on a 24h fall over this much")}
      ${c.dim("--cooldown <min>")}   ${c.dim("quiet period after firing (default 60)")}
      ${c.dim("--hysteresis <pct>")} ${c.dim("how far back it must come to re-arm (default 0.25)")}
      ${c.dim("--note \"…\"")}        ${c.dim("why you are watching this")}

    clawtick list [--triggered] [--paused] [--json]
    clawtick pause <id> ${c.dim("·")} clawtick resume <id> ${c.dim("·")} clawtick rm <id>

  ${c.bold("CHECKING")}
    clawtick check [--dry-run] [--json]     ${c.dim("one cycle: one vault read, one credit")}
    clawtick run [--every 5m] [--quiet]     ${c.dim("keep checking until ctrl-c")}
    clawtick alerts [-n 20] [--json]        ${c.dim("what fired, newest first")}
    clawtick alerts --ack <alert-id>        ${c.dim("mark one as read")}

  ${c.bold("EXAMPLES")}
    ${c.cyan("clawtick watch BTC below 60000 --note 're-entry'")}
    ${c.cyan("clawtick watch ETH down 5% --cooldown 180")}
    ${c.cyan("clawtick run --every 5m")}
    ${c.cyan("clawtick serve --open")}

  ${c.dim(`${sym.lock} The key is read into memory for one request per check. It is never`)}
  ${c.dim(`   written to disk, printed, logged, or put in a URL — "clawtick doctor"`)}
  ${c.dim(`   reports its length, never its value.`)}
`);
}

async function main() {
  const argv = process.argv.slice(2);
  let name = argv[0];
  const rest = argv.slice(1);

  if (!name || name === "help" || name === "--help" || name === "-h") return usage();
  if (name === "--version" || name === "-v") return console.log(version);
  if (name in ALIASES) name = ALIASES[name];

  const command = COMMANDS[name];
  if (!command) {
    const guess = Object.keys(COMMANDS).find((k) => k.startsWith(name[0]));
    die(
      `unknown command "${name}"${guess ? `. Did you mean ${c.cyan("clawtick " + guess)}?` : ""}\n      ${c.dim("clawtick help lists them all")}`,
    );
  }

  let args;
  try {
    args = parseArgs(rest);
  } catch (err) {
    die(err.message);
  }
  if (args.flags.help) return usage();

  const ctx = command.needsClient ? getContext() : null;
  await command.run(ctx, args);
}

main().catch((err) => {
  if (err?.message === "cancelled") {
    console.error(`\n  ${c.dim("cancelled")}\n`);
    process.exit(130);
  }
  die(err?.message ?? String(err));
});
