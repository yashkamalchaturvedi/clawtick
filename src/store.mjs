// Everything clawtick remembers between checks. Plain JSON files under
// ~/.clawtick, written atomically. None of it is secret: watch definitions,
// armed/triggered flags, the alert log and a ring buffer of recent prices.

import { join } from "node:path";
import { HOME, loadConfig, readJson, writeJson } from "./config.mjs";
import { ClawtickError } from "./errors.mjs";
import { parseWatch, watchId, DEFAULT_COOLDOWN_MINUTES, DEFAULT_HYSTERESIS_PCT } from "./rules.mjs";

export { stateOf } from "./engine.mjs";

const FILES = {
  watches: () => join(HOME, "watches.json"),
  state: () => join(HOME, "state.json"),
  alerts: () => join(HOME, "alerts.json"),
  history: () => join(HOME, "history.json"),
};

// ── watches ──────────────────────────────────────────────────────────────────

export function loadWatches() {
  const data = readJson(FILES.watches(), { watches: [] });
  return Array.isArray(data?.watches) ? data.watches : [];
}

export function saveWatches(watches) {
  writeJson(FILES.watches(), { watches, updatedAt: new Date().toISOString() }, 0o600);
  return watches;
}

export function addWatch(input) {
  const parsed = parseWatch(input);
  const id = watchId(parsed);
  const watches = loadWatches();
  if (watches.some((w) => w.id === id)) {
    throw new ClawtickError(`${id} already exists — "clawtick rm ${id}" first, or pick another threshold`, 409);
  }
  const watch = { id, ...parsed, createdAt: new Date().toISOString() };
  saveWatches([...watches, watch]);
  return watch;
}

/** Find by id, or by symbol when there is exactly one watch on that symbol. */
export function findWatch(key) {
  const watches = loadWatches();
  const needle = String(key ?? "").trim().toLowerCase();
  const byId = watches.find((w) => w.id === needle);
  if (byId) return byId;
  const bySymbol = watches.filter((w) => w.symbol.toLowerCase() === needle);
  if (bySymbol.length === 1) return bySymbol[0];
  if (bySymbol.length > 1) {
    throw new ClawtickError(
      `${bySymbol.length} watches on ${bySymbol[0].symbol}. Name one: ${bySymbol.map((w) => w.id).join(", ")}`,
    );
  }
  return null;
}

export function removeWatch(key) {
  const watch = findWatch(key);
  if (!watch) throw new ClawtickError(`no watch matching "${key}"`, 404);
  saveWatches(loadWatches().filter((w) => w.id !== watch.id));
  const state = loadState();
  delete state[watch.id];
  saveState(state);
  return watch;
}

export function updateWatch(key, patch) {
  const watch = findWatch(key);
  if (!watch) throw new ClawtickError(`no watch matching "${key}"`, 404);
  const next = { ...watch };
  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
  if (patch.note !== undefined) next.note = String(patch.note).slice(0, 200);
  if (patch.cooldownMinutes !== undefined) {
    const n = Number(patch.cooldownMinutes);
    if (!Number.isFinite(n) || n < 0) throw new ClawtickError("cooldown must be a number of minutes, 0 or more");
    next.cooldownMinutes = n;
  }
  if (patch.hysteresisPct !== undefined) {
    const n = Number(patch.hysteresisPct);
    if (!Number.isFinite(n) || n < 0 || n > 50) throw new ClawtickError("hysteresis must be between 0 and 50 percent");
    next.hysteresisPct = n;
  }
  saveWatches(loadWatches().map((w) => (w.id === watch.id ? next : w)));
  return next;
}

// ── runtime state (armed / triggered) ────────────────────────────────────────

export function loadState() {
  return readJson(FILES.state(), {}) ?? {};
}

export function saveState(state) {
  writeJson(FILES.state(), state, 0o600);
  return state;
}

// ── alert log ────────────────────────────────────────────────────────────────

export function loadAlerts() {
  const data = readJson(FILES.alerts(), { alerts: [] });
  return Array.isArray(data?.alerts) ? data.alerts : [];
}

export function saveAlerts(alerts) {
  const limit = loadConfig().alert_limit ?? 200;
  writeJson(FILES.alerts(), { alerts: alerts.slice(0, limit) }, 0o600);
  return alerts;
}

/** Newest first, so the dashboard and `clawtick alerts` read top-down. */
export function pushAlerts(newAlerts) {
  if (newAlerts.length === 0) return loadAlerts();
  const all = [...newAlerts, ...loadAlerts()];
  saveAlerts(all);
  return all;
}

export function acknowledgeAlert(alertId) {
  const alerts = loadAlerts();
  const hit = alerts.find((a) => a.id === alertId);
  if (!hit) throw new ClawtickError(`no alert with id ${alertId}`, 404);
  hit.acknowledgedAt = new Date().toISOString();
  saveAlerts(alerts);
  return hit;
}

export function clearAlerts() {
  const n = loadAlerts().length;
  saveAlerts([]);
  return n;
}

// ── price history (for the sparklines) ───────────────────────────────────────

export function loadHistory() {
  return readJson(FILES.history(), {}) ?? {};
}

export function saveHistory(history) {
  writeJson(FILES.history(), history, 0o600);
  return history;
}

/** Append one point per symbol, keeping the newest `history_points` of each. */
export function pushHistory(samples, at = new Date().toISOString()) {
  const limit = loadConfig().history_points ?? 288;
  const history = loadHistory();
  for (const [symbol, sample] of Object.entries(samples)) {
    const series = Array.isArray(history[symbol]) ? history[symbol] : [];
    series.push({ t: at, p: sample.price, c: sample.percentChange24h });
    history[symbol] = series.slice(-limit);
  }
  saveHistory(history);
  return history;
}

export const DEFAULTS_FOR_NEW_WATCH = {
  cooldownMinutes: DEFAULT_COOLDOWN_MINUTES,
  hysteresisPct: DEFAULT_HYSTERESIS_PCT,
};

export const storeFiles = FILES;
