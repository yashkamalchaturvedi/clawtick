// The dashboard. Plain ES modules, no build step, no third-party script.
//
// It talks to one of two things, with the same method names either way:
//   • the local server started by `clawtick serve` (fetch /api/…), or
//   • the demo backend imported straight into the page (the static build),
//     which is why `clawtick serve --demo` and the hosted demo behave alike.

// Set by build-static.mjs on <html>, not by an inline script: the hosted build
// serves `script-src 'self'`, and one flag is not worth 'unsafe-inline'.
const STATIC = document.documentElement.dataset.clawtick === "static";
const token = new URLSearchParams(location.search).get("t") ?? "";

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// ── transport ────────────────────────────────────────────────────────────────

let demo = null;
async function demoBackend() {
  // Only the static build ever takes this path, and only there does lib/ exist:
  // `clawtick serve --demo` runs the same demo backend on the server instead.
  if (!demo) demo = (await import("./lib/demo.mjs")).demoBackend();
  return demo;
}

async function call(route, body) {
  if (STATIC) {
    const backend = await demoBackend();
    switch (route) {
      case "state": return backend.state();
      case "health": return backend.health();
      case "check": { await backend.check(); return { ...(await backend.state()), checked: true }; }
      case "watch": return backend.addWatch(body);
      case "watch/update": return backend.updateWatch(body.id, body.patch ?? {});
      case "watch/remove": return backend.removeWatch(body.id);
      case "ack": return backend.acknowledge(body.id);
      default: throw new Error(`no route ${route}`);
    }
  }

  const res = await fetch(`/api/${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { "x-clawtick-token": token } : { "x-clawtick-token": token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

// ── formatting ───────────────────────────────────────────────────────────────

const money = (value, currency = "USD") => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : abs >= 0.0001 ? 6 : 8;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
  } catch {
    return `${n.toFixed(digits)} ${currency}`;
  }
};

const pct = (value, digits = 2) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  return `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
};

const UNITS = [[86400, "d"], [3600, "h"], [60, "m"]];
function relTime(iso) {
  if (!iso) return "never";
  const secs = (Date.now() - new Date(iso).getTime()) / 1000;
  const abs = Math.abs(secs);
  if (abs < 60) return secs >= 0 ? "just now" : "in <1m";
  for (const [size, label] of UNITS) {
    if (abs >= size) {
      const n = Math.floor(abs / size);
      return secs >= 0 ? `${n}${label} ago` : `in ${n}${label}`;
    }
  }
  return iso;
}

function countdown(iso) {
  if (!iso) return "—";
  const secs = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (secs <= 0) return "due";
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
}

const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "—");

// ── the sparkline ────────────────────────────────────────────────────────────
//
// One series, so no legend: the row's own text says what is plotted. The
// threshold is a 1.5px dashed reference line in the secondary ink, never the
// series colour, and the end of the series carries an 8px dot with a 2px
// surface ring. The y-domain always contains the threshold, so a watch that is
// nowhere near its line looks flat — which is the truth about it.

const W = 150;
const H = 36;
const PAD = 4;

function sparkline(series, threshold, label) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "spark");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("preserveAspectRatio", "none");

  const points = series.filter((v) => Number.isFinite(v));
  const title = document.createElementNS(svg.namespaceURI, "title");
  svg.append(title);

  if (points.length < 2) {
    title.textContent = `${label}: not enough samples to draw a trend yet`;
    const text = document.createElementNS(svg.namespaceURI, "text");
    text.setAttribute("class", "spark-empty");
    text.setAttribute("x", "0");
    text.setAttribute("y", String(H / 2 + 4));
    text.textContent = "no history yet";
    svg.append(text);
    return svg;
  }

  const domain = Number.isFinite(threshold) ? [...points, threshold] : points;
  const min = Math.min(...domain);
  const max = Math.max(...domain);
  const span = max - min || Math.abs(max) || 1;
  const x = (i) => (i / (points.length - 1)) * (W - PAD) + PAD / 2;
  const y = (v) => H - PAD - ((v - min) / span) * (H - PAD * 2);

  title.textContent =
    `${label}: ${points.length} samples, from ${points[0].toPrecision(6)} to ${points[points.length - 1].toPrecision(6)}` +
    (Number.isFinite(threshold) ? `, threshold ${threshold}` : "") +
    ". The same numbers are in the price table.";

  if (Number.isFinite(threshold)) {
    const line = document.createElementNS(svg.namespaceURI, "line");
    line.setAttribute("class", "spark-threshold");
    line.setAttribute("x1", "0");
    line.setAttribute("x2", String(W));
    line.setAttribute("y1", String(y(threshold)));
    line.setAttribute("y2", String(y(threshold)));
    svg.append(line);
  }

  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("class", "spark-line");
  path.setAttribute("d", points.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(" "));
  svg.append(path);

  const dot = document.createElementNS(svg.namespaceURI, "circle");
  dot.setAttribute("class", "spark-dot");
  dot.setAttribute("cx", x(points.length - 1).toFixed(2));
  dot.setAttribute("cy", y(points[points.length - 1]).toFixed(2));
  dot.setAttribute("r", "4");
  svg.append(dot);

  return svg;
}

// ── the progress-to-threshold meter ──────────────────────────────────────────
//
// The sparkline says where the price has been; this says how close it is to
// firing, which is the one number you actually came to the page for. It is a
// 4px track with a rounded data-end, filled over the last METER_SPAN of
// approach: empty that far out, full once the boundary is reached or passed.
// The scale is fixed per unit, not per row — a bar normalised against its own
// row would make two watches at very different distances look identical. The
// two spans differ because the quantities do: a price 10% from its line is
// worth watching, while a 24h change is almost never 10 percentage points from
// anything, so a 10pp scale would leave every percentage watch pinned near
// full. Colour repeats the row's state, which the pill above has already
// spelled out, and the caption beside it carries the number, so the bar is
// never the only place a value lives.

const METER_SPAN = { price: 10, percent: 3 };

function meterFraction(gapPct, span) {
  if (gapPct === null || gapPct === undefined || !Number.isFinite(Number(gapPct))) return null;
  const gap = Number(gapPct);
  if (gap <= 0) return 1; // at or past the boundary
  return Math.max(0, Math.min(1, 1 - gap / span));
}

function meter(gapPct, isPercent) {
  const span = isPercent ? METER_SPAN.percent : METER_SPAN.price;
  const unit = isPercent ? "pp" : "%";
  const fraction = meterFraction(gapPct, span);
  if (fraction === null) return null;
  const track = el("div", "meter");
  track.setAttribute("aria-hidden", "true"); // the caption beside it says the same thing
  track.title = `Fills over the last ${span}${unit} of approach; full at the threshold.`;
  // A class rather than an inline width: the hosted build serves
  // `style-src 'self'` with no 'unsafe-inline', and a security story that has
  // to be relaxed for a progress bar was not much of one. 5% steps on a 116px
  // track is ~6px of granularity, which is finer than the eye reads anyway.
  const step = fraction === 0 ? 0 : Math.max(Math.round(fraction * 20), 1);
  track.append(el("i", `m${step}`));
  return track;
}

// A leading monogram, the way every exchange list marks its rows. Neutral on
// purpose: a coloured coin badge would read as an encoding, and nothing here
// is encoded by the symbol.
function assetChip(symbol) {
  return el("span", "asset-chip", String(symbol).slice(0, 4));
}

// ── rendering ────────────────────────────────────────────────────────────────

const RULE_TEXT = { above: "rises above", below: "falls below", up: "is up more than", down: "is down more than" };

function conditionText(row) {
  const amount = row.unit === "percent" || row.rule === "up" || row.rule === "down"
    ? `${Math.abs(row.threshold)}% in 24h`
    : money(row.threshold, row.quote);
  return `${RULE_TEXT[row.rule]} ${amount}`;
}

const PILL = {
  armed: ["pill-armed", "armed"],
  triggered: ["pill-triggered", "triggered"],
  cooling: ["pill-cooling", "cooling down"],
  stale: ["pill-stale", "no price"],
  paused: ["pill-paused", "paused"],
  new: ["pill-paused", "not checked yet"],
};

function pillFor(row) {
  if (!row.enabled) return PILL.paused;
  if (row.outcome === "stale") return row.lastCheckedAt ? PILL.stale : PILL.new;
  if (row.outcome === "hold" || row.cooldownRemainingMs > 0) return PILL.cooling;
  return PILL[row.state] ?? PILL.armed;
}

let state = null;
let unseenOnly = false;

function renderWatches(data) {
  const list = $("watch-list");
  list.replaceChildren();
  const rows = data.rows ?? [];
  $("watches-empty").hidden = rows.length > 0;

  for (const row of rows) {
    const isPercent = row.rule === "up" || row.rule === "down";
    const node = el("div", `watch${row.enabled ? "" : " paused"}`);

    const name = el("div", "watch-name");
    name.append(assetChip(row.symbol));
    const naming = el("div", "watch-naming");
    naming.append(el("span", "watch-sym", `${row.symbol}${row.coinName && row.coinName !== row.symbol ? ` · ${row.coinName}` : ""}`));
    naming.append(el("span", "watch-rule", conditionText(row)));
    if (row.note) naming.append(el("span", "watch-note", row.note));
    name.append(naming);
    node.append(name);

    const figures = el("div", "watch-figures");
    figures.append(el("span", "watch-price", isPercent ? pct(row.percentChange24h) : money(row.price, row.quote)));
    if (!isPercent && row.percentChange24h !== null) {
      const delta = el("span", `watch-delta ${row.percentChange24h >= 0 ? "delta-up" : "delta-down"}`, `${pct(row.percentChange24h)} 24h`);
      figures.append(delta);
    }
    if (row.gapPct !== null && row.gapPct !== undefined) {
      const gap = Math.abs(row.gapPct);
      const unit = isPercent ? "pp" : "%";
      const amount = `${gap.toFixed(gap < 1 ? 2 : 1)}${unit}`;
      figures.append(el("span", "watch-gap", row.gapPct > 0 ? `${amount} to go` : `${amount} past`));
    }
    node.append(figures);

    const sparkCell = el("div", "watch-spark");
    const series = (data.history?.[row.symbol] ?? []).map((p) => (isPercent ? p.c : p.p));
    sparkCell.append(sparkline(series, isPercent ? row.boundary : row.threshold, `${row.symbol} ${isPercent ? "24h change" : "price"}`));
    node.append(sparkCell);

    const [pillClass, pillLabel] = pillFor(row);
    const stateCell = el("div", "watch-state");
    stateCell.dataset.state = pillClass.replace("pill-", "");
    stateCell.append(el("span", `pill ${pillClass}`, pillLabel));
    if (row.enabled) {
      const bar = meter(row.gapPct, isPercent);
      if (bar) stateCell.append(bar);
    }
    if (row.firedCount) stateCell.append(el("span", "watch-gap", `${row.firedCount}× · last ${relTime(row.lastFiredAt)}`));
    node.append(stateCell);

    const actions = el("div", "watch-actions");
    const toggle = el("button", "button ghost tiny", row.enabled ? "Pause" : "Resume");
    toggle.type = "button";
    toggle.addEventListener("click", () => act(() => call("watch/update", { id: row.id, patch: { enabled: !row.enabled } })));
    const remove = el("button", "button ghost tiny", "Remove");
    remove.type = "button";
    remove.addEventListener("click", () => {
      if (confirm(`Remove ${row.id}? Its alerts stay in the log.`)) act(() => call("watch/remove", { id: row.id }));
    });
    actions.append(toggle, remove);
    node.append(actions);

    list.append(node);
  }

  const counts = data.counts ?? {};
  $("watch-counts").textContent = `${counts.armed ?? 0} armed · ${counts.triggered ?? 0} triggered${counts.disabled ? ` · ${counts.disabled} paused` : ""}`;
}

function renderAlerts(data) {
  const list = $("alert-list");
  list.replaceChildren();
  let alerts = data.alerts ?? [];
  if (unseenOnly) alerts = alerts.filter((a) => !a.acknowledgedAt);
  $("alerts-empty").hidden = alerts.length > 0;

  for (const alert of alerts) {
    const node = el("li", `alert ${alert.acknowledgedAt ? "seen" : "unseen"}`);
    node.append(assetChip(alert.symbol));

    const body = el("div", "alert-body");
    const top = el("div", "alert-top");
    top.append(el("span", "alert-kind", alert.unit === "percent" ? "24h change" : "price alert"));
    const when = el("time", "alert-when", relTime(alert.at));
    if (alert.at) when.dateTime = alert.at;
    top.append(when);
    body.append(top);

    const what = el("p", "alert-what");
    what.append(el("strong", null, alert.symbol));
    what.append(document.createTextNode(` ${alert.sentence.replace(new RegExp(`^${alert.symbol} `), "")}`));
    body.append(what);

    const bits = [];
    if (alert.previousReading !== null && alert.previousReading !== undefined) {
      const fmt = alert.unit === "percent" ? pct : (v) => money(v, alert.quote);
      bits.push(`from ${fmt(alert.previousReading)} at ${clock(alert.previousAt)}`);
    }
    if (alert.unit !== "percent" && alert.percentChange24h !== null) bits.push(`${pct(alert.percentChange24h)} over 24h`);
    if (alert.note) bits.push(alert.note);
    if (bits.length) body.append(el("p", "alert-sub", bits.join(" · ")));
    node.append(body);

    if (!alert.acknowledgedAt) {
      const ack = el("button", "button ghost tiny", "Mark read");
      ack.type = "button";
      ack.addEventListener("click", () => act(() => call("ack", { id: alert.id })));
      node.append(ack);
    } else {
      node.append(el("span", "alert-read", "read"));
    }
    list.append(node);
  }

  const unseen = (data.alerts ?? []).filter((a) => !a.acknowledgedAt).length;
  $("alerts-count").textContent = `${(data.alerts ?? []).length} logged · ${unseen} unacknowledged`;
}

function renderRail(data) {
  const kv = $("vault-kv");
  kv.replaceChildren();
  const add = (term, value, cls) => {
    kv.append(el("dt", null, term));
    kv.append(el("dd", cls, value));
  };
  add("mode", data.mode === "demo" ? "demo fixture" : "live vault");
  add("agent", data.agent?.name ?? data.agent?.id ?? "—");
  add("vault", data.vault?.name ?? "not resolved");
  add("secret", data.secretPath ?? "—");
  add("key", data.keyReadable === false ? "not readable" : "readable, value withheld", data.keyReadable === false ? "no" : "ok");
  add("source", data.source ?? "—");
  $("vault-detail").textContent =
    data.mode === "demo"
      ? "Demo data: nothing on this page has opened a socket to 1Claw or CoinMarketCap."
      : "The key is read into memory for one request per check. It is never written to disk or sent to this page.";

  const sched = $("sched-kv");
  sched.replaceChildren();
  const addS = (term, value, cls) => {
    sched.append(el("dt", null, term));
    sched.append(el("dd", cls, value));
  };
  addS("interval", `every ${data.intervalLabel ?? `${data.intervalMinutes ?? "?"}m`}`);
  addS("agent", data.scheduler?.running === false ? "not scheduled" : "running", data.scheduler?.running === false ? "no" : "ok");
  addS("last check", data.lastCheckedAt ? `${clock(data.lastCheckedAt)} · ${relTime(data.lastCheckedAt)}` : "none yet");
  addS("next check", countdown(data.nextRunAt));
  if (data.quota) {
    addS("credits", `${data.quota.callsPerMonth.toLocaleString()} / ${data.quota.monthlyCredits.toLocaleString()} per month`, data.quota.fitsFreePlan ? "ok" : "no");
  }
  if (data.lastCheck?.credits !== undefined && data.lastCheck?.credits !== null) addS("last cost", `${data.lastCheck.credits} credit`);
  if (data.scheduler?.backoffFactor > 1) addS("backoff", `×${data.scheduler.backoffFactor} after failures`, "no");
  if (data.scheduler?.lastError) addS("last error", data.scheduler.lastError.message, "no");
}

function renderTable(data) {
  const host = $("table-scroll");
  host.replaceChildren();
  const history = data.history ?? {};
  const symbols = Object.keys(history).sort();
  if (symbols.length === 0) {
    host.append(el("p", "muted small", "No samples yet."));
    return;
  }
  const table = el("table");
  const thead = el("thead");
  const hrow = el("tr");
  hrow.append(el("th", null, "time"));
  for (const s of symbols) {
    hrow.append(el("th", null, `${s} price`));
    hrow.append(el("th", null, `${s} 24h`));
  }
  thead.append(hrow);
  table.append(thead);

  const tbody = el("tbody");
  const longest = Math.max(...symbols.map((s) => history[s].length));
  const start = Math.max(0, longest - 24);
  for (let i = longest - 1; i >= start; i--) {
    const row = el("tr");
    const stamp = symbols.map((s) => history[s][i]?.t).find(Boolean);
    row.append(el("td", null, stamp ? new Date(stamp).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"));
    for (const s of symbols) {
      const point = history[s][i];
      row.append(el("td", null, point ? money(point.p) : "—"));
      row.append(el("td", null, point ? pct(point.c) : "—"));
    }
    tbody.append(row);
  }
  table.append(tbody);
  host.append(table);
}

const STATIC_TICK_MS = 20_000;
let staticNextAt = STATIC ? new Date(Date.now() + STATIC_TICK_MS).toISOString() : null;

function render(data) {
  // In the hosted demo the page's own timer is the only scheduler there is.
  if (STATIC) {
    data.scheduler = { running: true };
    data.nextRunAt = staticNextAt;
    data.intervalMinutes = STATIC_TICK_MS / 60_000;
    data.intervalLabel = `${STATIC_TICK_MS / 1000}s`;
  }
  state = data;
  $("mode-badge").hidden = data.mode !== "demo";
  renderAlerts(data);
  renderWatches(data);
  renderRail(data);
  if (!$("table-view").hidden) renderTable(data);
  trace(data.trace ?? []);
  tickCountdown();
}

function trace(lines) {
  const list = $("activity-list");
  for (const line of lines) {
    const item = el("li", /\[simulated\]/.test(line) ? "sim" : null, `${clock(new Date().toISOString())}  ${line}`);
    list.prepend(item);
  }
  while (list.children.length > 60) list.lastChild.remove();
}

function notice(message, kind = "error") {
  const node = $("notice");
  node.textContent = message;
  node.dataset.kind = kind;
  node.hidden = !message;
}

// ── actions ──────────────────────────────────────────────────────────────────

let busy = false;
async function act(fn) {
  if (busy) return;
  busy = true;
  $("check-now").disabled = true;
  try {
    const result = await fn();
    if (result?.trace) trace(result.trace);
    notice("");
    await refresh();
  } catch (err) {
    notice(err.message ?? String(err));
  } finally {
    busy = false;
    $("check-now").disabled = false;
  }
}

async function refresh() {
  try {
    render(await call("state"));
  } catch (err) {
    notice(err.message ?? String(err));
  }
}

function tickCountdown() {
  $("next-check-value").textContent = state?.nextRunAt ? countdown(state.nextRunAt) : state?.scheduler?.running === false ? "manual" : "—";
}

// ── wiring ───────────────────────────────────────────────────────────────────

$("check-now").addEventListener("click", () => act(() => call("check", {})));

$("alert-filter").addEventListener("click", (event) => {
  const chip = event.target.closest(".chip");
  if (!chip) return;
  unseenOnly = chip.dataset.filter === "unseen";
  for (const other of $("alert-filter").querySelectorAll(".chip")) {
    other.setAttribute("aria-pressed", String(other === chip));
  }
  if (state) renderAlerts(state);
});

$("toggle-add").addEventListener("click", () => {
  const form = $("add-form");
  form.hidden = !form.hidden;
  $("toggle-add").setAttribute("aria-expanded", String(!form.hidden));
  if (!form.hidden) $("f-symbol").focus();
});

$("toggle-table").addEventListener("click", () => {
  const view = $("table-view");
  view.hidden = !view.hidden;
  $("toggle-table").setAttribute("aria-pressed", String(!view.hidden));
  if (!view.hidden && state) renderTable(state);
});

$("f-rule").addEventListener("change", (event) => {
  const percent = event.target.value === "up" || event.target.value === "down";
  $("f-threshold-label").textContent = percent ? "Percent (24h)" : "Price";
  $("f-threshold").placeholder = percent ? "5" : "60000";
});

$("add-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const body = Object.fromEntries(form.entries());
  $("form-error").hidden = true;
  try {
    const result = await call("watch", body);
    if (result?.trace) trace(result.trace);
    event.target.reset();
    $("f-cooldown").value = "60";
    await refresh();
  } catch (err) {
    $("form-error").textContent = err.message ?? String(err);
    $("form-error").hidden = false;
  }
});

if (!STATIC && !token) {
  notice("No dashboard token in the URL. Open the link clawtick printed in the terminal.", "info");
}

await refresh();
setInterval(refresh, 15_000);
setInterval(tickCountdown, 1000);

// In the hosted demo nothing else drives the clock, so the page ticks itself.
if (STATIC) {
  setInterval(() => {
    staticNextAt = new Date(Date.now() + STATIC_TICK_MS).toISOString();
    act(() => call("check", {}));
  }, STATIC_TICK_MS);
}
