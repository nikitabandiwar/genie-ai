# Twiggy Genie

Food delivery for six Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune), with
**Genie**, an AI assistant that searches, builds your cart and places the order once you say yes.

The project has three parts, all served by one Node process:

| Part             | Where                         | What it does                                                                                                   |
| ---------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Commerce API     | `/api/*`                      | Restaurants, menus, cart, pricing and offers, checkout, orders, live tracking (SSE), accounts                  |
| Remote MCP       | `/mcp`                        | Streamable HTTP MCP server; a bearer token per user; 14 tools                                                  |
| Genie + web app  | `/`                           | React storefront with a Genie side panel: streaming replies, visible tool calls, live cart, confirm-to-order    |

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
