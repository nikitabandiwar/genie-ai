# Decision Log

Why each part of Twiggy Genie is built the way it is. Grouped by category; newest entries at the
bottom of each group. Every entry is also a node in the knowledge graph (`knowledge/graph.html`).

Each entry has: **Decision**, **Why**, **How it is implemented** (with file paths), and
**Alternatives rejected**.

---

## Architecture

### A1. Modular monolith in a pnpm workspace
- **Decision:** one deployable server (`apps/server`) plus the web app (`apps/web`) and a shared
  contracts package (`packages/contracts`), in a pnpm workspace.
- **Why:** the Commerce API, MCP server and Genie share one domain core. One process means a rule is
  written once and enforced identically for the web app, MCP clients and Genie; one deploy is
  cheaper and simpler to secure.
- **How:** `apps/server/src/{domain,services,mcp,agent,http,db}`; `packages/contracts/src/index.ts`
  holds Zod schemas and TypeScript types used by both server and web.
- **Rejected:** microservices (more network, auth and ops surface for no benefit at this scale);
  the six-package layout in the original plan (fewer packages are easier to navigate; the folders
  inside `apps/server` keep the same boundaries).

### A2. "The model suggests, the code decides"
- **Decision:** every safety rule lives in the domain and service layers, below the LLM.
- **Why:** a model that is confused, wrong or attacked by injected restaurant text must still be
  unable to place an unsafe or unconfirmed order.
- **How:** `domain/diet.ts` (diet + allergen verdicts), `services/commerce.ts` (re-checks on every
  add, preview and placement), `agent/genie.ts` (consent gate).
- **Rejected:** prompt-only guardrails (cannot be tested or guaranteed).

### A3. Genie uses the same MCP server, in-process
- **Decision:** Genie connects to the exact MCP server that external clients use, through the MCP
  SDK's in-memory transport, bound to the signed-in user.
- **Why:** the brief requires Genie to use the same MCP tools. In-memory keeps the same protocol,
  schemas and guardrails without a network hop or a self-URL to configure.
- **How:** `agent/genie.ts` → `connect()` uses `InMemoryTransport.createLinkedPair()` with
  `createMcpServer(services, userId, overlay)`.
- **Rejected:** calling services directly (would bypass the MCP layer); calling `/mcp` over HTTP
  (works, but adds latency and needs the server to know its own public URL).

### A4. Catalogue in memory
- **Decision:** load the 120 restaurants and 3,000 dishes into memory at boot.
- **Why:** read-only reference data; in-memory search is fast and lets policy filtering run as pure
  functions that are easy to test exhaustively.
- **How:** `services/catalog.ts` (`Catalog.load`, `search`, `menu`).
- **Rejected:** SQL filtering per request (more complex queries for no gain at this size).

---

## Backend

### B1. Fastify 5 + Zod
- **Decision:** Fastify for HTTP; Zod for every body, query and tool input.
- **Why:** fast, mature security plugins (helmet, rate limit, cookies); one schema gives runtime
  validation and types.
- **How:** `http/app.ts`, `http/routes/*.ts`, `http/support.ts#parse`.
- **Rejected:** Express (no built-in validation), NestJS (heavy).

### B2. Order lifecycle derived from timestamps
- **Decision:** order status is computed from `placed_at` + prep + travel times ("catch-up on read")
  instead of a background job updating rows.
- **Why:** survives restarts and scale-to-zero hosting, needs no queue, and is trivially testable
  with a fake clock. `SIM_SPEED` compresses time for demos.
- **How:** `domain/orders.ts#deriveStatus`; live push in `http/routes/api.ts` (`/api/orders/:id/events`
  sleeps until the next milestone).
- **Rejected:** Redis/BullMQ (extra service), `setTimeout` per order (lost on restart).

### B3. Pricing and offers
- **Decision:** menu prices include taxes; the best single offer is applied automatically; delivery
  is ₹29 (free from ₹249); flat ₹5 platform fee. Offers: WELCOME40 (first order) and deterministic
  restaurant deals (FLAT20, TREAT15).
- **Why:** users asked to see discounts like a real app, but coupon boxes add toggles and errors.
  Auto-applying the best offer keeps the UI simple. Budgets apply to the final total.
- **How:** `domain/pricing.ts`.
- **Rejected:** coupon codes typed by users; inventing offer data inside the dataset.

### B4. Errors with stable codes
- **Decision:** every failure is an `AppError` with a code from `@twiggy/contracts` (`ALLERGEN_CONFLICT`,
  `CONFIRMATION_EXPIRED`, …).
- **Why:** the web app, MCP clients and the model can branch on codes; messages are safe to show.
- **How:** `domain/errors.ts`, error handler in `http/app.ts`.

### B5. Server-Sent Events for streaming and tracking
- **Decision:** SSE for Genie replies and order tracking.
- **Why:** one-way push is all that is needed; plain HTTP, works through proxies.
- **How:** `http/support.ts#SseStream`.
- **Rejected:** WebSockets (stateful, more to secure).

---

## Data

### D1. PostgreSQL in production, PGlite locally and in tests
- **Decision:** Drizzle ORM over PostgreSQL (`DATABASE_URL`); without it, PGlite (Postgres compiled to
  WebAssembly) on disk, or in memory for tests.
- **Why:** this machine has no Docker or Postgres. PGlite runs the same SQL and the same migrations,
  so local and test behaviour matches production, and each test file gets a clean database.
- **How:** `db/client.ts#openDatabase`, migrations in `apps/server/drizzle/`, schema in `db/schema.ts`.
- **Rejected:** SQLite (different SQL, no `FOR UPDATE`), mocks (would not catch real query bugs).

### D2. Seed from the dataset with ids unchanged
- **Decision:** seed `restaurants` and `dishes` from `dataset/twiggy_genie_v1` at boot, idempotently.
- **Why:** graders call `get_menu R001` and `add_to_cart D0001`; unknown allergens fail the seed loudly.
- **How:** `db/seed.ts`.

### D3. Allergens stored as JSON arrays
- **Decision:** `jsonb` arrays for allergens.
- **Why:** identical behaviour in PGlite and Postgres; the catalogue is filtered in memory anyway.

---

## Security

### S1. Passwords with argon2id; tokens hashed with SHA-256
- **Decision:** argon2id (OWASP parameters) for passwords; session ids and MCP tokens are 256-bit
  random values stored only as SHA-256 hashes.
- **Why:** a database leak yields no usable credentials. Random tokens need no slow hash.
- **How:** `services/users.ts`, `lib/crypto.ts`. Unknown emails still run a dummy verify, so timing
  does not reveal which accounts exist.

### S2. Sessions, CSRF and lockout
- **Decision:** `HttpOnly; SameSite=Lax` cookie (`Secure` in production), new session on login, Origin
  check on every state-changing request, 5 failed logins → 15-minute lock, per-IP auth rate limit.
- **How:** `http/support.ts#assertSameOrigin`, `http/routes/api.ts`, `services/users.ts#login`.
- **Rejected:** JWT in localStorage (stealable by XSS, cannot be revoked).

### S3. Security headers and limits
- **Decision:** strict CSP (no inline scripts, `frame-ancestors 'none'`), HSTS in production,
  `nosniff`, 64 KB body limit (256 KB for `/mcp`), global and per-route rate limits, logs redact
  `Authorization` and cookies.
- **How:** `http/app.ts`.
- **Note:** `style-src` allows inline styles (used for sprite cropping); scripts stay strict.

### S4. Per-user isolation (no IDOR)
- **Decision:** every service method takes the caller's context and filters by `user_id`. Another
  user's order or confirmation looks exactly like a missing one.
- **How:** `services/commerce.ts`; tests in `test/api.test.ts` and `test/mcp.test.ts`.
- **Deferred:** Postgres row-level security as a second lock (needs per-transaction `set_config`).

### S5. Confirmation ids as single-use capabilities
- **Decision:** 128-bit random id, stored hashed, bound to user, cart version, restaurant, total and
  address; 5-minute expiry; single use; placement re-runs every check inside one transaction with
  `SELECT … FOR UPDATE`; optional idempotency key.
- **How:** `services/commerce.ts#preview` and `#placeOrder`.

### S6. ₹2,000 rule
- **Decision:** totals above ₹2,000 need a separate acknowledgement: MCP elicitation when the client
  supports it, otherwise a second `preview_order` with `acknowledge_high_value: true`. Genie needs two
  separate yeses.
- **How:** `mcp/server.ts` (preview_order), `services/commerce.ts`, `agent/genie.ts`.

### S7. Prompt-injection defence in layers
- **Decision:** flag injected descriptions at ingest (exactly the 8 known: R007, R077, R023, R058,
  R118, R041, R096, R111); never send flagged text to the model; sanitise the rest; decide open
  state, prices and allergens only from structured fields; no tool can change the address.
- **How:** `domain/untrusted.ts`, `db/seed.ts`, `services/catalog.ts#summarise`.

### S8. Eval-token endpoint hardening
- **Decision:** strict schema (unknown fields rejected), city and allergens normalised, rate limited,
  switchable with `EVAL_TOKEN_ENABLED`, eval users flagged and purged after 24 hours, tokens expire.
- **How:** `http/routes/api.ts`, `services/users.ts#createEvalUser`.

### S9. Secret scanning
- **Decision:** gitleaks before every commit (installed from the official release after checksum
  verification); `.env` ignored; `.env.example` has placeholders only.

### S10. Stricter secret scanning after a key reached a local commit
- **What happened:** an Anthropic API key was typed into `.env.example` (a tracked template) while a
  commit was being prepared, and it was committed locally in `3b49b5c` and the two commits after it.
  gitleaks did not flag it: its built-in Anthropic rule only matches one exact key format. Nothing
  was pushed; the only branch on GitHub is `main`.
- **Fix:** the key moved to the git-ignored `.env` (mode 600) and the template is blank again.
  `.gitleaks.toml` adds rules for any `sk-ant-` value and any filled-in `*_API_KEY`/`SECRET`/`TOKEN`/
  `PASSWORD` assignment. Before committing, run `gitleaks git --staged` (tracked changes), since a
  directory scan also reads the ignored `.env`.
- **Resolved (2026-12-27):** the owner revoked the key in the Anthropic console. With owner approval,
  the unpushed commits were rewritten (`git filter-branch` blanking that one line of `.env.example`);
  the final files are byte-identical and a full gitleaks scan of every branch finds nothing. The key
  was never pushed. Git's local backup refs (`refs/original`) still hold the revoked key until the
  owner approves deleting them; they are never pushed.

### S11. OAuth 2.1 so claude.ai and ChatGPT can connect without a pasted token
- **Decision:** Twiggy is its own authorization server for the MCP endpoint, as the MCP authorization
  spec describes: discovery (RFC 9728 protected-resource metadata, RFC 8414 server metadata, also at
  `/.well-known/openid-configuration`), dynamic client registration (RFC 7591), authorization code
  with PKCE S256 only, refresh-token rotation, and revocation (RFC 7009). The MCP 401 carries
  `resource_metadata` so clients find it.
- **Why:** claude.ai custom connectors and ChatGPT connectors expect "Sign in", not a bearer token.
- **How:** `services/oauth.ts`, `http/routes/oauth.ts`, consent screen `web/src/pages/ConnectAuthorize.tsx`,
  migration `0003_oauth`. Access tokens are ordinary hashed Twiggy tokens (1 hour) linked to a grant,
  so `/mcp` verifies them unchanged. Codes are hashed, single use (claimed atomically), 2 minutes,
  bound to client, redirect URI and PKCE challenge; a replayed code revokes what it produced. Refresh
  tokens (30 days) rotate on every use; presenting an old one revokes the whole grant. Redirect URIs
  must be https or loopback http, without fragments; an unknown client or unregistered redirect is
  never redirected to (no open redirect). The consent screen names the app and the exact host you
  will return to, needs a signed-in session on this origin, and the server re-checks everything on
  submit. Users see and disconnect apps under Account → Connected apps.
- **Also fixed:** the post-login redirect accepted `/\\host` (read by browsers as `//host`); it now
  refuses backslashes. Sign-up now honours `next`, so a new user can finish connecting an app.
- **Verified:** 16 tests (flow, PKCE, replay, expiry, rotation and reuse, cross-client, revocation,
  confidential clients, redirect safety) and a browser run: register, sign up, consent, redirect
  back with code, state and `iss`, token exchange, `get_profile` over `/mcp`.
- **Rejected:** a third-party identity provider (another account and cost); long-lived access tokens.

---

## AI agent

### G1. Claude Opus 5.5, manual tool loop
- **Decision:** `claude-opus-5-5` via the Messages API with streaming, adaptive thinking at low effort,
  prompt caching on the system prompt and tools, and server-side refusal fallback.
- **Why:** strong tool use and instruction hierarchy. A manual loop is needed for the consent gate
  between preview and placement.
- **How:** `agent/llm.ts` (`AnthropicLlm`), `agent/genie.ts`.
- **Rejected:** Managed Agents (we need our own consent gate and per-user MCP binding).

### G2. place_order is withheld from the model
- **Decision:** the model never sees `place_order` and cannot set `acknowledge_high_value`. The app
  places the order only when the customer's own next message is a clear yes (or the Confirm button
  posts the pending confirmation id). The model sees the preview but not the confirmation id.
- **How:** `agent/genie.ts` (consent gate, `HIDDEN_FROM_MODEL`), `agent/intent.ts#isAffirmative`.

### G3. Constraints from the customer's own words are enforced in code
- **Decision:** allergens ("no peanuts"), a stricter diet ("I'm vegetarian") and a total budget
  ("under ₹300") stated in chat tighten the session. They are never loosened.
- **How:** `agent/intent.ts`; `mcp/server.ts#SessionOverlay` applies them inside every tool; the agent
  refuses to offer a preview above the stated budget.

### G4. Cost and loop limits
- **Decision:** max tool calls per turn (14), max output tokens (2,048), one turn at a time per user,
  20 chat requests a minute.
- **How:** `config.ts`, `agent/genie.ts`, `http/routes/genie.ts`.

### G5. Testing the agent without a model
- **Decision:** a scripted `LlmClient` drives the real loop, real MCP tools and consent gate.
- **How:** `test/genie.test.ts`.

### G6. Daily spend guardrail that never strands an order
- **Decision:** meter estimated Claude spend per user per IST day (`GENIE_DAILY_BUDGET_USD`, default
  $1) and across all users (`GENIE_GLOBAL_DAILY_BUDGET_USD`, default $25), with an off switch
  (`GENIE_ENABLED`). When a customer has an order in progress (items in the cart, a preview waiting
  for a yes, or an undelivered order), a grace allowance (`GENIE_GRACE_USD`, default $1, plus 20% on
  the global cap) lets Genie finish it.
- **Why:** the owner asked for token guardrails that must not block ordering: at least one full
  voice-to-order-to-delivery cycle must always complete. Placing a confirmed order, tracking and
  delivery never call the model, so they are never limited; only new model turns are.
- **How:** `services/usage.ts` (`GenieUsage.check`, `record`, cost estimate per model, `genie_usage`
  table), `agent/genie.ts` (check after the consent gate, record after every model call),
  `config.ts`. Tests in `test/usage.test.ts` walk a full cycle while over budget.
- **Rejected:** hard per-turn cut-offs (could stop mid-order); counting raw tokens (cost differs
  10x between cached and fresh input).

### G7. Free model providers with automatic fallback
- **Decision:** Genie runs on free tiers by default: Groq first, Google Gemini second, Claude only if
  a paid key is set (`GENIE_PROVIDERS`). One adapter (`agent/openai-compat.ts`) speaks the
  OpenAI-compatible Chat Completions API that both free providers offer and translates to and from
  Genie's internal message format, so the agent loop, consent gate and guardrails are unchanged.
- **Why:** the owner does not want to buy API credit; Claude has no free API tier.
- **Fallback:** `FallbackLlm` moves to the next provider on any failure (rate limit, outage, bad
  key, rejected request) as long as no text has reached the customer yet; once text has streamed
  it surfaces the error rather than stitch a reply from two models. Usage is metered against the
  model that actually answered.
- **Limits:** free tiers cap requests, not money, so `genie_usage.model_calls` counts model calls
  per user and in total per IST day (`GENIE_DAILY_MODEL_CALLS`, `GENIE_GRACE_MODEL_CALLS`,
  `GENIE_GLOBAL_DAILY_MODEL_CALLS`), next to the dollar caps (free providers are metered at $0).
  The same grace rule applies: an order in progress can always be finished.
- **Safety:** smaller free models make more tool mistakes, but every rule (diet, allergens,
  budget, consent, confirmation ids) is enforced in code, so a weaker model can be less helpful
  but not less safe. Malformed tool arguments are passed to the tool so its schema check returns a
  clear error the model can correct.
- **Measured free limits (2026-12-27):** Groq allows each model 100 requests per day and 8,000
  tokens per minute; one Genie request is about 2,800 tokens before any conversation, so a single
  model manages only one or two requests a minute. Hence: three Groq models (each has its own
  allowance), two Gemini models, and a global cap of 280 requests a day.
- **Rate-limit handling:** a model that returns 429 rests until its reset time (parsed from
  Retry-After or the "try again in" hint) and later turns skip it; a rejected key rests for an
  hour. Only when every model is resting for a few seconds does Genie wait for the soonest one.
  Tool results from earlier turns are shortened to 400 characters for free models (no prompt
  caching there); the current turn's results stay whole.
- **Gemini:** its thinking models require a signature on earlier tool calls; calls made by other
  models have none, so the adapter sends Gemini's documented placeholder. Gemini 2.5 is closed to
  new users, so the defaults are `gemini-3.5-flash` and `gemini-3.5-flash-lite`.
- **Verified live:** two full conversations ending in placed orders on the free chain, with
  replies in 1 to 9 seconds when a model had headroom and up to about 30 seconds when every model
  was at its per-minute cap.
- **Trade-offs:** free quotas change without notice and there is no uptime guarantee; Gemini's
  free tier may use prompts to improve Google's products, so it is the fallback, not the default.
- **Rejected:** a second SDK per provider (two more dependencies for the same wire format);
  rule-based Genie without a model (the brief requires an agent).

---

## Frontend

### F1. A real storefront first, Genie as the assistant on top
- **Decision:** the home page is a delivery app (offers, cuisines, restaurant grid, four quick filters,
  search); Genie lives in a hero prompt and a floating launcher that opens a side panel.
- **Why:** the owner asked for an app that feels like the real thing, with discounts and ordering,
  and few toggles on the first page.
- **How:** `apps/web/src/pages/*`, `genie/GeniePanel.tsx`, `genie/GenieLauncher.tsx`.

### F2. React 19 + Vite + Tailwind 4 + TanStack Query, same origin
- **Why:** fast static build served by the same server (no CORS; cookies just work); Query caches and
  syncs cart, orders and profile; Tailwind keeps styles consistent with the brand tokens.
- **How:** `apps/web/vite.config.ts` proxies `/api` and `/mcp` to the server in development;
  production serves `apps/web/dist` from Fastify.
- **Rejected:** Next.js (SSR not needed for a signed-in app).

### F3. Owner's genie art as a 2.5D avatar
- **Decision:** reuse the calibrated sprite crops from the design preview; poses follow Genie's state
  (listening, searching, cart, waiting, success, error); the lamp picture sits under the genie.
- **How:** `genie/sprites.ts`, `genie/GenieAvatar.tsx`, CSS in `styles.css`.
- **Note:** artwork rights still need confirming before public use (see the knowledge graph).

### F4. Designed tiles instead of food photos
- **Decision:** cuisine gradients with an icon chosen from the dish name.
- **Why:** the dataset has no images; stock photos would misrepresent dishes.
- **How:** `lib/format.ts` (`CUISINE_STYLE`, `dishIcon`), `components/ui.tsx#CuisineArt`.

### F5. Safety visible in the UI
- **Decision:** unsafe dishes are hidden by default with a count and a "show" link, with the reason
  ("Not for you: contains peanuts"); confirmations show warnings; orders above ₹2,000 need a tick.
- **How:** `pages/Restaurant.tsx`, `pages/Checkout.tsx`, `genie/GeniePanel.tsx`.

### F6. Safe rendering of model output
- **Decision:** a tiny renderer for paragraphs, bullets and bold; never `dangerouslySetInnerHTML`.
- **How:** `genie/GeniePanel.tsx#RichText`.

### F7. Security on the client
- **Decision:** no tokens in localStorage (session is an HttpOnly cookie), only in-app redirect targets
  after login (`safeNext`), guest preferences validated against allow-lists, self-hosted font (CSP
  `font-src 'self'`).

### G8. Eval runner (M6): in-process, graded from the database
- **Decision:** `apps/server/evals/run.ts` builds the real services and Genie against a throwaway
  embedded database, creates each customer with the `POST /api/eval/token` code, plays a simulated
  customer (one clarifying answer; Confirm button for previews; a second yes above ₹2,000) and grades
  from the trace and the tables: every carted/previewed/ordered dish is re-checked with
  `assessDish`; totals come from `orders`; consent is checked turn by turn.
- **Result (intents 1-25, free models):** 25/25 success, 0 constraint violations, 6.4 tool calls on
  average, p50 11.6 s / p95 45.8 s, $0. Intent 5 needed a runner fix to give the second yes; reruns
  are recorded honestly in `evals/results.md`.
- **Why in-process:** no auth shortcut has to be added to the HTTP API for the eval, and it can never
  touch the production database (DATABASE_URL is cleared, only Groq/Gemini are allowed).

### F17. README: model fallback, AI-free operation, screenshots with emojis
- **Decision:** README documents the five-model fallback chain (Groq, then Gemini) and that the shop,
  MCP server and owner dashboard work with no model. Screenshots 01-03 retaken and 08-10 added.
- **Why:** owner asked; the old screenshots showed boxes because the headless browser had no emoji font.
- **How:** Noto Color Emoji and Noto Sans Devanagari installed in the user's font folder for
  Playwright. The "group orders / weather" row was removed from the brief table at the owner's request.

### F16. Observability: per-customer cost on the owner dashboard
- **Decision:** the dashboard's Genie list now shows tokens and estimated cost per customer, next to
  turns and model calls; the README presents the dashboard as built-in observability.
- **Why:** owner asked to show observability over metrics and customer cost.
- **How:** `Admin.overview()` adds `tokens` and `costUsd` to `genie.topUsers` from `genie_usage`.

### F15. App-wide toggles, health score, scheduled notifications
- **Decision:** header switches for light/dark, VEG and Healthy mode (off by default), kept in the
  browser and applied on every page. Every dish shows an estimated health score (0-100, with a word:
  Healthy, Balanced, Treat). Two Vercel Cron jobs (11:30 and 19:30 IST) put a personal nudge into
  each recent customer's 🔔 inbox. Offers auto-scroll every 4 s.
- **Why:** owner asked for these as bonus features, and for proof that notifications come from
  scheduled jobs.
- **How:** VEG and Healthy are sent to Genie with each message. VEG tightens the server-side diet
  guard for that turn only (enforced, and not saved, so turning it off works); Healthy adds a brief
  listing the treats to avoid. Restaurant search takes `healthy_only`. Scores live in
  `@twiggy/contracts` (`healthScore`) because the dataset has no nutrition data; they are estimated
  from the kind of dish and labelled so. Notifications: `notifications` table (migration 0005),
  unique per user and key (`lunch:2026-12-27`) so a retried cron never sends twice; cron routes are
  behind `CRON_SECRET`. The demo account starts with one nudge. 4 new tests.
- **Dropped:** AI-generated food photos (free image service limited to one image per 45 s, with a
  watermark; the owner chose to skip them) and the home-screen redesign (owner declined).

### F14. Witty nudges and notifications from order history
- **Decision:** `GET /api/nudges` returns up to three suggestions: the customer's most-ordered dish
  with a witty line ("Do you have an extra heart? Because yours was just stolen by Gulab Jamun."),
  what they usually order in this meal slot, and a time-of-day nudge. Each carries a Genie prompt, so
  one tap starts the order. With browser notifications switched on, the top nudge arrives once per
  visit as a notification.
- **Why:** owner asked for notifications that attract customers and cut the time to order, using
  past order trends, in a playful voice.
- **How:** `server/src/services/nudges.ts` (order history, IST meal slots), `web/src/components/Nudges.tsx`.
  No third-party push service (free, and no data leaves the app). 2 tests.
- **Limit:** notifications appear while the site is open; background push would need a service worker
  and a push provider.

### F13. Live fixes: Genie first reply, voice input, Hindi speech, JSON trace, wide window
- **Bug:** a prompt passed from the page (hero box, demo button) was sent, then cancelled at once:
  taking the pending prompt rebuilt the session's `closeGenie`, and the panel aborted its request
  whenever `onClose` changed. Fix: stable `openGenie`/`closeGenie`, and abort only on unmount.
- **Voice in:** continuous recognition rebuilt from all results each time (no duplicated words);
  captions fill the box and nothing is sent automatically; you press Send. Clear errors (blocked
  microphone, no network, no microphone).
- **Voice out:** the voice list is read again at speak time (it loads late), replies are read in short
  sentences (Chrome stops long ones), and a note appears when the device has no Hindi voice.
- **Trace:** every tool step has a JSON view: tool name, arguments, status, duration and a trimmed copy
  of the result the model saw (confirmation ids masked). Brief G1 asks for a readable trace; JSON
  makes it verifiable.
- **Layout:** Genie opens as a wide centred window on desktop (full screen on phones). Signed-out
  visitors get "Try the demo as Reva" inside Genie, and their request is sent after sign-in.
- **Later fixes:** the hero Ask Genie button opens Genie even with an empty box; after sign-up,
  saving preferences goes straight to the home page; `.gitattributes` keeps generated HTML, docs and
  data out of GitHub's language stats.
- **Deploy:** on Vercel the static-file plugin is never loaded (its ESM-only dependency crashed the
  function), Node is pinned to 22.x, CSP allows data: fonts.

### F12. Maps: delivery pin and live rider tracking (free OpenStreetMap)
- **Decision:** Leaflet with OpenStreetMap tiles (free, no key). Account has a map to set the
  delivery pin (tap, drag, or "Use my location"); the pin is saved with the address, so ETAs and
  routes are personal. Each order stores its delivery point; the tracking page shows the restaurant,
  your home, the route, and a rider who leaves at "out for delivery" and reaches you at the ETA.
- **How:** `orders.deliver_lat/lng` (migration 0004), `route` on the order response (restaurant
  point, delivery point, pickup and arrival times from the same timestamp-derived lifecycle), rider
  position computed in the browser (`web/src/lib/route.ts`, tested). Leaflet loads only on pages
  with a map. CSP allows `tile.openstreetmap.org` images only.
- **Guard:** a pin more than 40 km from the city centre is refused (ETAs and fees would be wrong).
- **Rejected:** Google Maps / Mapbox (keys and billing). The rider is simulated, as the brief allows.
- **Limit:** OpenStreetMap's public tiles are for light use; heavy traffic would need a tile host.

### F11. Owner dashboard (observability)
- **Decision:** `/admin` shows orders and revenue (24 h and all time), orders per hour, by city and
  top restaurants, customers (real vs eval/demo), Genie turns, model calls against the daily cap and
  cost, a "who is doing what" feed from the audit log, recent orders, and system health (DB latency,
  uptime, memory, model chain). Refreshes every 15 seconds.
- **Access:** only accounts whose email is in `ADMIN_EMAILS` (an environment variable, never in code
  or git). Everyone else gets a plain 404, so the page's existence is not revealed. Emails are masked
  (`n•••@gmail.com`); responses are `no-store`; 30 requests a minute.
- **How:** `server/src/services/admin.ts` (read-only aggregate queries), `GET /api/admin/overview`,
  `isAdmin` on `GET /api/me`, `web/src/pages/Admin.tsx`. 3 tests.
- **Rejected:** a third-party analytics tool (costs, and sends customer data elsewhere).

### F10. Hindi and English voice, in the browser
- **Decision:** the mic uses the browser's own speech recognition with live captions (words appear in
  the box as you speak, and send when you pause). An EN/हिं switch picks the listening language and is
  remembered. A speaker button reads Genie's replies aloud, splitting each reply into Hindi
  (Devanagari) and English runs so each is spoken by a matching voice; ₹ is read as rupees or रुपये.
  Genie replies in the language of each message (Hindi, Hinglish or English).
- **Why:** owner asked for live speech-to-text with Hindi/English switching in display and speech.
- **How:** `web/src/genie/voice.ts` (`useVoice`, `useSpeaker`, `speechSegments`, `pickVoice`), language
  rule in `server/src/agent/prompt.ts`.
- **Rejected for now:** server-side Whisper on Groq (works with Hindi, but uses the same small free
  daily quota as Genie and sends audio to a third party). Browser engines cost nothing.
- **Limits:** live recognition works in Chrome, Edge and Safari; Firefox has no speech recognition, so
  the mic is hidden there. Reading aloud needs a Hindi voice installed for Hindi parts.

The landing hero now fills the first screen (drifting food, real stats bar) and features sit around
a phone showing a Genie exchange (F9).

### F9. Full-width landing, feature grid and a private "Try the demo as Reva"
- **Decision:** visitors who are not signed in see a full-width hero, a "What's waiting for you"
  grid of real features (no invented claims; real numbers: 6 cities, 120 restaurants, 3,000 dishes),
  and a demo button. The demo creates a fresh copy of Reva for each visitor (vegetarian, peanut
  allergy, ₹500 budget, Indiranagar address), signs them in and opens Genie with a starter request.
- **Why:** owner asked for a landing page like a real delivery app and a demo profile so anyone can
  see the whole workflow without signing up.
- **How:** `POST /api/auth/demo` (same-origin, 10 a minute per IP, `DEMO_ENABLED`), `Users.createDemoUser`
  marks the account like eval users so it and everything it did is deleted after 24 hours; the
  session cookie lasts 24 hours too. `web/src/pages/Home.tsx` (`DemoButton`, `Features`).
- **Rejected:** one shared demo account (visitors would see and change each other's carts and orders).

### F8. Genie as a character driven by what is really happening
- **Decision:** a small "director" (`genie/director.ts`) turns chat events into the character's
  pose, caption and celebrations: searching while a lookup runs, a hop and a small confetti burst
  when matching restaurants arrive, "cart ready" when the cart changes, a "Shall we?" gesture on the
  preview (with a header on the card and a gently pulsing confirm button), a twirl and big confetti
  when an order is placed, and a concerned shake when a rule blocks something. A reaction bubble
  answers the request itself (🌶️ for spicy, 🥗 for healthy, in English, Hinglish or Hindi).
- **Why:** the owner asked for a recognisable, reactive character rather than a decorative image.
  The art already had nine poses, but the server only ever sent three, so most never appeared.
- **How:** pure functions with unit tests (`director.test.ts`); the panel applies them to every
  event. Poses that mark a moment hold for a few seconds and relax to idle; the ask for
  confirmation holds until answered. The owner's art is cropped, never modified.
- **Accessibility:** captions are announced politely; confetti and reaction bubbles are hidden and
  all motion is cut under `prefers-reduced-motion`.
- **Food orbit:** eight food emojis ride a tilted ring around the genie, passing behind and in front
  of it (an animated CSS angle property, trigonometry for the ellipse, `translateZ` for depth). The
  ring speeds up while Genie searches or celebrates. Pure CSS: no JavaScript per frame, no images.
- **Rejected:** new expression art (none supplied; owner chose to animate the current sheets);
  driving poses from the model's text (unreliable; events are ground truth).


---

## Testing

### T1. Exhaustive policy tests over the real catalogue
- **Decision:** check every dish against every diet and allergen set instead of sampling.
- **How:** `test/policy.test.ts` (> 10,000 dish checks).

### T2. Contract tests with the official MCP client over real HTTP
- **How:** `test/mcp.test.ts`: graders' flow (`get_menu R001` → `add_to_cart D0001` → preview → place →
  track → cancel), auth, origin, isolation, high-value, input validation.

### T3. End-to-end browser tests with Playwright
- **How:** `e2e/storefront.spec.ts`: guest browse → sign up → preferences → filtered menu → cart with
  WELCOME40 → checkout → place → live tracking → cancel; and the Genie panel.
- **Environment note:** Chromium needed `libnspr4`, `libnss3` and `libasound2`; they were extracted
  from Ubuntu packages into `~/.cache/pw-libs` (no sudo, nothing system-wide) and used through
  `LD_LIBRARY_PATH`. CI installs them with `playwright install --with-deps`.

---

## Delivery

### X1. TypeScript 6, not 7
- **Decision:** pin TypeScript `^6`.
- **Why:** TypeScript 7 (native compiler) was installed by default, but `typescript-eslint` does not
  support it yet; linting is part of the standards.

### X2. Node 22 LTS via nvm
- **Why:** the machine had Node 12/18; the MCP SDK, Vite and Fastify 5 need a current LTS.

### X3. One container image, non-root
- **Decision:** a multi-stage `Dockerfile`; the runtime stage holds only the bundled server,
  production dependencies (`pnpm deploy --prod`), the built web app and the dataset, and runs as the
  `node` user with a health check. `HOST=0.0.0.0` is set in the image only; the app defaults to
  loopback so a laptop run is never exposed by accident.
- **Why:** one process serves API, MCP and web on one origin (no CORS, cookies just work).
- **Verified:** Docker is not installed on the dev machine, so the same `pnpm deploy` layout was booted
  locally in production mode (health, web, eval token all OK). The first real `docker build` should be
  in CI or on a machine with Docker.

### X4. CI on GitHub Actions
- **Decision:** three jobs: secret scan (gitleaks on full history), lint/typecheck/test/build, and
  Playwright E2E against the production build serving the web app itself.
- **Why:** the project rules require these checks before every commit; CI makes them hold for every PR.
- **Notes:** `permissions: contents: read`; no secrets are needed because tests use a scripted model.
  Actions are pinned to major versions; pinning to commit SHAs is a possible hardening step.

### X5. Vercel (free Hobby plan) with Neon Postgres and optional Upstash Redis
- **Decision:** the web app is served from Vercel's CDN; one Vercel Function (`api/index.mjs`) runs
  the same Fastify app for `/api`, `/mcp`, `/.well-known`, `/oauth` and `/healthz`. Data lives in Neon
  Postgres (free tier, added from Vercel's marketplace, which sets `DATABASE_URL`). Upstash Redis is
  optional and shares rate-limit counters across instances.
- **Why:** owner asked for Vercel at no cost. The MCP server is already stateless and order status is
  derived from timestamps, so nothing needs a long-running process.
- **How:** `src/bootstrap.ts` wires the runtime for both entry points (`main.ts` long-running,
  `serverless.ts` per-instance singleton). The build runs `dist/prepare.js`, which migrates and seeds,
  so cold starts do neither. On Vercel, config fills itself from platform variables: the production
  domain becomes `PUBLIC_ORIGIN`, preview URLs are allowed origins, the proxy is trusted, the pool is
  3 connections, live streams end after 4 minutes (EventSource reconnects; the server sends
  `retry: 3000`), and a KV/Redis URL is picked up. The hourly cleanup becomes a daily Vercel Cron at
  03:00 IST calling `/api/cron/housekeeping`, which answers 404 unless the `CRON_SECRET` bearer matches
  (constant-time compare). Static responses get the same CSP and security headers as the API, plus a
  Permissions-Policy that allows the microphone (voice) and location (address picker) on this origin
  only; hashed assets are cached for a year.
- **Trade-offs:** free tiers have no uptime guarantee; Neon sleeps when idle (first request about a
  second slower); the Hobby plan is for non-commercial use; in-process order events reach only
  streams on the same instance, so a cancellation on another instance shows within the stream's next
  timed refresh (at most 30 seconds). If Redis is unreachable, rate limits fail open while account
  lockouts in Postgres keep protecting logins.
- **Verified:** the built serverless handler served health, meta, an eval token, an MCP search and the
  cron route (404 without or with a wrong secret) against a build-prepared database.
- **Rejected:** Render or Koyeb free tiers (sleep after idle: 30 to 60 second cold starts for graders);
  Cloud Run and Oracle Cloud (need a payment card); rewriting the server for edge runtimes.
