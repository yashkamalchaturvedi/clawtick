# clawtick

**Crypto price alerts whose API key is never on this machine.** A watch list, a
scheduler, and a dashboard that shows what fired — with the CoinMarketCap key
held in a [1Claw](https://1claw.co) vault and read into memory for the length of
one request per check.

Built for the [1Claw Creator Contest](https://contest.1claw.co/).

```bash
clawtick watch BTC below 60000 --note "re-entry"
clawtick watch ETH down 5% --cooldown 180
clawtick run --every 5m          # or: clawtick serve --open
```

Try the dashboard with no account and no key:

```bash
clawtick serve --demo
```

Or open the hosted copy, which needs nothing at all:

### → **[clawtick.netlify.app](https://clawtick.netlify.app)**

That is the real screen with the real rules engine running in the page over an
invented price walk — no vault, no key, and `connect-src 'none'` in the headers,
so it could not call out if something in it tried.
[`docs/sample-alerts.md`](docs/sample-alerts.md) is what that run produced: the
log, one record in full, and why 69 threshold crossings became 27 alerts.

## What it is

A price-alert agent in two halves that share one engine:

| | |
|---|---|
| **CLI** | `watch`, `list`, `check`, `run`, `alerts` — a cron-friendly agent that prints an alert the moment it fires |
| **Dashboard** | `clawtick serve` — the same checks on a timer, with the alert log, the watch list, sparklines against each threshold, and a live 1Claw status panel |

Alerts are delivered **to the dashboard and the CLI**, not by email. That is a
security property, not a missing feature: the agent holds one read-only policy
on one vault path, so it has no credential for anything it could send a message
with. There is nothing for a compromised copy of it to send, and nowhere to
send it.

## The thing worth reading the code for

A naive price alert is `if (price < threshold) notify()`. Run that every five
minutes and "BTC below 60,000" alerts you 288 times a day. `clawtick` watches
are **edge triggered**, with two guards, in [`src/rules.mjs`](src/rules.mjs):

```
armed ──price crosses the line──▶ triggered ──comes back past it by the margin──▶ armed
  │                                   │
  └── crossed again inside the        └── still across: silent. The edge has
      cooldown? held, stays armed,        already been reported.
      fires when the cooldown ends
```

- **Hysteresis.** Re-arming needs the price to come back past the threshold by a
  margin (default 0.25% of it), so a price sitting exactly on the line does not
  rattle.
- **Cooldown.** After firing, a watch stays quiet for `--cooldown` minutes
  (default 60) even if it crosses again. A held crossing is **counted**, not
  dropped, and shows on the dashboard — an alert you did not get matters as much
  as one you did.

The four rules reduce to one comparison. Each becomes a *boundary* and a
*direction* over one reading, so the engine has a single `if`:

| rule | reads | boundary | fires when |
|---|---|---|---|
| `above 75000` | price | 75000 | price > boundary |
| `below 60000` | price | 60000 | price < boundary |
| `up 5%` | 24h change | +5 | change > boundary |
| `down 5%` | 24h change | −5 | change < boundary |

[`src/engine.mjs`](src/engine.mjs) is pure: it takes the watch list, the price
samples and the clock as arguments, and writes nothing. That is why the demo
dashboard can run the *real* engine over fake prices rather than faking the
engine, and why the tests drive whole price sequences through it.

## Where the key is, and is not

```
~/.clawtick/            the agent's own key (mode 600), watches, state, alerts, history
       │
       │  ocv_… ──▶ 1Claw ──▶ short-lived JWT
       ▼
   vault clawtick/coinmarketcap-key   ← read-only, this path only
       │
       │  the value, in memory, for one request
       ▼
   X-CMC_PRO_API_KEY: …  ──▶ pro-api.coinmarketcap.com
```

- The CoinMarketCap key is **not** in the repo, in `.env`, in the environment,
  in `~/.clawtick`, or in any log. `clawtick doctor` reports its *length*, never
  its value.
- It travels in a request **header**, never a query string — there is a test for
  that in [`test/cmc.test.js`](test/cmc.test.js).
- The agent's own 1Claw policy is `read` on `clawtick/*`. Not `**`, not write,
  not delete. The worst a stolen copy of this machine's state can do is look up
  a price-feed key.
- Secret values never cross to the browser. The dashboard is told whether the
  key is *readable*, and nothing more.

## Setup

### Requirements

- Node **20.6+**
- A [1Claw](https://1claw.co) account
- A free CoinMarketCap **Basic** key: <https://coinmarketcap.com/api/>
  (15,000 credits a month, 50 requests a minute)

### 1. Pair this machine

```bash
npm install -g .          # or run it from the repo as node bin/clawtick.mjs
clawtick pair my-price-agent
```

A fresh Ed25519 identity is generated locally, you compare its fingerprint in
the browser and approve, and this process collects the agent key itself by
polling. The key is never emailed, pasted or printed — it goes straight into
`~/.clawtick/agent.json` at mode 600. The approval asks for **`read` on
`clawtick/*`** and nothing else.

### 2. Put the price-feed key in the vault

```bash
1claw secret set clawtick/coinmarketcap-key --value "<your CMC key>" --type api_key
```

Or in the dashboard: your vault → Secrets → add `clawtick/coinmarketcap-key`.
If the pairing approval did not come with access, grant it: vault → Policies →
Grant access → agent `my-price-agent`, path `clawtick/*`, permission **read**.

### 3. Check every link in the chain

```bash
clawtick doctor
```

```
  ✓  state directory       ~/.clawtick (mode 700)
  ✓  agent credentials     ag_… from ~/.clawtick/agent.json
  ✓  1Claw authentication  agent "my-price-agent" at https://api.1claw.co
  ✓  vault                 default 0b7e…
  ✓  policy                clawtick/* (read)
  ✓  price-feed key        read from clawtick/coinmarketcap-key (36 chars, value withheld)
  ✓  coinmarketcap         v3 answered for 3/3 in 412ms, 1 credit
  ✓  credit budget         every 5m → 8,640 of 15,000 monthly credits, 6,360 to spare
```

It stops at the first break and tells you what to fix.

### 4. Watch something

```bash
clawtick watch BTC below 60000 --note "re-entry"
clawtick watch ETH down 5% --cooldown 180
clawtick check                 # one cycle: one vault read, one credit
clawtick run --every 5m        # keep checking until ctrl-c
clawtick serve --open          # the dashboard, with the same agent behind it
```

## Credits, and why one check costs one

Every check is **one** request: all symbols are batched into a single
`quotes/latest` call, so watching twelve coins costs the same as watching one.
On the Basic plan that is 1 credit per check (1 per 250 coins, plus 1 per extra
convert currency — `clawtick` uses one).

| interval | credits/month | fits 15,000? |
|---|---|---|
| every 1m | 43,200 | no |
| every 5m (default) | 8,640 | yes, 6,360 to spare |
| every 15m | 2,880 | yes |

`clawtick doctor` and `clawtick init` do this arithmetic for whatever interval
you choose and say so before you spend anything. The scheduler also adds ±10%
jitter to each sleep and **backs off** — doubling the wait, up to 8× — on
failures worth retrying (429, 5xx, timeouts), so a spent allowance stops costing
requests instead of hammering the limit.

## Commands

| | |
|---|---|
| `clawtick pair [name]` | pair this machine; you approve the fingerprint |
| `clawtick init` | vault, secret path, quote currency, interval |
| `clawtick doctor` | auth, policy, key, price feed, credit budget |
| `clawtick watch <SYM> <above\|below\|up\|down> <value>` | add a watch |
| `clawtick list [--triggered] [--paused] [--json]` | watches and the last price seen — no network, no credit |
| `clawtick check [--dry-run] [--json]` | one cycle, now |
| `clawtick run [--every 5m] [--quiet]` | keep checking |
| `clawtick alerts [-n 20] [--ack <id>] [--json]` | the alert log |
| `clawtick pause\|resume\|rm <id>` | change a watch |
| `clawtick serve [--port 7430] [--open] [--demo]` | the dashboard |

Watch options: `--cooldown <minutes>`, `--hysteresis <pct>`, `--note "…"`,
`--quote USD`.

## The dashboard

`clawtick serve` binds to `127.0.0.1` only and mints a random token at startup,
which is why it prints a URL with `?t=…` on it — API calls without that token
are refused, so nothing else on your machine can drive it by guessing the port.
Unless you pass `--no-schedule`, it runs the same scheduler `clawtick run` uses,
so leaving the page open *is* the agent.

Each watch row carries a sparkline of the last 24 hours with its threshold drawn
as a dashed reference line, and beside the state pill a **progress-to-threshold
meter**: a 4px bar that fills over the last 10% of the approach for a price rule,
the last 3 percentage points for a 24-hour-change one. The scale is fixed per
unit rather than per row, so two watches at different distances do not look
alike — and the gap is printed as a number next to it either way, because a bar
should never be the only place a value lives. The **Activity** strip along the bottom prints the actual 1Claw SDK
calls and HTTP requests the page made — you can watch `secrets.get` go past as a
check runs instead of taking it on trust. In `--demo` mode those lines are
marked `[simulated]`, the badge reads **demo data**, and the page opens no
socket to 1Claw or CoinMarketCap at all.

Colours come from a validated palette: one series hue for the price line, and
three of the fixed status four for watch state. Every state pill prints its word
beside its swatch, so state never depends on hue — which matters, because red
and green are the one pair colour vision cannot be relied on to separate. A
**Price table** button shows the numbers behind every sparkline.

Alert rows follow the shape every notification list has settled on: a monogram
for the coin, a small-caps label saying whether it was a price alert or a
24-hour-change one, the time hard right, and the sentence below — with the
sample it crossed from under that, so an alert read an hour later still says
where the price came from.

## Running it unattended

```bash
# cron, with the agent credentials from the environment instead of disk
*/5 * * * * ONECLAW_AGENT_ID=… ONECLAW_AGENT_API_KEY=… clawtick check --quiet
```

`clawtick` reads `ONECLAW_AGENT_ID` and `ONECLAW_AGENT_API_KEY` ahead of
`~/.clawtick/agent.json`, so on a server nothing has to be written to disk at
all. Alerts land in `~/.clawtick/alerts.json`; `clawtick alerts --json` is the
machine-readable view.

## Layout

| File | Role |
|---|---|
| `src/rules.mjs` | the four rules, the state machine, parsing and validation — pure |
| `src/engine.mjs` | one check cycle over a watch list and a set of samples — pure |
| `src/check.mjs` | the only file that touches the vault, the feed and the disk at once |
| `src/cmc.mjs` | the CoinMarketCap client: one batched request, three response shapes, documented error codes |
| `src/client.mjs` | 1Claw: agent auth, vault resolution, the one secret read, health |
| `src/scheduler.mjs` | jitter, backoff, drift-free sleeps |
| `src/store.mjs` | watches, state, alerts and price history as atomic JSON writes |
| `src/demo.mjs` | a seeded random walk, replayed through the real engine |
| `src/backend.mjs` | what the dashboard talks to: live and demo, one interface |
| `web/` | the dashboard: plain HTML, CSS and ES modules, no build step, no third-party script |
| `build-static.mjs` | the hosted demo: the same page with the demo backend compiled into it, output to `dist/` |
| `scripts/sample-alerts.mjs` | regenerates `docs/sample-alerts.md` from a real run of the engine |
| `scripts/serve-dist.mjs` | previews `dist/` locally under the headers Netlify will serve it with |

```bash
npm test        # 34 tests, no network
npm run docs    # regenerate docs/sample-alerts.md
npm run preview # build the hosted demo and serve it locally, under its real headers
npm run deploy  # build and push it to Netlify (needs the site owner's login)
```

### The hosted demo

`npm run build` writes `dist/`: `index.html`, the stylesheet, `app.js`, and the
four modules the demo backend needs — `errors`, `rules`, `engine`, `demo`. The
build refuses to copy a module that imports a `node:` built-in, which is what
keeps the engine honestly browser-safe rather than browser-safe by habit. There
are no serverless functions and no environment variables, and `dist/_headers`
sets `connect-src 'none'`, so the hosted page could not call out if something in
it tried — not even `style-src 'unsafe-inline'`, which is why the meter fill is a
quantised class rather than an inline width. Netlify builds it from
[`netlify.toml`](netlify.toml), and injects its own free-tier badge script into
the served HTML; everything in `web/` is still first-party.

A push to `main` is enough: Netlify is linked to this repository and rebuilds
from `netlify.toml` on its own. `npm run deploy` is the manual path for when you
want to see a change hosted without committing it. It shells out to the Netlify
CLI through `npx`, pinned to a major version — a 200MB devDependency for a
command run by one person is not a trade worth making, and nothing else in this
project needs a build tool.

## Licence

MIT. See [LICENSE](LICENSE).
