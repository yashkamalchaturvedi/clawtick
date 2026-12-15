// Where clawtick keeps its own state: one private directory, nothing in the repo.
//
//   ~/.clawtick/agent.json     { agent_id, api_key }        mode 600
//   ~/.clawtick/config.json    { vault_id, secret_path, … } mode 600
//   ~/.clawtick/watches.json   the watch list
//   ~/.clawtick/state.json     armed/triggered per watch, last readings
//   ~/.clawtick/alerts.json    the alerts that fired
//   ~/.clawtick/history.json   recent price samples, for the sparklines
//
// The CoinMarketCap key is not in that list, and never will be: it stays in
// the 1Claw vault and is read into memory for the length of one HTTP request.
//
// Agent credentials can also come from the environment
// (ONECLAW_AGENT_ID / ONECLAW_AGENT_API_KEY), which is what cron, systemd and
// CI use so that nothing has to be written to disk at all.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = process.env.CLAWTICK_HOME || join(homedir(), ".clawtick");
export const CREDS_FILE = join(HOME, "agent.json");
export const CONFIG_FILE = join(HOME, "config.json");

export const DEFAULTS = {
  base_url: process.env.ONECLAW_API_URL?.replace(/\/v1\/?$/, "") || "https://api.1claw.co",
  vault_name: "default",
  vault_id: null,
  // The one secret this agent needs. A read-only policy on clawtick/* is enough.
  secret_path: "clawtick/coinmarketcap-key",
  convert: "USD",
  interval_minutes: 5,
  cmc_version: "v3",
  history_points: 288, // 24h at the 5-minute default
  alert_limit: 200,
};

export function ensureHome() {
  if (!existsSync(HOME)) mkdirSync(HOME, { recursive: true, mode: 0o700 });
  chmodSync(HOME, 0o700);
  return HOME;
}

export function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${file} is not valid JSON (${err.message})`);
  }
}

/** Write through a temp file so a crash mid-write cannot truncate the state. */
export function writeJson(file, data, mode = 0o600) {
  ensureHome();
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode });
  renameSync(tmp, file);
  chmodSync(file, mode);
}

export function loadConfig() {
  const stored = readJson(CONFIG_FILE) ?? {};
  return {
    ...DEFAULTS,
    ...stored,
    base_url: process.env.ONECLAW_API_URL?.replace(/\/v1\/?$/, "") ?? stored.base_url ?? DEFAULTS.base_url,
    vault_id: process.env.CLAWTICK_VAULT_ID ?? stored.vault_id ?? DEFAULTS.vault_id,
    secret_path: process.env.CLAWTICK_SECRET_PATH ?? stored.secret_path ?? DEFAULTS.secret_path,
    convert: (process.env.CLAWTICK_CONVERT ?? stored.convert ?? DEFAULTS.convert).toUpperCase(),
    cmc_version: process.env.CLAWTICK_CMC_VERSION ?? stored.cmc_version ?? DEFAULTS.cmc_version,
    interval_minutes: Number(process.env.CLAWTICK_INTERVAL_MINUTES ?? stored.interval_minutes ?? DEFAULTS.interval_minutes),
  };
}

export function saveConfig(patch) {
  const next = { ...(readJson(CONFIG_FILE) ?? {}), ...patch };
  writeJson(CONFIG_FILE, next);
  return next;
}

/** Agent credentials, environment first. */
export function loadCredentials() {
  if (process.env.ONECLAW_AGENT_API_KEY && process.env.ONECLAW_AGENT_ID) {
    return {
      agent_id: process.env.ONECLAW_AGENT_ID,
      api_key: process.env.ONECLAW_AGENT_API_KEY,
      source: "environment",
    };
  }
  const file = readJson(CREDS_FILE);
  if (!file?.api_key || !file?.agent_id) return null;
  return { agent_id: file.agent_id, api_key: file.api_key, source: CREDS_FILE };
}

export function saveCredentials({ agent_id, api_key }) {
  writeJson(CREDS_FILE, { agent_id, api_key });
}

export function credentialsExist() {
  return loadCredentials() !== null;
}
