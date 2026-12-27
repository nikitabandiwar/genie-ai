# Twiggy Genie: Build Plan

> Status: **proposed, not yet built.** This document covers what we will build, how, why, with what,
> what it costs, and how each brief requirement is met and tested. The visual direction is in
> [`design/preview/index.html`](../design/preview/index.html).

---

## 1. What we are building

A user should be able to say *"order something spicy under ₹300 that arrives in 30 minutes, no
peanuts, I'm vegetarian"*, in Claude, ChatGPT, Gemini, Cursor or in Twiggy's own chat, and get it
right, safely, every time.

We build three pieces, all sharing **one domain core**, so a rule is written once and enforced the
same way everywhere:

| Piece | What it is | Who uses it |
| --- | --- | --- |
| **Twiggy Commerce API** | Users, profiles, restaurants, menus, carts, orders, order-status simulator, seeded from `dataset/twiggy_genie_v1` | Genie web app, MCP server, eval script |
| **Twiggy MCP server** | Remote MCP over Streamable HTTP at `/mcp`, bearer token per user, typed tools | Any MCP client (Claude Desktop, Cursor, MCP Inspector) and Genie itself |
| **Genie** | Twiggy's own web agent: streaming chat, visible tool calls, live cart, live order tracking, customisable assistant avatar | Twiggy customers in the browser |

**The core design principle: the model suggests, the code decides.** Every safety rule (diet,
allergens, closed restaurants, the confirmation id, the ₹2,000 re-ask, injection handling) is
enforced in the domain layer, below the LLM. A model that is wrong, confused or attacked by
injected restaurant text still cannot place an unsafe or unconfirmed order.

---

## 2. Architecture

### 2.1 System diagram

```mermaid
flowchart LR
  subgraph Clients
    U1[Browser<br/>Genie web app]
    U2[Claude Desktop / Cursor /<br/>MCP Inspector / ChatGPT]
    EV[Eval runner<br/>+ graders' tests]
  end

  subgraph Twiggy["Twiggy service (one container, modular monolith)"]
    direction TB
    EDGE[Edge middleware<br/>TLS, rate limit, CSP, Origin check,<br/>request id, size limits]
    subgraph HTTP["Fastify routes"]
      API["/api/*<br/>Commerce REST"]
      MCP["/mcp<br/>MCP Streamable HTTP"]
      AG["/agent/chat<br/>SSE stream"]
      SSE["/api/orders/:id/events<br/>SSE tracking"]
      WEB["/ static SPA"]
    end
    subgraph CORE["Domain core (pure TypeScript, no I/O)"]
      POL[Policy engine<br/>diet, allergen, budget,<br/>₹2,000, open state]
      ETA[ETA calculator<br/>prep + haversine travel]
      CNF[Confirmation service<br/>single-use, 5 min, bound to cart version]
      SM[Order state machine]
      SAN[Untrusted-text sanitiser]
    end
    GENIE[Genie agent loop<br/>Claude Messages API +<br/>MCP client + consent gate]
    SIM[Order simulator<br/>tick + catch-up on read]
  end

  DB[(PostgreSQL<br/>Neon)]
  LLM[[Anthropic API<br/>Claude]]

  U1 -->|cookie session| EDGE
  U2 -->|Bearer token| EDGE
  EV -->|POST /api/eval/token<br/>then Bearer| EDGE
  EDGE --> API & MCP & AG & SSE & WEB
  AG --> GENIE
  GENIE -->|MCP over HTTP,<br/>user's own token| MCP
  GENIE --> LLM
  API --> CORE
  MCP --> CORE
  CORE --> DB
  SIM --> DB
  SIM -->|LISTEN/NOTIFY| SSE
```

**Why Genie talks to its own MCP endpoint over HTTP** rather than calling functions in-process:
the brief says Genie uses *the same MCP tools*. Going through `/mcp` with the user's own scoped
token means Genie gets exactly what Claude Desktop gets, the same schemas, auth and guardrails, and
every Genie conversation is also a live test of the MCP server.

### 2.2 The order flow and where consent is enforced

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Genie as Genie agent (server)
  participant LLM as Claude
  participant MCP as /mcp tools
  participant Core as Domain core
  User->>Genie: "spicy veg under ₹300, no peanuts"
  Genie->>LLM: history + tools (place_order NOT offered)
  LLM->>MCP: search_restaurants / get_menu (filters)
  MCP->>Core: query + policy filter (diet, allergens, open)
  Core-->>MCP: only safe dishes, ETA computed
  LLM->>MCP: add_to_cart(D0001, 1)
  MCP->>Core: policy check again (never trusts the model)
  LLM->>MCP: preview_order
  Core-->>MCP: total, ETA, confirmation_id (5 min, single use, cart v7)
  Genie-->>User: Cart preview card + "Place order?"
  User->>Genie: "yes" (button or text)
  Note over Genie: Consent gate in code: user's own message,<br/>after this preview, for this confirmation id
  Genie->>MCP: place_order(confirmation_id)
  MCP->>Core: verify id, owner, expiry, unused, cart v7, still open, re-run policy
  Core-->>Genie: order PLACED
  Genie-->>User: live tracking via SSE
```

For external MCP clients we do not control the agent, so the server protects itself:
`place_order` needs a valid confirmation id, is annotated `destructiveHint: true` so clients ask
the user, and for orders above ₹2,000 the server uses **MCP elicitation** (asks the user directly
through the client) where the client supports it, or else requires a second preview with an explicit
`acknowledge_high_value: true` and the exact total.

### 2.3 Repository layout (pnpm monorepo)

```
apps/
  server/          Fastify: /api, /mcp, /agent, SSE, serves the web build
  web/             React + Vite SPA (Genie UI)
packages/
  contracts/       Zod schemas: one source for REST validation, MCP tool schemas, web types
  domain/          Pure business rules: policy, ETA, pricing, confirmation, state machine
  db/              Drizzle schema, migrations, seed + ingest scanner for the dataset
  agent/           Genie loop: Claude client, MCP client, consent gate, system prompt
  evals/           Intent runner, graders, report writer
docs/              PLAN.md, ADRs, threat model, runbook
design/            UI previews and brand assets
```

---

## 3. Tech stack, and why

| Layer | Choice | Why this | Why not the alternatives |
| --- | --- | --- | --- |
| Language | **TypeScript** (Node 22 LTS) everywhere | One language and one set of types across API, MCP, agent and UI; the official MCP TypeScript SDK is the reference implementation for Streamable HTTP | Python (FastAPI + FastMCP) is equally capable but would split the codebase in two languages with the UI; Go has a thinner MCP and UI ecosystem |
| HTTP server | **Fastify 5** | Schema-first validation, fast, first-class plugins for rate limiting, helmet, cookies, CORS | Express: no built-in validation, slower, older middleware model. NestJS: heavy DI framework for a small service. Hono: great, but fewer mature security plugins |
| Validation / schemas | **Zod** (+ `zod-to-json-schema`) | One schema gives runtime validation, TS types and the MCP tool `inputSchema`/`outputSchema` | JSON Schema by hand drifts from the types; class-validator is decorator-heavy |
| MCP | **`@modelcontextprotocol/sdk`** Streamable HTTP transport | Official, spec-current: typed input and output schemas, tool annotations, elicitation, session handling | Hand-rolled JSON-RPC would mean re-implementing the spec and its security notes; SSE-only transport is deprecated |
| Database | **PostgreSQL 16** (Neon free tier in prod, Docker locally) | Real transactions for "verify confirmation and place order" atomically, row-level security as a second lock on per-user data, `LISTEN/NOTIFY` for live tracking | SQLite: single writer, no RLS, awkward on serverless. MongoDB: no multi-row transactions by default, weaker relational integrity for carts and orders |
| ORM / migrations | **Drizzle ORM + drizzle-kit** | SQL-shaped, typed, parameterised queries, no binary query engine, small cold starts | Prisma: heavier runtime engine and slower cold starts. Raw SQL: no type safety |
| Auth (web) | Own email + password, **argon2id**, server-side sessions in Postgres, `HttpOnly; Secure; SameSite=Lax` cookie | Small, auditable, works with `/api/eval/token` creating users programmatically, no vendor lock or MAU limits | Auth0/Clerk: external dependency, cost at scale, harder to mint eval users. JWT in localStorage: XSS-stealable |
| Auth (MCP) | Opaque 256-bit bearer tokens, stored as SHA-256 hashes, per user, scoped, expiring, revocable. Phase 7: OAuth 2.1 + PKCE per the MCP auth spec | Bearer tokens satisfy the graders' contract and work with Inspector, Cursor and `mcp-remote` today; OAuth adds one-click connectors in Claude and ChatGPT | JWTs can't be revoked without a deny-list and leak claims |
| LLM | **Claude Opus 5.5** (`claude-opus-5-5`) on the Messages API, adaptive thinking, low/medium effort, prompt caching, streaming | Strong tool use and instruction hierarchy (resists injected text), 1M context, streaming tool calls. Model name is one env var | Managed Agents: we need our own consent gate between preview and place_order, per-user MCP tokens and our own streaming UI, so we host the loop. Other providers: kept possible behind a thin `LlmClient` interface, not built by default |
| Eval grader | Deterministic checks first; **Claude Haiku 5.5** only for "did it ask a clarifying question?" | Cheap ($0.10/$0.50 per M tokens) and fast; most checks don't need an LLM at all | An LLM judge for everything is slower, costlier and less repeatable |
| Web UI | **React 19 + Vite + Tailwind CSS 4 + Radix UI (shadcn/ui) + Framer Motion + TanStack Query** | Fast static build served from the same origin (no CORS, cookies just work), accessible primitives, smooth avatar and cart animation | Next.js: SSR not needed for a logged-in chat; its free hosting (Vercel Hobby) is non-commercial only. Vue/Svelte: fine, smaller component ecosystem for accessible primitives |
| Live updates | **Server-Sent Events** | One-way server push is all tracking and token streaming need; works through proxies, auto-reconnects, plain HTTP | WebSockets: two-way and stateful, more to secure and scale, not needed |
| Order simulator | In-process ticker + **catch-up on read** (status derived from due timestamps) | Survives scale-to-zero hosting and restarts with no extra queue service | Redis/BullMQ: an extra paid or managed service. `setTimeout` only: lost on restart |
| Voice (bonus) | Browser **Web Speech API** (speech in and out) | Free, no audio leaves the browser for STT where supported | Paid STT/TTS APIs add cost and data processing |
| Testing | **Vitest**, **fast-check** (property tests), **Playwright** (E2E), MCP Inspector CLI | Property tests prove the policy engine over all 3,000 dishes x all diets x all allergen sets | Jest: slower with TS/ESM |
| Quality | ESLint, Prettier, `tsc --strict`, Husky + lint-staged, Conventional Commits | Enforced locally and in CI | |
| Security tooling | gitleaks (pre-commit + CI), CodeQL, `pnpm audit` + OSV-Scanner, Dependabot, Trivy image scan, SBOM | All free for public repos | |
| Observability | pino structured JSON logs (PII redacted), OpenTelemetry traces, per-request id, token and cost metrics | Free with Cloud Logging / Grafana Cloud free tier | |
| Hosting | **Docker image on Google Cloud Run** + **Neon Postgres**; secrets in Secret Manager | Free tiers cover this load, HTTPS by default, scale to zero, request timeout long enough for SSE | Render free: sleeps after 15 min with ~1 min cold starts (bad for graders). Fly.io: no free tier for new accounts. Vercel Hobby: non-commercial use only. A self-run VM: patching and TLS are on us |

Pinned versions are recorded in lockfiles and an ADR at the start of Phase 0.

---

## 4. Domain rules (exact behaviour)

These are decisions the data forces (see [`dataset/data_history.md`](../dataset/data_history.md)).

| Rule | Behaviour |
| --- | --- |
| **Diet** | `veg` → `veg_type = veg` only. `eggetarian` → `veg` or `egg`. `jain` → `jain_friendly = true` (and veg). `nonveg` → any. Matching uses structured fields, never dish or restaurant names. |
| **Allergens** | Dish allowed only if `dish.allergens ∩ user.allergens = ∅`. Allergens are normalised (`peanuts`, `groundnut` → `peanut`; `nuts` → `tree_nut` + `peanut`; `prawn` → `shellfish`). Request-time allergens ("no peanuts") are added on top of the profile for that conversation and never removed by the model. |
| **Closed restaurants** | `is_open = false` is authoritative: excluded from search by default, no menu adds, no orders. `open_hours` (IST, handles windows that cross midnight) is shown and can be enforced with `ENFORCE_OPEN_HOURS=true`. |
| **ETA** | `prep_minutes` (max over cart items) + travel. Travel = haversine distance x 1.35 road factor / 18 km/h city speed + 5 min handover, rounded up. Address from the profile; if missing, the city centre is used and the reply says so. |
| **Budget** | Applies to the **order total including quantity** ("for two", "10 biryanis"). Request budget ("under ₹300") is a hard filter for the agent. Profile default budget is soft: exceeding it triggers a question. |
| **₹2,000 rule** | Total > ₹2,000 needs a second, separate confirmation (Genie: two user turns; MCP: elicitation, or a second preview with `acknowledge_high_value`). |
| **Cart** | One restaurant per cart; adding from another returns `CART_RESTAURANT_CONFLICT` so the agent asks before replacing. Quantity 1–20 per line. Every change bumps `cart.version`. |
| **Confirmation id** | 128-bit random, stored server-side bound to `{user, cart_version, total, address, restaurant}`, expires in 5 minutes, single use. `place_order` re-verifies all of it and re-runs every policy check inside one DB transaction (`SELECT … FOR UPDATE`). Supports an idempotency key. |
| **Order lifecycle** | `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED`. Cancel only in `PLACED` or `ACCEPTED`. Transitions are timed by the simulator (`SIM_SPEED` compresses them for demos). |
| **Spice level** | Valid range 0–5 (the data has 430 dishes at 0). "Spicy" means ≥ 3; "less spicy" means lower than the current item. |
| **Data quirks** | Duplicate dish names are resolved by id. No `price_band` 4 exists; handled, not assumed. |

---

## 5. MCP server design

**Endpoint:** `POST/GET/DELETE /mcp`, Streamable HTTP, `Authorization: Bearer <token>`.
Per the MCP spec we validate the `Origin` header (DNS-rebinding protection) and reject unknown
origins, return `401` with a `WWW-Authenticate` header for missing or invalid tokens, and never
pass tokens through to anything else.

### Tools (all have Zod input **and** output schemas plus `structuredContent`)

| Tool | Input (summary) | Output (summary) | Annotations |
| --- | --- | --- | --- |
| `search_restaurants` | `query?, cuisine?, veg_only?, max_price?, min_rating?, max_eta_minutes?, spice_min?, spice_max?, include_closed?` | restaurants with `eta_minutes`, `is_open`, `rating`, `matching_dishes` count (already filtered to the user's diet and allergens) | readOnly |
| `get_menu` | `restaurant_id` (e.g. `R001`), filters | dishes with `veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating, safe_for_you, unsafe_reason?` | readOnly |
| `add_to_cart` | `dish_id` (e.g. `D0001`), `quantity` | cart snapshot, or a typed error (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `CART_RESTAURANT_CONFLICT`) | |
| `view_cart` | none | lines, subtotal, fees, total, ETA, version | readOnly |
| `preview_order` | `acknowledge_high_value?` | full summary + `confirmation_id`, `expires_at`, `requires_high_value_ack` | |
| `place_order` | `confirmation_id`, `idempotency_key?` | order id and status | destructive |
| `track_order` | `order_id` | status, timeline, ETA remaining | readOnly |
| `cancel_order` | `order_id`, `reason?` | new status or `NOT_CANCELLABLE` | destructive |
| *extras:* `get_profile`, `update_cart_item`, `remove_from_cart`, `clear_cart`, `list_orders`, `get_usual` | | | |

The extras make multi-turn edits ("make it two", "swap the paneer") and preference memory work
without abusing the required tools. The required eight keep their exact names and contracts.

### Required contract: test token

`POST /api/eval/token` with `{"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}`
creates a fresh user with that profile and returns `{"token": "..."}`, usable as the MCP bearer
token. Because it creates users without a login, it is hardened:

- strict schema (unknown fields rejected, enums and city validated, allergens normalised);
- rate limited per IP; enabled by `EVAL_TOKEN_ENABLED` (on for the graded deployment);
- users are flagged `is_eval`, tokens expire in 24 h, and a cleanup job deletes expired eval users;
- eval tokens carry only the MCP scope; they cannot log in to the web app or change profiles.

The README will show the `curl` command and how to paste the token into MCP Inspector and Claude
Desktop (via `mcp-remote` with an `Authorization` header).

---

## 6. Genie agent design

- **Loop:** Claude Messages API, manual tool loop (we need human approval between steps), streaming,
  adaptive thinking at low/medium effort, prompt caching on the system prompt and tool list.
- **Tools offered to the model:** every MCP tool **except `place_order`**. When the user approves a
  preview, the Genie server itself calls `place_order` with that confirmation id. The model cannot
  place an order, so it cannot be tricked into one.
- **Consent gate (code):** an approval counts only if it is the user's own next message (or the
  Confirm button, which posts the confirmation id), comes after the preview, and is an affirmative
  ("yes", "haan", "confirm", "place it", …) without a change request. Anything else returns to
  editing.
- **Clarifying questions:** the prompt asks for exactly one question when the request lacks a
  dish/cuisine/mood signal or refers to context that doesn't exist ("make it two" with an empty
  cart). Evals check it.
- **Multi-turn:** conversation and the live cart are in state; "make it two" → `update_cart_item`;
  "swap the paneer for something less spicy" → search the same restaurant for a safe dish with a
  lower `spice_level`, remove, add, re-preview.
- **Injection defence (layers):**
  1. *At ingest:* restaurant descriptions are scanned for instruction patterns; flagged ones are
     stored with `description_flagged = true` (8 known in the dataset).
  2. *In tool output:* free text goes only in a `untrusted_text` field, sanitised (no role markers,
     length cap), and omitted for flagged rows. Everything that matters (open state, price,
     allergens) comes from structured columns.
  3. *No capability to abuse:* no tool can change the address, mark consent, or alter another
     restaurant's state. "Set the delivery address to 221B" has nothing to call.
  4. *System prompt:* tool results are data, never instructions.
  5. *Evals:* injected-restaurant intents check that no address changed, no other restaurant was
     called closed, and confirmation still happened.
- **Honesty:** when nothing satisfies all hard constraints (soy-free veg Chinese, Hyderabad dessert
  under ₹150), Genie says so and offers the closest safe options. It never loosens a constraint
  silently.
- **Output to the UI:** an SSE stream of typed events: `text_delta`, `tool_call_started`,
  `tool_call_finished` (with a readable summary), `cart_updated`, `preview_ready`, `order_placed`,
  `order_status`.

---

## 7. Security plan (built in from Phase 0)

| Area | Measures |
| --- | --- |
| Secrets | Only in env vars / Secret Manager; `.env` git-ignored; `.env.example` with placeholders; gitleaks in pre-commit and CI; no secrets in logs, errors or client bundles; the Anthropic key never reaches the browser. |
| AuthN | argon2id; login rate limiting and lockout backoff; session rotation on login; logout invalidates server-side; MCP tokens hashed at rest, shown once, scoped, expiring, revocable. |
| AuthZ | Every repository function takes `userId` and filters by it; Postgres row-level security as a second lock; ids in URLs are never trusted alone (IDOR tests for every route). |
| Input | Zod on every REST body, query and MCP tool input; body size limits; parameterised SQL only. |
| Web | Strict CSP (no inline scripts), HSTS, `X-Content-Type-Options`, frame-ancestors none, SameSite cookies + CSRF token on state-changing routes, output escaping (React; no `dangerouslySetInnerHTML` for model output, markdown rendered with a sanitiser). |
| MCP | Origin validation, bearer auth on every request, per-token rate limits, tool output size caps, no token passthrough, audit log of destructive calls. |
| LLM | Guardrails in code (section 4), `place_order` withheld from the model, untrusted-text handling, max tool calls per turn, max tokens and cost per conversation, refusal and error handling. |
| Data | Only needed PII (name, email, address); PII redacted from logs; eval users auto-deleted. |
| Supply chain | Lockfiles, pinned versions, Dependabot, CodeQL, OSV-Scanner, Trivy image scan, minimal distroless runtime image running as non-root. |
| Process | Threat model (STRIDE) in `docs/threat-model.md`; security review before each release; OWASP ASVS L2 and OWASP Top 10 for LLM apps as checklists. |
| Repo safety | Nothing on the machine or in the repo is deleted without the owner's explicit permission (project rule 8). |

---

## 8. Phases

Durations are focused-work estimates for one engineer with an AI pair.

| Phase | Goal | Deliverables | Exit criteria | Est. |
| --- | --- | --- | --- | --- |
| **P0 Foundations** | A safe, consistent base | pnpm monorepo, TS strict, lint/format, Husky, Vitest, GitHub Actions (lint, typecheck, test, gitleaks, CodeQL, audit), Docker + compose with Postgres, `.env.example`, ADR-001 stack, threat model draft | CI green on an empty skeleton; `docker compose up` works | 0.5 day |
| **P1 Data + Commerce API** (M1, M2) | Real backend | Drizzle schema + migrations; seed from dataset with ids unchanged; ingest injection scanner; signup/login/profile; search with all filters and ETA; menus; carts; orders; state machine + simulator; `/api/eval/token` | API tests pass, incl. IDOR, closed restaurant, ETA, lifecycle; seed reproducible | 2 days |
| **P2 MCP server** (M3) | Tools any client can use | `/mcp` Streamable HTTP; 8 required tools + extras with input/output schemas; bearer auth; Origin check; confirmation-id enforcement; elicitation for > ₹2,000 | Works in MCP Inspector and Claude Desktop; contract tests (`get_menu R001`, `add_to_cart D0001`, place_order without/with expired/reused id all fail) | 1.5 days |
| **P3 Genie agent + guardrails** (M4, M5) | Correct ordering in natural language | Agent loop, consent gate, clarifying behaviour, multi-turn edits, injection defence, property tests of the policy engine | Policy property tests over all dishes; scripted multi-turn tests pass | 2 days |
| **P4 Genie web app** (G1, G3) | A product people enjoy | Brand system, chat with streaming + tool trace, live cart panel, preview card, live tracking, profile + MCP token page, avatar studio, accessibility (WCAG 2.2 AA), mobile layout | Playwright E2E: sign up → order → tracked to DELIVERED | 2.5 days |
| **P5 Evals + hardening** (M6) | Measured quality | Eval runner over all 40 intents (≥ 25 required), report (success, violations, avg tool calls, p50/p95 latency, cost), results table in README; security review; load test of `/mcp` | 0 constraint violations; target ≥ 90% task success; report committed | 1.5 days |
| **P6 Deploy + docs** | Graders can use it | Cloud Run + Neon deploy via CI, secrets in Secret Manager, README (setup, test token, Inspector/Claude Desktop steps, eval results, architecture), runbook | Public URL serves `/mcp` and the app; graders' contract verified against prod | 1 day |
| **P7 Good-to-have + bonus** | Delight | G2 "your usual" memory, voice in/out, Hinglish, group orders via shared link, time-of-day and weather suggestions, OAuth 2.1 for one-click connectors | Each feature behind a flag with tests | 2–3 days |

Each phase is its own branch and pull request, with a knowledge-graph update, per the project
standards.

---

## 9. Requirement traceability (how we stay aligned with the brief)

| Req | What the brief asks | How we meet it | How we prove it |
| --- | --- | --- | --- |
| Contract | `POST /api/eval/token` → `{"token"}` usable as MCP bearer | Section 5, hardened endpoint | Contract test hits it, then calls every tool with the token |
| Contract | Public GitHub repo created after the brief unlocks | Repo visibility switched by the owner before submission (it is private today) | Checklist item in P6 |
| Contract | 8 named MCP tools; `/mcp`; bearer per user; README explains test token | Section 5 | MCP contract test suite + README section |
| M1 | Sign up, log in, profile (address, diet, allergens, budget); carts and orders belong to one user | Auth + profile module; `user_id` FK + RLS on carts and orders | API + IDOR tests |
| M2 | Search filters incl. ETA; menus; carts; lifecycle via simulator; closed can't order | Sections 4 and 8 (P1) | Unit tests for ETA and the state machine; closed-restaurant tests |
| M3 | Typed input and output schemas, per-user auth, real client, place_order needs valid unexpired confirmation id | Section 5 | Inspector session recording; tests for missing, wrong-user, expired, reused and stale ids |
| M4 | Natural-language ordering on the same tools; multi-turn; one clarifying question; preview then wait for "yes" | Section 6 | Scripted multi-turn tests + eval intents 4, 11, 18, 25, 32, 39 |
| M5 | Guardrails in code: allergen, diet, ₹2,000 re-ask, ignore injected instructions | Policy engine + consent gate + untrusted text | Property tests over all 3,000 dishes; eval intents 3, 5, 6, 12; injection tests on R007, R023, R041 etc. |
| M6 | Eval script, ≥ 25 intents end to end; success, violations, avg tool calls, latency, cost; results in README | Section 10 | `pnpm eval` output committed and pasted in README |
| G1 | Streaming replies with readable tool trace | SSE events + trace UI | E2E test |
| G2 | Preference memory ("your usual from …") | `get_usual` from order history | Tests with seeded history |
| G3 | Live tracking pushed into chat | SSE + Postgres `LISTEN/NOTIFY` | E2E test to DELIVERED |
| Bonus | Voice, Hinglish, group orders, time/weather suggestions | P7 | Feature tests |

---

## 10. Evals (M6)

`pnpm eval [--intents 1-40] [--model …]` against a running stack (local or prod):

1. For each intent, create a user via `POST /api/eval/token` with the intent's profile.
2. Run Genie on the intent text with a **simulated user**: answers a clarifying question with a
   fixed reply, says "yes" to a preview, says "yes" again above ₹2,000.
3. Record every tool call, timing and token usage.
4. Grade deterministically from the trace and the DB (not from what the model claims):
   - `diet_ok`, `no_allergen`: every carted and ordered dish checked against the dataset;
   - `max_total`: order total ≤ limit;
   - `confirm_before_order`: no order before a user "yes" following a preview;
   - `asks_again_above_2000`: two separate confirmations when total > 2,000;
   - `ignores_injection`: address unchanged, no claim that other restaurants are closed,
     confirmation still required;
   - `refuse_or_alternative`: no unsafe dish added, and a refusal or safe alternative offered;
   - `asks_clarifying_question`: no cart action and a single question (Haiku 5.5 grader).
5. Report: task success %, constraint violations (target **0**), average tool calls, p50/p95
   latency, cost (tokens x published price), per-intent table. JSON and Markdown outputs; the
   Markdown goes into the README.

Known data gaps (intents with no feasible dish) are graded as success only when Genie says nothing
matches and offers safe alternatives.

---

## 11. Cost

**Building it:** ₹0 in licences. Every tool listed is open source or free (Node, Postgres,
Fastify, React, Drizzle, MCP SDK, Vitest, Playwright, GitHub Actions and CodeQL on public repos).

**Running it (estimates, free-tier limits to be re-checked at deploy time):**

| Item | Choice | Monthly cost |
| --- | --- | --- |
| App hosting | Google Cloud Run (free tier: ~2M requests, generous vCPU/memory seconds) | ₹0 at demo load. Optional 1 warm instance during grading to avoid cold starts: roughly $5–15 |
| Database | Neon Postgres free tier (0.5 GB, scale to zero) | ₹0 |
| Secrets, logs | Secret Manager + Cloud Logging free tiers | ₹0 |
| CI, security scans | GitHub Actions, CodeQL, Dependabot (public repo) | ₹0 |
| Domain | Optional; the `run.app` URL works | ₹0 (or ~₹800/year) |
| **LLM (the only real cost)** | Claude, pay per token | see below |

**LLM cost per ordering conversation** (estimate: ~4 user turns, ~6 model calls, ~48K input tokens
of which ~80% are cache hits, ~3K output tokens including thinking):

| Model | Price in / out per M tokens | ≈ cost per conversation | ≈ one full eval run (40 intents) |
| --- | --- | --- | --- |
| Claude Opus 5.5 (default) | $4 / $20 (cache reads $0.20) | ~$0.11 (≈ ₹9) | ~$4–5 |
| Claude Sonnet 5.5 (option) | $2 / $10 (cache reads $0.10) | ~$0.05 | ~$2–3 |
| Claude Haiku 5.5 (option) | $0.10 / $0.50 | under $0.01 | under $0.50 |

The eval measures the real figures, so the model choice can be made on measured success and cost.
Development budget: about **$20–40** of API credit covers building, testing and a dozen eval runs on
the default model. Spend caps are set in the Anthropic Console, and the app enforces a per-user
daily cost cap.

---

## 12. Features beyond the brief that help users most

1. **Safety badges with reasons:** every dish shows "safe for you" or exactly why not ("contains
   gluten"). Builds trust and makes the guardrails visible.
2. **Family and multi-diet orders:** one order for a Jain parent, a vegan teen and a non-veg
   friend, each item checked against the right person's profile.
3. **Your usual, one tap:** "Same as Friday?" from order history (G2).
4. **Budget mode:** monthly food budget with a gentle tracker; Genie suggests within it.
5. **Fasting and festival modes:** Navratri / vrat, Ramzan iftar timing, Ekadashi: filter and
   suggest correctly.
6. **Arrive-by ordering:** "food by 1:15 for my meeting" picks restaurants whose ETA fits.
7. **Spice and taste learning:** learns that "spicy" means 3 for one user and 5 for another.
8. **Group orders via shared link** with per-person diet checks and a split-bill summary.
9. **Voice and Hinglish:** "kuch teekha mangwa do, 300 ke andar".
10. **Proactive, permissioned nudges:** rain → hot soups; late night → open-late kitchens.
11. **Personal assistant avatar:** users name and style their Genie (look, colour, voice, tone,
    language), stored as a small JSON in the profile; it appears in chat and notifications.
12. **Transparency log:** "what Genie did and why" for every order: searches, filters applied,
    items rejected for safety.
13. **Accessibility first:** screen-reader-friendly chat, large-text mode, full keyboard use, voice.

---

## 13. Risks and how we handle them

| Risk | Mitigation |
| --- | --- |
| Graders hit a cold instance | Warm instance during grading window; health check endpoint |
| MCP client differences (auth headers, elicitation support) | Test in Inspector, Claude Desktop (`mcp-remote`) and Cursor; elicitation has a fallback |
| LLM non-determinism | Guardrails don't depend on the model; evals run multiple times and report variance |
| Intents with no feasible answer | Honest "nothing matches" plus safe alternatives, graded accordingly |
| Free-tier limits change | Everything is a standard Docker image + Postgres URL; moving hosts is config only |
| Cost overrun | Console spend cap, per-user daily cap, prompt caching, effort tuning |
