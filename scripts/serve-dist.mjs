#!/usr/bin/env node
// Preview the hosted build exactly as Netlify will serve it, including the
// headers from dist/_headers. Development only — the real dashboard is
// `clawtick serve`, and this one has no backend at all.
//
//   node scripts/serve-dist.mjs [port]      default: 7432

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const port = Number(process.argv[2] ?? 7432);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

// The same policy dist/_headers asks Netlify for, so a local preview fails the
// same way a deploy would rather than passing on a looser one.
const HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname));
  if (path.includes("..")) {
    res.writeHead(400).end("no");
    return;
  }
  const file = join(dist, path === "/" ? "index.html" : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { ...HEADERS, "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, HEADERS).end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`dist on http://127.0.0.1:${port}`));
