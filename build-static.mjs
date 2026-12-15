#!/usr/bin/env node
// Build the hosted demo: the same dashboard, with the demo backend running in
// the page instead of behind a server. No vault, no agent key, no serverless
// functions — plain static files, which is the only honest way to host a tool
// whose whole point is that the API key never leaves your machine.
//
//   node build-static.mjs [outdir]        default: dist

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, process.argv[2] ?? "dist");

// Everything the demo backend needs, and nothing else. Each of these is
// browser-safe by construction: no node: imports, no filesystem, no SDK. The
// check below is the guard that keeps it that way.
const LIB = ["errors.mjs", "rules.mjs", "engine.mjs", "demo.mjs"];

const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const repo = (pkg.repository?.url ?? "").replace(/^git\+/, "").replace(/\.git$/, "");

await rm(out, { recursive: true, force: true });
await mkdir(join(out, "lib"), { recursive: true });

for (const file of LIB) {
  const source = await readFile(join(root, "src", file), "utf8");
  if (/from "node:/.test(source)) throw new Error(`${file} imports a node: built-in, so it cannot ship to the browser`);
  await writeFile(join(out, "lib", file), source);
}
for (const asset of ["app.js", "styles.css", "logo.svg", "favicon.svg"]) {
  await cp(join(root, "web", asset), join(out, asset));
}

// ── the page ────────────────────────────────────────────────────────────────

let html = await readFile(join(root, "web", "index.html"), "utf8");

html = html.replace(
  "<title>clawtick</title>",
  `<title>clawtick: crypto price alerts, key in the vault</title>`,
);
html = html.replace(
  '<meta name="description" content="Crypto price alerts with the API key kept in a 1Claw vault." />',
  `<meta name="description" content="A CLI and local dashboard that watches crypto prices and tells you when one crosses a line you drew. The CoinMarketCap key lives in a 1Claw vault. This page is a self-contained demo: no vault, no network." />
    <meta name="robots" content="index, follow" />
    <meta property="og:title" content="clawtick: crypto price alerts, key in the vault" />
    <meta property="og:description" content="Edge-triggered price alerts. The API key stays in a 1Claw vault; the alert lands on your own dashboard, not in your inbox." />
    <meta property="og:type" content="website" />`,
);

// The page has to say what it is before it shows a dashboard full of numbers
// to someone who arrived from a link.
const intro = `
    <section class="intro">
      <header class="site-head">
        <span class="site-brand"><img class="site-mark" src="logo.svg" alt="" width="20" height="20" />clawtick</span>
        ${repo ? `<a class="site-link" href="${repo}">Source on GitHub</a>` : ""}
      </header>
      <div class="intro-body">
        <p class="intro-eyebrow"><code>clawtick watch BTC below 60000</code></p>
        <h1 class="intro-title">A price alert that never needs your inbox.</h1>
        <p class="intro-sub">
          clawtick checks CoinMarketCap on a schedule and tells you the moment a price
          crosses a line you drew. The API key stays in a 1Claw vault. The alert lands
          here, on a dashboard bound to <code>127.0.0.1</code> — so the agent holds no
          credential it could send a message with, and there is nothing to leak.
        </p>
        <p class="intro-cta">
          ${repo ? `<a class="button primary" href="${repo}">Get it on GitHub</a>` : ""}
          ${repo ? `<a class="button ghost" href="${repo}#setup">Read the setup</a>` : ""}
        </p>
        <ol class="intro-steps">
          <li>
            <b>The key lives in the vault</b>
            <span>One read-only policy on <code>clawtick/*</code>. The value is never written to disk, never printed, never put in a URL.</span>
          </li>
          <li>
            <b>Alerts fire on the edge</b>
            <span>A crossing, not a state. Hysteresis to re-arm and a cooldown, so one wobble around the line is one alert.</span>
          </li>
          <li>
            <b>The dashboard is the channel</b>
            <span>No SMTP, no webhook, no second secret. The meter beside each watch shows how close it is to firing.</span>
          </li>
        </ol>
      </div>
      <p class="demo-caption">
        Below is the real screen, running the real rules engine over made-up prices.
        Nothing on this page opens a socket.
      </p>
    </section>
`;
html = html.replace('    <header class="topbar">', `${intro}\n    <header class="topbar">`);

const footer = `
    <footer class="site-foot">
      <span class="site-brand"><img class="site-mark" src="logo.svg" alt="" width="18" height="18" />clawtick</span>
      <span class="foot-line">Crypto price alerts for the 1Claw vault. Built for the 1Claw contest.</span>
      <span class="foot-links">${repo ? `<a href="${repo}">GitHub</a><a href="${repo}#readme">Docs</a><a href="${repo}/blob/main/LICENSE">MIT</a>` : ""}</span>
    </footer>
`;
html = html.replace("  </body>", `${footer}  </body>`);

// The one line that turns the dashboard into its own backend.
html = html.replace(
  '<script type="module" src="app.js"></script>',
  '<script>window.__CLAWTICK_STATIC__ = true;</script>\n    <script type="module" src="app.js"></script>',
);
await writeFile(join(out, "index.html"), html);

// ── the hosted build's own styles ───────────────────────────────────────────
// Appended rather than kept in web/styles.css: none of this exists on the
// local dashboard, which opens straight onto the watch list.
await writeFile(
  join(out, "styles.css"),
  (await readFile(join(out, "styles.css"), "utf8")) +
    `
/* ── hosted build only: the explainer above the dashboard ─────────────────── */

.intro { background: var(--surface); border-bottom: 1px solid var(--hairline); }
.intro > * { max-width: 1320px; margin: 0 auto; }

.site-head {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 13px 20px; border-bottom: 1px solid var(--hairline);
}
.site-mark { display: block; border-radius: 5px; }
.site-brand {
  display: flex; align-items: center; gap: 9px;
  font-weight: 600; font-size: 14px; letter-spacing: -0.01em; color: var(--ink);
}
.site-link { font-size: 12.5px; color: var(--ink-2); text-decoration: none; }
.site-link:hover { color: var(--ink); text-decoration: underline; }

/* Centred, because there is nothing to put beside it: the product shot is the
   dashboard directly below, at full width. */
.intro-body { padding: 56px 20px 40px; text-align: center; }

.intro-eyebrow { margin: 0 0 22px; }
.intro-eyebrow code {
  display: inline-block; padding: 6px 14px; border-radius: 999px;
  border: 1px solid var(--hairline); background: var(--plane);
  font-family: var(--mono); font-size: 12.5px; color: var(--ink-2);
}
.intro-eyebrow code::before { content: "$ "; color: var(--axis); }

.intro-title {
  margin: 0 auto 14px; max-width: 18ch;
  font-size: 44px; font-weight: 600; line-height: 1.1; letter-spacing: -0.03em;
  color: var(--ink);
}
.intro-sub {
  margin: 0 auto; max-width: 58ch;
  font-size: 15.5px; line-height: 1.6; color: var(--ink-2);
}
.intro-sub code {
  font-family: var(--mono); font-size: 13px;
  background: var(--plane); padding: 1px 5px; border-radius: 4px; color: var(--ink);
}

.intro-cta { display: flex; justify-content: center; gap: 10px; margin: 26px 0 0; }
.intro-cta .button { text-decoration: none; padding: 9px 18px; font-size: 14px; }
.intro-cta .button.ghost { border-color: var(--hairline); }

/* No rules or boxes: directly above a real table, any horizontal rule reads as
   a column heading that failed to render. */
.intro-steps {
  list-style: none; margin: 44px 0 0; padding: 0; text-align: left;
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 26px;
}
.intro-steps b { display: block; margin-bottom: 5px; font-size: 13.5px; font-weight: 600; color: var(--ink); }
.intro-steps span { font-size: 13px; line-height: 1.55; color: var(--ink-2); }
.intro-steps code { font-family: var(--mono); font-size: 12px; color: var(--ink); }

.demo-caption {
  margin: 0 auto; padding: 0 20px 22px;
  font-size: 12.5px; line-height: 1.5; color: var(--ink-2); text-align: center;
}

/* The dashboard's top bar sticks to the viewport on the local app, where it is
   the top of the page. Under a hero it would float over the explainer. */
.intro ~ .topbar { position: static; }

.site-foot {
  display: flex; align-items: center; gap: 16px; flex-wrap: wrap;
  max-width: 1320px; margin: 0 auto; padding: 18px 20px 28px;
  border-top: 1px solid var(--hairline);
  font-size: 12.5px; color: var(--ink-2);
}
.site-foot .site-brand { font-size: 13px; color: var(--ink-2); }
.foot-line { flex: 1 1 auto; min-width: 0; }
.foot-links { display: flex; gap: 16px; }
.foot-links a { color: var(--ink-2); text-decoration: none; }
.foot-links a:hover { color: var(--ink); text-decoration: underline; }

@media (max-width: 860px) {
  .intro-body { padding: 40px 16px 32px; }
  .intro-title { font-size: 32px; max-width: 22ch; }
  .intro-steps { grid-template-columns: 1fr; gap: 18px; margin-top: 34px; }
  .intro-cta { flex-wrap: wrap; }
  .site-foot { gap: 8px 14px; }
  .foot-line { flex: 0 0 100%; order: 3; }
}
`,
);

// No script from anywhere else, and connect-src 'none' makes it impossible for
// this page to call out even if something in it tried.
await writeFile(
  join(out, "_headers"),
  `/*
  Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
`,
);

console.log(`built ${out}`);
console.log(`  ${LIB.length} modules, 4 assets, no server, no network`);
