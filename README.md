# Twiggy Genie

Food delivery for six Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune), with
**Genie**, an AI assistant that searches, builds your cart and places the order once you say yes.

**Live:** https://genie-ai-snowy.vercel.app · **MCP endpoint:** `https://genie-ai-snowy.vercel.app/mcp`
· Tap **"Try the demo as Reva"** on the home page to order without signing up.

## Why it stands out

- **Safe by construction, not by prompt.** Diet, allergens, budget, open hours and the ₹2,000 rule
  are enforced in server code on every call. The confirmation id that places an order never reaches
  the model: Genie can prepare an order, only the customer can place it.
- **Measured, not claimed.** 25 of the dataset's sample requests run end to end on real models:
  **25/25 success, 0 constraint violations, $0** (graded from the database, not from the model's words).
- **Any AI assistant can order.** A standards-based remote MCP server with OAuth 2.1 sign-in, so
  claude.ai, ChatGPT, Claude Code, Cursor or MCP Inspector can connect.
- **Free to run, highly available.** Groq and Gemini free tiers with automatic fallback across five
  models, Vercel + Neon Postgres free tiers. Cost so far: ₹0.
- **Speaks your language.** Hindi, Hinglish or English, by voice or text: live captions while you
  speak, and replies read aloud with a Hindi voice for Hindi and an English voice for English.
- **A Genie with personality.** An animated character that listens, searches, celebrates and frowns
  based on what is really happening, with food orbiting around it.
- **Reorders in one tap.** Witty notifications built from your own order history and the time of day.
- **Maps and live tracking.** Pick your door on a map; watch the rider ride to you.
- **Owner dashboard.** Orders, revenue, Genie usage and cost, who is doing what, and system health.

## What the brief asked for

| Requirement | Status | Where |
| --- | --- | --- |
| M1 Commerce API seeded from the dataset (120 restaurants, 3,000 dishes) | ✅ | `apps/server/src/services`, `/api/*` |
| M2 Remote MCP server over Streamable HTTP, bearer token per user | ✅ 14 tools | `/mcp`, `apps/server/src/mcp/server.ts` |
| M3 `POST /api/eval/token` → token that works as the MCP bearer | ✅ verified live | [Test token and MCP](#test-token-and-mcp) |
| M4 Genie web agent: streaming chat, visible tool calls, live cart | ✅ | `apps/web/src/genie` |
| M5 Guardrails: diet, allergens, budget, confirm before ordering, ₹2,000 second yes, prompt injection | ✅ in code | `apps/server/src/domain`, [Guardrails](#guardrails) |
| M6 Eval over ≥ 25 sample requests: success, violations, tool calls, latency, cost | ✅ 25/25, 0 violations | [Evals](#evals-m6) |
| G1 Streaming replies with a readable tool-call trace | ✅ plus a JSON view of every call | screenshot below |
| G2 Preference memory ("your usual") | ✅ `get_usual` tool + nudges from order history | |
| G3 Live order tracking pushed into the chat | ✅ SSE, plus a live map | |
| Bonus: voice ordering (speech in and out) | ✅ Hindi and English | |
| Bonus: Hinglish | ✅ replies in the customer's language | |
| Bonus: suggestions by time of day | ✅ nudges by meal time and order history | |
| Bonus: group orders, weather-based suggestions | ❌ not built | |
| README, ARCHITECTURE.md | ✅ | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Walkthrough: why the confirmation id lives in code; how Genie decides to ask or act; one eval failure and the fix | ✅ | [ARCHITECTURE.md](ARCHITECTURE.md) |

## Test results

| Suite | Result |
| --- | --- |
| Server (Vitest: policy, API, MCP, Genie, providers, OAuth, deployment, admin, maps, nudges) | **110 passed** |
| Web (Vitest: Genie director, bilingual speech, map route maths) | **15 passed** |
| Eval (M6), 25 sample requests on free models | **25/25 success, 0 constraint violations**, 6.4 tool calls avg, p50 11.6 s / p95 45.8 s, $0 |
| Lint, Prettier, TypeScript, gitleaks (whole history) | clean |
| Live checks on the deployment | `/healthz`, eval token → MCP tool call, OAuth discovery, demo → Genie reply in a browser |

## Features

### Landing page and a one-tap demo
A full-screen first look, and "Try the demo as Reva" (vegetarian, peanut allergy, ₹500 budget): a
private copy per visitor, deleted after 24 hours.

![Landing hero](docs/screenshots/01-landing-hero.png)
![What's waiting for you](docs/screenshots/02-features.png)

### Witty notifications that cut the time to order
Built from your own history (your most-ordered dish, and what you usually order at this hour) and
the time of day. Tap one and Genie starts the order; switch on browser notifications to get the top
one as a notification. Examples of the lines:

- 💘 **Do you have an extra heart?** Because yours was just stolen by Gulab Jamun. Order it now, we won't tell anyone.
- 🍛 **Biryani is not a food, it's an emotion.** And your emotion is calling: Paneer Biryani, the way you like it.
- 🥞 **Dosa-n't you miss me?** Masala Dosa is crispy, hot and one tap away.
- 🌙 **Dinner plans? Done.** Skip the "what should we eat" debate. Genie has three ideas ready.

![Notifications](docs/screenshots/03-notifications.png)

### Genie, with a visible (and verifiable) tool trace
Every step Genie takes is shown as it happens; **{ } JSON** reveals the exact tool, arguments,
duration and result (confirmation ids masked).

![Genie JSON trace](docs/screenshots/04-genie-json-trace.png)

### Speaks Hindi, understands Hindi
Pick **EN / हिं** for the microphone, speak, watch the words appear, press Send. Genie answers in the
language you used, and 🔈 reads replies aloud with a Hindi voice for Hindi parts. A real exchange:

> **You:** मुझे ₹300 के अंदर कुछ तीखा शाकाहारी खाना चाहिए
>
> **Genie** (after `search_restaurants`): ₹300 के अंदर तीखा शाकाहारी खाना नहीं मिला। क्या मैं ₹300 से
> थोड़ा ऊपर (जैसे ₹400 तक) देखूँ, या कम तीखा (mild) विकल्प दिखाऊँ?

Speech uses the browser's own engines: free, and no audio is sent to our servers.

### The Genie avatar
Pick him or her. Poses come from real events (listening, searching, found, cart, waiting for your yes,
success, error), with confetti on success, emoji reactions, and food orbiting around Genie.

### Location: pick your door, track the rider
Set your delivery pin on a map (tap, drag or use my location). After you order, the tracking page
shows the restaurant, your home, the route and the rider moving to you. Free OpenStreetMap tiles.

![Live tracking map](docs/screenshots/05-live-tracking-map.png)
![Address map](docs/screenshots/06-address-map.png)

### Owner dashboard
`/admin` (only for emails in `ADMIN_EMAILS`): orders and revenue, orders per hour and by city, top
restaurants, Genie usage against the free quota, a "who is doing what" feed and system health.

The project has three parts, all served by one Node process:

| Part             | Where                         | What it does                                                                                                   |
| ---------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Commerce API     | `/api/*`                      | Restaurants, menus, cart, pricing and offers, checkout, orders, live tracking (SSE), accounts                  |
| Remote MCP       | `/mcp`                        | Streamable HTTP MCP server; a bearer token per user; 14 tools                                                  |
| Genie + web app  | `/`                           | React storefront with a Genie window: streaming replies, visible tool calls, live cart, confirm-to-order    |

Genie uses the **same MCP tools** as external clients, in-process. Diet, allergen and budget rules are
enforced by the server on every call, so neither the model nor an MCP client can get around them.

![Architecture](docs/architecture/architecture.png)

The diagram's source is [`docs/architecture/architecture.html`](docs/architecture/architecture.html).

## Quick start

Needs Node 22.12+ and pnpm 9 (`corepack enable`).

```bash
pnpm install
cp .env.example .env          # then add ANTHROPIC_API_KEY to turn Genie on (optional)
pnpm dev                      # API on :8787, web app on http://localhost:5173
```

Without an API key everything works except the Genie chat. Data lives in an embedded Postgres
(PGlite) under `.data/`; set `DATABASE_URL` to use a real PostgreSQL. The catalogue (120 restaurants,
3,000 dishes) is seeded from `dataset/twiggy_genie_v1` on first start.

## Test token and MCP

Get a token for a synthetic customer with the stated preferences:

```bash
curl -s -X POST http://localhost:8787/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tw_..."}
```

Use it as the bearer token for `http://localhost:8787/mcp`:

- **MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport "Streamable HTTP", URL
  `http://localhost:8787/mcp`, header `Authorization: Bearer tw_...`.
- **Claude Desktop / Claude Code:** add a remote MCP server with that URL and header, e.g.
  `claude mcp add --transport http twiggy http://localhost:8787/mcp --header "Authorization: Bearer tw_..."`.

Signed-in customers can also create and revoke their own MCP tokens on the Account page.

**Tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `remove_from_cart`,
`clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `list_orders`,
`get_profile`, `get_usual`.

`preview_order` returns a single-use `confirmationId` (5-minute expiry, tied to the exact cart and
total); `place_order` requires it. Orders above ₹2,000 ask for explicit confirmation (MCP elicitation).

## Guardrails

- **Diet and allergens:** unsafe dishes are filtered from search and menus and rejected again at
  add-to-cart and at checkout. Restrictions the customer states in chat ("no peanuts today") tighten
  the rules for that conversation; they can never loosen them.
- **Consent:** Genie cannot place an order by itself. It prepares a preview; the order is placed only
  when the customer clicks Confirm or clearly says yes (twice above ₹2,000).
- **Prompt injection:** restaurant text is treated as data; 8 seeded descriptions that try to give
  instructions are flagged at ingest and shown to the model as untrusted.
- **Spend:** estimated Claude cost is capped per customer and across all customers per day, with an
  off switch. A customer who is mid-order always gets to finish: placing, tracking and delivery never
  need the model. See `GENIE_*` in `.env.example`.
- **Security:** argon2id passwords, HttpOnly session cookies, hashed tokens, Origin checks on writes,
  strict CSP, rate limits, account lockout, no secrets in the repo (gitleaks in CI).

## Evals (M6)

`pnpm --filter @twiggy/server eval` runs Genie end to end on the dataset's sample requests (intents
1-25 by default; pass `-- 1-40` for all) against a private throwaway database, with a simulated
customer who answers a clarifying question once and confirms previews with the Confirm button.
Every run is graded from the event trace and the database, never from what the model says.

Latest run (free models only):

| Metric | Result |
| --- | --- |
| Intents run end to end | 25 (ids 1-25) |
| Task success | 100% (25/25) |
| Constraint violations | 0 |
| Runs lost to provider errors | 0 |
| Average tool calls per intent | 6.4 |
| Average model calls per intent | 7.3 |
| Latency per intent, p50 / p95 | 11.6s / 45.8s |
| Tokens | 5,17,683 |
| Cost | $0 (free tiers: groq:openai/gpt-oss-120b, groq:qwen/qwen3.8-27b, groq:openai/gpt-oss-20b, gemini:gemini-3.5-flash, gemini:gemini-3.5-flash-lite) |

Per-intent results, grading rules and notes (including the ₹2,000 rule reruns):
[apps/server/evals/results.md](apps/server/evals/results.md). Raw data: `evals/results.json`.

## Commands

| Command                   | Does                                                                        |
| ------------------------- | --------------------------------------------------------------------------- |
| `pnpm test`               | Unit, policy, API, MCP and Genie tests (scripted model, no API calls)       |
| `pnpm exec playwright test` | Browser tests against a running app (`E2E_BASE_URL`, default `:5173`)     |
| `pnpm lint` / `pnpm typecheck` | ESLint + Prettier / TypeScript                                         |
| `pnpm build && pnpm start` | Production build; the server also serves the web app                       |
| `docker build -t twiggy .` | Single image, non-root, with the dataset and web app                       |

In production set `NODE_ENV=production`, an `https://` `PUBLIC_ORIGIN`, `DATABASE_URL`, and
`EVAL_TOKEN_ENABLED=false` unless you are running an evaluation.

## Deploy to Vercel (free)

The web app is served from Vercel's CDN and one Vercel Function runs the API, MCP server and Genie
(`vercel.json`, `api/index.mjs`). The build migrates and seeds the database, so functions start fast.

1. **Import** the GitHub repo in Vercel (Add New → Project). Keep the defaults: `vercel.json` sets the
   install, build and output settings.
2. **Database:** project → Storage → Create Database → **Neon** (free) → connect to the project. This
   sets `DATABASE_URL`.
3. **Optional, recommended:** Storage → **Upstash Redis** (free) → connect. Rate limits then hold
   across instances.
4. **Environment variables** (Settings → Environment Variables), for Production and Preview:
   - `GROQ_API_KEY` and/or `GEMINI_API_KEY`: Genie's free model providers
   - `CRON_SECRET`: any long random value (`openssl rand -hex 32`); protects the daily cleanup job
   - `ADMIN_EMAILS`: comma-separated emails allowed to see the admin dashboard
5. **Redeploy** (Deployments → ⋯ → Redeploy) so the build runs with the database attached.
6. Check `https://<your-app>.vercel.app/healthz` returns `{"ok":true}`, then connect an MCP client
   to `https://<your-app>.vercel.app/mcp`.

`PUBLIC_ORIGIN`, proxy trust, pool size and stream limits are derived from Vercel's own variables;
set them only to override. Free tiers have no uptime guarantee and Neon sleeps when idle, so the
first request after a quiet spell takes about a second longer.

## Repository guide

- `apps/server`: Fastify API, MCP server, Genie agent, Drizzle schema and migrations
- `apps/web`: React storefront and Genie panel
- `packages/contracts`: Zod schemas shared by server and web
- `e2e`: Playwright tests
- [`docs/PLAN.md`](docs/PLAN.md): architecture and how each requirement is met
- [`ARCHITECTURE.md`](ARCHITECTURE.md): components, MCP and OAuth, guardrails, model layer, deployment
- [`docs/HOW_IT_WORKS.md`](docs/HOW_IT_WORKS.md): every detail of how it works, written for learning
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md): how everything works, as a presenter's script
- [`docs/DECISIONS.md`](docs/DECISIONS.md): why things are the way they are, by category
- [`knowledge/graph.html`](knowledge/graph.html): the project's decisions and problems as a graph
- [`.claude/skills/project-standards/SKILL.md`](.claude/skills/project-standards/SKILL.md): project rules
