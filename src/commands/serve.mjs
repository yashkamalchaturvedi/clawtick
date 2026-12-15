// clawtick serve: the dashboard, and the long-running agent behind it.
//
// Binds to 127.0.0.1 only, and every /api call must carry a token printed at
// startup, so nothing else on the machine can drive it by guessing the port.
// In live mode the same scheduler `clawtick run` uses is started in-process,
// so leaving this page open is a complete price-alert agent: it checks on the
// interval, fires alerts, and shows them.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getContext, ClawtickError } from "../client.mjs";
import { demoBackend, liveBackend, newToken } from "../backend.mjs";
import { parseInterval, startScheduler } from "../scheduler.mjs";
import { c, duration, hint, sym } from "../ui.mjs";

const WEB_ROOT = fileURLToPath(new URL("../../web/", import.meta.url));

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

const json = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
};

async function readBody(req, limit = 1 << 20) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new ClawtickError("request too large", 413);
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ClawtickError("body is not valid JSON");
  }
}

const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, "");

export async function serve(_ctx, args) {
  const demo = Boolean(args.flags.demo);
  const port = Number(args.flags.port ?? 7430);
  const host = "127.0.0.1";
  const token = newToken();

  // In live mode the credentials must exist before the server starts, so the
  // failure shows up in the terminal rather than in the browser.
  const ctx = demo ? null : getContext();
  const backend = demo ? demoBackend() : liveBackend(ctx);
  if (!demo) await backend.state();

  // The agent half: unless told not to, keep checking while the page is open.
  let scheduler = null;
  const intervalMs = parseInterval(args.flags.every, (ctx?.config.interval_minutes ?? 5) * 60_000);
  if (!demo && !args.flags["no-schedule"]) {
    scheduler = startScheduler({
      intervalMs,
      check: () => backend.check(),
      onResult: (result) => {
        if (result.fired) {
          console.log(`  ${c.dim(new Date().toISOString().slice(11, 19))} ${c.magenta(`${sym.bell} ${result.fired} alert${result.fired === 1 ? "" : "s"}`)}`);
          for (const a of result.alerts) console.log(`     ${c.bold(a.sentence)}`);
        }
      },
      onError: (err) => console.error(`  ${c.dim(new Date().toISOString().slice(11, 19))} ${c.red(sym.bad)} ${stripAnsi(err?.message ?? String(err))}`),
    });
    backend.attachScheduler(scheduler);
  }

  const allowedHosts = new Set([`${host}:${port}`, `localhost:${port}`, `[::1]:${port}`]);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${host}:${port}`);

    // Only this machine's own pages may talk to the API.
    if (!allowedHosts.has(req.headers.host ?? "")) return json(res, 403, { error: "unexpected Host header" });
    const origin = req.headers.origin;
    if (origin && !allowedHosts.has(new URL(origin).host)) return json(res, 403, { error: "cross-origin request refused" });

    if (url.pathname.startsWith("/api/")) {
      if ((req.headers["x-clawtick-token"] ?? url.searchParams.get("t")) !== token) {
        return json(res, 401, { error: "bad or missing token. Open the URL clawtick printed" });
      }
      try {
        await handleApi(backend, scheduler, req, res, url);
      } catch (err) {
        const status = err instanceof ClawtickError ? err.status : (err?.status ?? 500);
        json(res, status, { error: stripAnsi(err?.message ?? "unknown error") });
      }
      return;
    }

    await serveStatic(req, res, url);
  });

  server.listen(port, host, () => {
    const link = `http://${host}:${port}/?t=${token}`;
    console.log(`\n  ${c.green(sym.lock)} clawtick dashboard${demo ? c.yellow("  [demo data, no vault, no network]") : ""}`);
    console.log(`  ${c.dim("open")}  ${c.cyan(link)}`);
    if (scheduler) {
      console.log(`  ${c.dim("agent")} checking every ${duration(intervalMs)} ${c.dim("· key read from")} ${ctx.config.secret_path}`);
    } else if (!demo) {
      console.log(`  ${c.dim("agent")} ${c.yellow("not scheduled")} ${c.dim("(--no-schedule): use the Check now button, or clawtick run")}`);
    }
    console.log(`  ${c.dim("ctrl-c to stop")}\n`);
    if (args.flags.open) spawn("open", [link], { stdio: "ignore", detached: true }).unref();
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`\n  ${c.red(sym.bad)} port ${port} is busy. Try ${c.cyan(`clawtick serve --port ${port + 1}`)}\n`);
      process.exit(1);
    }
    throw err;
  });

  process.once("SIGINT", () => {
    scheduler?.stop();
    server.close();
    console.log(`\n  ${c.dim("stopped")}\n`);
    process.exit(0);
  });
}

async function handleApi(backend, scheduler, req, res, url) {
  const route = url.pathname.slice("/api/".length);

  if (req.method === "GET" && route === "state") return json(res, 200, await backend.state());
  if (req.method === "GET" && route === "health") return json(res, 200, await backend.health());

  if (req.method === "POST") {
    const body = await readBody(req);
    switch (route) {
      case "check": {
        // Go through the scheduler when there is one, so a manual check also
        // resets the countdown instead of racing the timer.
        if (scheduler) {
          await scheduler.next();
          return json(res, 200, { ...(await backend.state()), checked: true });
        }
        const result = await backend.check();
        return json(res, 200, result);
      }
      case "watch":
        return json(res, 200, await backend.addWatch(body));
      case "watch/update":
        if (!body.id) throw new ClawtickError("id is required");
        return json(res, 200, await backend.updateWatch(body.id, body.patch ?? {}));
      case "watch/remove":
        if (!body.id) throw new ClawtickError("id is required");
        return json(res, 200, await backend.removeWatch(body.id));
      case "ack":
        if (!body.id) throw new ClawtickError("id is required");
        return json(res, 200, await backend.acknowledge(body.id));
      default:
        throw new ClawtickError(`no API route /api/${route}`, 404);
    }
  }

  throw new ClawtickError(`no API route /api/${route}`, 404);
}

async function serveStatic(req, res, url) {
  const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const safe = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const file = join(WEB_ROOT, safe);
  if (!file.startsWith(WEB_ROOT) || !existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  const body = await readFile(file);
  res.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "content-length": body.length,
    "cache-control": "no-store",
    // The page loads nothing from anywhere else, so say so.
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}
