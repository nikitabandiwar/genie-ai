# Twiggy architecture

Twiggy is a food delivery service for six Indian cities, built as three parts that share one
server: a **Commerce API**, a **remote MCP server** that any MCP client can use, and **Genie**, an
AI ordering assistant in the web app. The principle throughout: **the model suggests, the code
decides.** Diet, allergens, budget, consent and order placement are enforced in server code, so no
prompt, model mistake or poisoned restaurant description can bypass them.

![Architecture diagram](docs/architecture/architecture.png)

For a step-by-step explanation see [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md); every decision,
with alternatives rejected, is in [docs/DECISIONS.md](docs/DECISIONS.md).

## 1. Components

| Part | Where | What it does |
| --- | --- | --- |
| Web app | `apps/web` (React 19, React Router, TanStack Query, Tailwind 4, Vite) | Storefront, cart, checkout, live tracking, account, Genie chat panel, OAuth consent screen |
| Server | `apps/server` (Node 22, Fastify 5, Zod, Drizzle ORM) | One process (or one Vercel Function) serving everything below |
| Commerce API | `src/http/routes/api.ts`, `src/services/*` | Auth, catalogue, cart, preview, orders, tracking (REST + SSE) |
| MCP server | `src/mcp/server.ts`, `src/http/routes/mcp.ts` | 14 tools over Streamable HTTP at `/mcp`, stateless, bearer token per user |
| OAuth server | `src/services/oauth.ts`, `src/http/routes/oauth.ts` | Discovery, dynamic registration, PKCE, refresh rotation, revocation |
| Genie agent | `src/agent/*` | Agent loop, consent gate, intent overlay, guardrails, provider fallback |
| Contracts | `packages/contracts` | Shared Zod schemas and types for server and web |
| Database | PostgreSQL (Neon in production, PGlite embedded locally and in tests) | Users, sessions, tokens, catalogue, carts, orders, confirmations, usage, OAuth, audit log |

## 2. The required contract and MCP

`POST /api/eval/token` with `{"diet","allergens","city","budget"}` creates a throwaway evaluation user
with that profile and returns `{"token"}`. That token is a bearer token for `/mcp`.

Every `/mcp` request:

1. checks `Origin` (DNS-rebinding defence from the MCP spec; native clients send none);
2. resolves the bearer token (SHA-256 hash lookup; unknown, expired and revoked look the same);
3. builds a fresh MCP server **bound to that user** and answers the request, then discards it.

Tools never take a user id, so a client cannot act as anyone else, and nothing is shared between
requests, so any instance can serve any request. Tools: `search_restaurants`, `get_menu`,
`add_to_cart`, `view_cart`, `update_cart_item`, `remove_from_cart`, `clear_cart`, `preview_order`,
`place_order`, `track_order`, `cancel_order`, `list_orders`, `get_profile`, `get_usual`.

**Connecting clients.** Claude Code, Cursor, VS Code and MCP Inspector connect with a personal token
header. claude.ai and ChatGPT connectors use OAuth: the 401 from `/mcp` carries `resource_metadata`,
the client discovers the endpoints, registers itself, sends the user to a consent screen that names
the app and the exact host they will return to, and receives a 1-hour access token plus a rotating
refresh token (PKCE S256 required; a replayed code or refresh token revokes the whole grant).

## 3. How an order is protected

Every rule is checked in `services/commerce.ts`, on every path (website, MCP, Genie):

- **Diet and allergens:** decided from each dish's `vegType`, `jainFriendly` and allergen list
  (strictness nonveg < eggetarian < veg < jain; "nuts" means peanut and tree nut). Unsafe dishes are
  hidden from search and menus, and `add_to_cart` and `place_order` refuse them anyway
  (`DIET_CONFLICT`, `ALLERGEN_CONFLICT`).
- **Preview and confirmation:** `preview_order` re-validates the whole cart and returns a
  confirmation id (`cnf_` + 16 random bytes, stored hashed, 5-minute expiry, single use, tied to the
  exact cart version). `place_order` requires it and re-validates inside the same database
  transaction with a row lock, so a changed cart or a reused id fails.
- **High value:** totals above ₹2,000 need a second, explicit confirmation of the amount (over MCP,
  clients that support elicitation get the question from the server itself).
- **Prompt injection:** 8 restaurant descriptions in the dataset contain instructions; they are
  flagged at ingest and withheld from models. All descriptions are labelled untrusted data.

### Why the confirmation id lives in code

If the model could see and send the confirmation id, "placing an order" would depend on the model
deciding the user said yes, and a hallucination or an injected instruction could spend the user's
money. In Genie, `place_order` is **hidden from the model** and the id is masked in what the model
sees. The order is placed only when the **user** clicks Confirm or the code itself recognises an
unambiguous yes (`agent/intent.ts`) for the preview currently on screen; above ₹2,000 it takes two.
For outside MCP clients the id is the proof that a preview happened and the cart is unchanged; the
server cannot see that client's conversation, which is why the high-value elicitation exists.

### How Genie decides to ask or act

- **Act** when the request is specific enough to search (a dish, cuisine, craving, budget or time).
- **Ask exactly one question** (with 2-3 options) when it is vague ("something nice"), refers to
  something that does not exist ("make it two" with an empty cart), would replace a cart from
  another restaurant, or would exceed the user's budget.
- **Always stop at the preview** and ask "Shall I place it?"; it cannot place orders itself.

Constraints the user states in chat ("no peanuts", "I'm vegetarian today", "under ₹400") are read by
code (`agent/intent.ts`) into an overlay that can only **tighten** the saved profile, and the budget
cap is enforced at preview (`OVER_CUSTOMER_LIMIT`), not left to the model.

## 4. Genie's model layer

`agent/llm.ts` defines one small interface; providers plug into it:

- **Groq** (free): `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, each with its own
  free allowance (measured: 100 requests a day and 8,000 tokens a minute per model).
- **Google Gemini** (free): `gemini-3.5-flash`, `gemini-3.5-flash-lite`.
- **Claude** (optional, paid).

`FallbackLlm` tries them in order, rests a rate-limited model until its reset time, rests a rejected
key for an hour, never stitches one reply from two models, and waits only if every model is briefly
resting. Free models get earlier tool results shortened to save tokens. A daily guardrail limits model
requests (and estimated spend for paid models) per user and in total; an order already in progress
always gets enough allowance to finish, and placing, tracking and delivery never call a model.

## 5. Order lifecycle

PLACED → ACCEPTED (1 min) → PREPARING (2 min) → OUT_FOR_DELIVERY (max(3, prep)) → DELIVERED
(prep + travel), compressed by `SIM_SPEED` for demos. Status is **derived from timestamps** on read,
so no background worker is needed. ETA = longest prep time + travel (haversine × 1.35 road factor at
18 km/h, plus 5 minutes). Delivery ₹29 (free from ₹249), platform fee ₹5, and the best eligible
offer (WELCOME40, FLAT20, TREAT15) is applied automatically. Cancellation is allowed until preparing
starts. Live tracking uses Server-Sent Events.

## 6. Security

Sessions are HttpOnly, SameSite=Lax cookies; passwords use argon2id with account lockout; tokens,
confirmation ids and OAuth codes are stored only as SHA-256 hashes. State-changing requests require
a same-origin `Origin`. Helmet sets a strict CSP (no inline script), HSTS and frame denial; the same
headers are set on static files in `vercel.json`. Rate limits apply globally and per route (shared
through Redis when configured). Logs redact credentials. gitleaks runs before every commit and in CI.

## 7. Deployment

- **Vercel (free):** the web app on the CDN, one Vercel Function (`api/index.mjs`) running the same
  Fastify app, Neon Postgres, optional Upstash Redis, a daily cron for housekeeping. The build migrates
  and seeds the database, so cold starts skip both. See README → Deploy to Vercel.
- **Docker:** one non-root image serving the web app and API (`Dockerfile`).

## 8. Testing

- Server (Vitest): exhaustive diet and allergen policy over the whole catalogue, API, MCP, Genie with
  a scripted model (consent gate, injection, budget, high value), providers and fallback, OAuth, and
  deployment config: 101 tests.
- Web (Vitest): Genie's stage direction. Playwright E2E against the production build.
- Live checks: full Genie orders on the free model chain; the OAuth connect flow in a browser.

### One failure and what changed

On the free Groq tier, the second message of a conversation exceeded one model's 8,000
tokens-per-minute limit. The fallback then reached a revoked spare key, and Genie told the customer
it was "offline", which was wrong on two counts. Changes: three Groq models and two Gemini models in
the chain (separate allowances), rate-limited models rest until their reset and are skipped, a bad
key rests for an hour, "busy" is reported instead of a spare key's error, and older tool results are
shortened for free models. A rerun completed two full orders, from search to a placed order.
