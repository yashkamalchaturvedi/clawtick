// Terminal output: colour, tables, number formatting, prompts.
// Nothing here ever prints a secret value.

const useColor =
  !process.env.NO_COLOR && process.env.TERM !== "dumb" && (process.stdout.isTTY || process.env.CLAWTICK_FORCE_COLOR === "1");

const wrap = (open, close) => (s) => (useColor ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  grey: wrap(90, 39),
};

export const sym = {
  ok: "✓",
  warn: "!",
  bad: "✗",
  dot: "•",
  arrow: "→",
  up: "▲",
  down: "▼",
  bell: "🔔",
  lock: "🔒",
};

export function visibleWidth(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, "").length;
}

function pad(s, width, align = "left") {
  const gap = Math.max(0, width - visibleWidth(s));
  return align === "right" ? " ".repeat(gap) + s : s + " ".repeat(gap);
}

/** Render an aligned table. columns: [{ key, label, align }] */
export function table(rows, columns) {
  if (rows.length === 0) return "";
  const widths = columns.map((col) => Math.max(visibleWidth(col.label), ...rows.map((r) => visibleWidth(r[col.key] ?? ""))));
  const trimEnd = (line) => line.replace(/\s+$/, "");
  const head = trimEnd(columns.map((col, i) => c.dim(pad(col.label.toUpperCase(), widths[i], col.align))).join("  "));
  const body = rows.map((r) => trimEnd(columns.map((col, i) => pad(r[col.key] ?? "", widths[i], col.align)).join("  ")));
  return ["  " + head, ...body.map((l) => "  " + l)].join("\n");
}

/**
 * Prices span eight orders of magnitude between BTC and a meme coin, so the
 * number of decimals follows the size of the number rather than being fixed.
 */
export function money(value, currency = "USD", { compact = false } = {}) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : abs >= 0.0001 ? 6 : 8;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: compact && abs >= 1000 ? 0 : digits,
      maximumFractionDigits: compact && abs >= 1000 ? 0 : digits,
    }).format(n);
  } catch {
    return `${n.toFixed(digits)} ${currency}`;
  }
}

export function pct(value, { sign = true, digits = 2 } = {}) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  return `${sign && n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

/** Colour a percentage the way every price screen does. */
export function pctColoured(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return c.dim("—");
  const n = Number(value);
  const text = pct(n);
  if (n > 0) return c.green(`${sym.up} ${text}`);
  if (n < 0) return c.red(`${sym.down} ${text}`);
  return c.dim(text);
}

const UNITS = [
  [31557600, "y"],
  [2629800, "mo"],
  [604800, "w"],
  [86400, "d"],
  [3600, "h"],
  [60, "m"],
];

export function relTime(iso) {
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

export function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** Eight-step block sparkline from a series of numbers. */
export function sparkline(values, width = 20) {
  const nums = values.filter((v) => Number.isFinite(v));
  if (nums.length < 2) return "";
  const points = nums.slice(-width);
  const min = Math.min(...points);
  const max = Math.max(...points);
  const blocks = "▁▂▃▄▅▆▇█";
  if (max === min) return blocks[3].repeat(points.length);
  return points.map((v) => blocks[Math.min(7, Math.floor(((v - min) / (max - min)) * 7.999))]).join("");
}

export function statePill(state, outcome, { checked = true } = {}) {
  if (outcome === "disabled") return c.dim("paused");
  // A watch added a minute ago has no price because nothing has run yet, which
  // is not a warning. The dashboard already drew this distinction; the table
  // was still calling a brand-new watch broken.
  if (outcome === "stale" && !checked) return c.dim("not checked yet");
  if (outcome === "stale") return c.yellow(`${sym.warn} no price`);
  if (outcome === "hold") return c.yellow(`${sym.warn} cooling`);
  if (state === "triggered") return c.magenta(`${sym.bell} triggered`);
  return c.green(`${sym.ok} armed`);
}

export function heading(text) {
  console.log("\n" + c.bold(text));
}

export function hint(text) {
  console.log(c.dim("  " + text));
}

export function die(message, code = 1) {
  console.error(`\n  ${c.red(sym.bad)} ${message}\n`);
  process.exit(code);
}

export async function promptLine(label, fallback = "") {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`  ${label}${fallback ? c.dim(` [${fallback}]`) : ""}: `)).trim();
    return answer || fallback;
  } finally {
    rl.close();
  }
}

/** Read a value without echoing it, for pasting an agent key. */
export async function promptSecret(label) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    const chunks = [];
    for await (const chunk of stdin) chunks.push(chunk);
    return chunks.join("").trim();
  }
  stdout.write(`  ${label}: `);
  stdin.setRawMode(true);
  stdin.resume();
  let value = "";
  for await (const chunk of stdin) {
    const text = chunk.toString("utf8");
    if (text === "\r" || text === "\n") break;
    if (text === "\u0003") {
      stdin.setRawMode(false);
      throw new Error("cancelled");
    }
    if (text === "\u007f") {
      value = value.slice(0, -1);
      continue;
    }
    value += text;
  }
  stdin.setRawMode(false);
  stdin.pause();
  stdout.write("\n");
  return value.trim();
}

/** Show a secret's shape without revealing it. */
export function maskShape(value) {
  const n = value.length;
  if (n <= 8) return "•".repeat(Math.max(n, 4)) + c.dim(`  (${n} chars)`);
  return value.slice(0, 4) + "…" + "•".repeat(6) + c.dim(`  (${n} chars)`);
}

/** A yes/no question. Anything but y/yes is a no. */
export async function confirm(question, fallback = false) {
  if (!process.stdin.isTTY) return fallback;
  const answer = (await promptLine(`${question} ${c.dim("[y/N]")}`)).toLowerCase();
  return answer === "y" || answer === "yes";
}
