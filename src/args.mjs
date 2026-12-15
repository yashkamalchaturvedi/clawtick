// Tiny argv parser: enough for this CLI, no dependency.
//
//   clawtick watch BTC below 60000 --cooldown 30
//   clawtick run --every 5m --quiet

const ALIAS = {
  n: "limit",
  y: "yes",
  h: "help",
  v: "version",
  j: "json",
  e: "every",
  p: "port",
};

const BOOLEAN = new Set([
  "help",
  "json",
  "yes",
  "all",
  "demo",
  "open",
  "once",
  "dry-run",
  "quiet",
  "no-color",
  "no-schedule",
  "watch-only",
  "triggered",
  "unacknowledged",
  "paused",
  "verbose",
]);

const MULTI = new Set([]);

export function parseArgs(argv) {
  const out = { _: [], flags: {}, passthrough: [] };
  let i = 0;
  for (; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      out.passthrough = argv.slice(i + 1);
      break;
    }
    if (token.startsWith("--")) {
      const [rawKey, inlineValue] = splitOnce(token.slice(2), "=");
      const key = ALIAS[rawKey] ?? rawKey;
      if (BOOLEAN.has(key) && inlineValue === undefined) {
        out.flags[key] = true;
      } else {
        const value = inlineValue ?? argv[++i];
        if (value === undefined) throw new Error(`--${rawKey} needs a value`);
        assign(out.flags, key, value);
      }
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      for (const [index, ch] of [...token.slice(1)].entries()) {
        const key = ALIAS[ch] ?? ch;
        if (BOOLEAN.has(key)) {
          out.flags[key] = true;
          continue;
        }
        // Last char of a short cluster may take a value.
        const rest = token.slice(2 + index);
        const value = rest || argv[++i];
        if (value === undefined) throw new Error(`-${ch} needs a value`);
        assign(out.flags, key, value);
        break;
      }
      continue;
    }
    out._.push(token);
  }
  return out;
}

function splitOnce(s, sep) {
  const at = s.indexOf(sep);
  return at === -1 ? [s, undefined] : [s.slice(0, at), s.slice(at + 1)];
}

function assign(flags, key, value) {
  if (MULTI.has(key)) {
    flags[key] = [...(flags[key] ?? []), value];
    return;
  }
  flags[key] = value;
}

export function num(value, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`"${value}" is not a number`);
  return n;
}
