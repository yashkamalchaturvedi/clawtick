// clawtick pair / init / doctor: getting this machine talking to 1Claw.

import { generateKeyPairSync } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { AgentsResource } from "@1claw/sdk";
import { CONFIG_FILE, CREDS_FILE, HOME, loadConfig, loadCredentials, saveConfig, saveCredentials } from "../config.mjs";
import { getContext, health, resolveVault } from "../client.mjs";
import { fetchQuotes, quotaNote } from "../cmc.mjs";
import { loadWatches } from "../store.mjs";
import { keyReader } from "../client.mjs";
import { c, confirm, die, duration, heading, hint, promptLine, sym } from "../ui.mjs";

// clawtick reads one secret and writes nothing. It asks for exactly that.
const PERMISSIONS = ["read"];

/**
 * clawtick pair: the pairing ceremony.
 *
 * A fresh Ed25519 identity is generated here, you approve its fingerprint in
 * the browser, and this process collects the agent's API key itself by
 * polling. The key is never emailed, never pasted and never printed: it goes
 * straight into ~/.clawtick/agent.json at mode 600.
 *
 * What it asks for is the interesting part — `read` on one path. An agent
 * paired this way cannot write a secret, cannot delete one, and cannot see
 * anything else in the vault, so the worst a stolen copy of this machine's
 * state can do is look up a price-feed key.
 */
export async function pair(_ctx, args) {
  const config = loadConfig();
  const name = args._[0] ?? args.flags.name ?? "clawtick";
  const vaultName = args.flags.vault ?? config.vault_name;
  const folder = (args.flags.folder ?? config.secret_path.split("/")[0]).replace(/\/*$/, "");

  const existing = loadCredentials();
  if (existing && !args.flags.yes) {
    console.log(`\n  ${c.yellow(sym.warn)} This machine is already paired (agent ${c.dim(existing.agent_id)}, from ${existing.source}).`);
    if (!(await confirm("Pair again and replace those credentials?"))) die("cancelled", 0);
  }

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const public_key = spki.subarray(spki.length - 32).toString("base64");

  heading(`Pairing "${name}" with 1Claw`);
  console.log(`  ${c.dim("asking for")}  ${c.bold(`${folder}/*`)} in vault ${c.bold(vaultName)} ${c.dim(`(${PERMISSIONS.join(", ")} only)`)}`);

  const status = await AgentsResource.pair(
    config.base_url,
    {
      name,
      description: "clawtick, crypto price-alert agent (read-only)",
      public_key,
      requested_access: { vault: vaultName, path: `${folder}/*`, permissions: PERMISSIONS },
    },
    (fingerprint, approvalUrl) => {
      console.log(`\n  ${c.dim("1.")} Open the approval page:\n\n      ${c.cyan(approvalUrl ?? "(check your 1Claw dashboard)")}`);
      console.log(`\n  ${c.dim("2.")} Check this fingerprint matches, then approve:\n\n      ${c.bold(fingerprint)}`);
      console.log(`\n  ${c.dim("Waiting…")}`);
    },
    { intervalMs: 3000, timeoutMs: 15 * 60_000 },
  ).catch((err) => die(err.message));

  if (status.status !== "approved" || !status.api_key) {
    die(`pairing ${status.status}${status.status === "approved" ? " (the key was already collected)" : ""}`);
  }

  saveCredentials({ agent_id: status.agent_id, api_key: status.api_key });
  void privateKey; // the identity has done its job; it is not needed again

  const granted = status.granted_access ?? {};
  const patch = { vault_name: granted.vault ?? vaultName };
  if (granted.vault_id) patch.vault_id = granted.vault_id;
  saveConfig(patch);

  console.log(`\n  ${c.green(sym.ok)} Approved. Agent ${c.bold(status.agent_id)}`);
  console.log(`  ${c.dim("api key")}   ${status.api_key.slice(0, 4)}…${"•".repeat(8)} ${c.dim(`→ ${CREDS_FILE} (mode 600)`)}`);
  if (granted.path) {
    console.log(
      `  ${c.dim("granted")}   ${granted.path} in vault ${granted.vault ?? vaultName} ${c.dim(`(${(granted.permissions ?? []).join(", ")})`)}` +
        (granted.vault_created ? c.dim("  · vault created") : ""),
    );
  } else {
    console.log(`  ${c.yellow(sym.warn)} ${c.dim("no access came with the approval. Grant it in the dashboard, then run clawtick doctor")}`);
  }
  console.log(`\n  Next: put your CoinMarketCap key in the vault at ${c.bold(loadConfig().secret_path)}, then ${c.cyan("clawtick doctor")}\n`);
}

/** clawtick init: pick the vault, the secret path and the check interval. */
export async function init(_ctx, args) {
  const config = loadConfig();
  const interactive = process.stdin.isTTY && !args.flags.yes;

  const vault = args.flags.vault ?? (interactive ? await promptLine("vault name", config.vault_name) : config.vault_name);
  const secretPath =
    args.flags.path ?? (interactive ? await promptLine("secret path for the CoinMarketCap key", config.secret_path) : config.secret_path);
  const convert = (args.flags.convert ?? (interactive ? await promptLine("quote currency", config.convert) : config.convert)).toUpperCase();
  const every = Number(args.flags.every ?? (interactive ? await promptLine("check every (minutes)", String(config.interval_minutes)) : config.interval_minutes));

  if (!Number.isFinite(every) || every < 1) die("the interval must be a number of minutes, 1 or more");

  const next = saveConfig({
    vault_name: vault,
    // A different vault name means the stored id no longer applies.
    vault_id: vault === config.vault_name ? config.vault_id : null,
    secret_path: secretPath,
    convert,
    interval_minutes: every,
  });

  const quota = quotaNote(every * 60_000);
  heading("Settings");
  console.log(`  ${c.dim("vault")}         ${next.vault_name}${next.vault_id ? c.dim(` (${next.vault_id})`) : ""}`);
  console.log(`  ${c.dim("secret path")}   ${next.secret_path}`);
  console.log(`  ${c.dim("quote")}         ${next.convert}`);
  console.log(`  ${c.dim("interval")}      every ${every}m ${c.dim(`→ ${quota.callsPerMonth.toLocaleString()} credits/month`)}`);
  console.log(
    quota.fitsFreePlan
      ? `  ${c.green(sym.ok)} ${c.dim(`fits the free plan (${quota.monthlyCredits.toLocaleString()} credits), ${quota.headroom.toLocaleString()} to spare`)}`
      : `  ${c.red(sym.bad)} ${c.dim(`over the free plan by ${Math.abs(quota.headroom).toLocaleString()} credits/month — slow it down`)}`,
  );
  console.log(`\n  ${c.dim("saved to")} ${CONFIG_FILE}\n`);
}

/**
 * clawtick doctor: the one command to run when something is wrong.
 * It checks each link in the chain in order and stops at the first break.
 */
export async function doctor(_ctx, args) {
  const config = loadConfig();
  const creds = loadCredentials();
  const lines = [];
  const ok = (label, detail) => lines.push([c.green(sym.ok), label, detail]);
  const bad = (label, detail) => lines.push([c.red(sym.bad), label, detail]);
  const warn = (label, detail) => lines.push([c.yellow(sym.warn), label, detail]);
  const info = (label, detail) => lines.push([c.dim(sym.dot), label, detail]);

  heading("clawtick doctor");

  // 1. local state
  if (existsSync(HOME)) {
    const mode = (statSync(HOME).mode & 0o777).toString(8);
    mode === "700" ? ok("state directory", `${HOME} (mode ${mode})`) : warn("state directory", `${HOME} is mode ${mode}, expected 700`);
  } else {
    info("state directory", `${HOME} does not exist yet`);
  }

  // 2. credentials
  if (!creds) {
    bad("agent credentials", `none found. Run "clawtick pair" or set ONECLAW_AGENT_ID / ONECLAW_AGENT_API_KEY`);
    return report(lines);
  }
  ok("agent credentials", `${creds.agent_id} ${c.dim(`from ${creds.source}`)}`);
  if (creds.source !== "environment" && existsSync(CREDS_FILE)) {
    const mode = (statSync(CREDS_FILE).mode & 0o777).toString(8);
    if (mode !== "600") warn("credential file", `${CREDS_FILE} is mode ${mode}, expected 600`);
  }

  // 3. 1Claw: authentication, vault, policy, the secret itself
  const ctx = getContext();
  const h = await health(ctx);
  h.agent.authenticated
    ? ok("1Claw authentication", `agent "${h.agent.name ?? "?"}"${h.agent.active === false ? c.red(" (deactivated)") : ""} at ${h.baseUrl}`)
    : bad("1Claw authentication", h.detail);
  if (!h.agent.authenticated) return report(lines);

  h.vault ? ok("vault", `${h.vault.name} ${c.dim(h.vault.id)}`) : bad("vault", h.detail);

  if (Array.isArray(h.policies)) {
    if (h.policies.length === 0) warn("policy", "no policy on this vault names this agent — it can read nothing");
    else
      for (const p of h.policies) {
        const wide = p.permissions.some((perm) => perm !== "read");
        (wide ? warn : ok)(
          "policy",
          `${p.pattern} ${c.dim(`(${p.permissions.join(", ")})`)}${wide ? c.yellow("  ← clawtick only needs read") : ""}`,
        );
      }
  } else {
    info("policy", h.policies?.error ?? "not visible to an agent token");
  }

  h.keyReadable
    ? ok("price-feed key", `read from ${config.secret_path} ${c.dim(`(${h.keyShape.length} chars, value withheld)`)}`)
    : bad("price-feed key", h.detail);
  if (!h.keyReadable) return report(lines);

  // 4. the price feed itself
  const watches = loadWatches();
  const symbols = [...new Set(watches.filter((w) => w.enabled).map((w) => w.symbol))];
  const probe = symbols.length ? symbols.slice(0, 10) : ["BTC"];
  try {
    const keys = keyReader(ctx);
    const apiKey = await keys.read({ reason: "clawtick doctor: verify the price feed answers" });
    const started = Date.now();
    const quote = await fetchQuotes(apiKey, probe, { convert: config.convert, version: config.cmc_version });
    const got = Object.keys(quote.samples).length;
    ok("coinmarketcap", `${config.cmc_version} answered for ${got}/${probe.length} ${c.dim(`in ${duration(Date.now() - started)}, ${quote.credits} credit`)}`);
    if (quote.missing.length) warn("unknown symbols", `${quote.missing.join(", ")} — CoinMarketCap does not list ${quote.missing.length > 1 ? "these" : "this"}`);
  } catch (err) {
    bad("coinmarketcap", err?.message ?? String(err));
  }

  // 5. the schedule against the free plan
  const quota = quotaNote(config.interval_minutes * 60_000);
  (quota.fitsFreePlan ? ok : warn)(
    "credit budget",
    `every ${config.interval_minutes}m → ${quota.callsPerMonth.toLocaleString()} of ${quota.monthlyCredits.toLocaleString()} monthly credits` +
      (quota.fitsFreePlan ? c.dim(`, ${quota.headroom.toLocaleString()} to spare`) : c.yellow(` — over by ${Math.abs(quota.headroom).toLocaleString()}`)),
  );

  info("watches", watches.length ? `${watches.length} (${watches.filter((w) => w.enabled).length} enabled) on ${symbols.length} symbol${symbols.length === 1 ? "" : "s"}` : `none yet — try "clawtick watch BTC below 60000"`);

  report(lines);
}

function report(lines) {
  console.log("");
  for (const [mark, label, detail] of lines) console.log(`  ${mark}  ${label.padEnd(22)} ${detail}`);
  const broken = lines.filter(([m]) => m.includes(sym.bad)).length;
  console.log("");
  if (broken) {
    hint(`${broken} thing${broken === 1 ? "" : "s"} to fix above.`);
    console.log("");
    process.exitCode = 1;
  }
}
