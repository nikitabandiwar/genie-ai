import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AddToCart,
  CancelRequest,
  CITIES,
  City,
  EvalTokenRequest,
  LoginRequest,
  PlaceOrderRequest,
  PreviewRequest,
  ProfileUpdate,
  SearchQuery,
  SignupRequest,
  UpdateCartItem,
  MAX_PIN_KM_FROM_CENTRE,
} from "@twiggy/contracts";
import { AppError } from "../../domain/errors.js";
import { CITY_CENTRES, haversineKm } from "../../domain/geo.js";
import { WELCOME_OFFER } from "../../domain/pricing.js";
import type { Services } from "../../services/index.js";
import { SESSION_TTL_MS, toProfile, USER_TOKEN_TTL_MS } from "../../services/users.js";
import { safeEqual } from "../../lib/crypto.js";
import { assertSameOrigin, parse, requireUser, SESSION_COOKIE, SseStream, userContext } from "../support.js";

const OrderIdParam = z.object({ id: z.string().regex(/^TW-[A-Z0-9]{8}$/) });
const RestaurantIdParam = z.object({ id: z.string().regex(/^R\d{3}$/) });

/** Query strings arrive as strings; coerce the numeric and boolean filters before validating. */
function searchFromQuery(q: Record<string, string | undefined>) {
  const num = (v?: string) => (v === undefined || v === "" ? undefined : Number(v));
  const bool = (v?: string) => (v === undefined ? undefined : v === "true" || v === "1");
  return parse(SearchQuery, {
    query: q.query || undefined,
    cuisine: q.cuisine || undefined,
    veg_only: bool(q.veg_only),
    max_price: num(q.max_price),
    min_rating: num(q.min_rating),
    max_eta_minutes: num(q.max_eta_minutes),
    spice_min: num(q.spice_min),
    spice_max: num(q.spice_max),
    include_closed: bool(q.include_closed),
    limit: num(q.limit),
  });
}

export async function apiRoutes(
  app: FastifyInstance,
  services: Services,
  opts: { genieAvailable: boolean } = { genieAvailable: false },
): Promise<void> {
  const auth = requireUser(services);
  const authLimit = { rateLimit: { max: services.config.AUTH_RATE_LIMIT, timeWindow: "1 minute" } };
  const cookieOpts = {
    httpOnly: true,
    secure: services.config.isProd,
    sameSite: "lax" as const,
    path: "/",
  };

  // ---- health ------------------------------------------------------------------------------
  app.get("/healthz", async () => ({ ok: true }));
  app.get("/api/meta", async () => ({
    cities: CITIES,
    genie: opts.genieAvailable && services.config.GENIE_ENABLED,
    welcomeOffer: WELCOME_OFFER,
  }));

  // ---- scheduled jobs (Vercel Cron in production; the long-running server uses a timer) -----
  const assertCron = (req: { headers: { authorization?: string } }) => {
    const secret = services.config.CRON_SECRET;
    const given = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
    if (!secret || !safeEqual(given, secret)) throw new AppError("NOT_FOUND", "Not found");
  };
  /** Meal-time nudges from each customer's order history, into their in-app inbox. */
  app.get("/api/cron/nudges/:slot", async (req) => {
    assertCron(req);
    const { slot } = req.params as { slot?: string };
    if (slot !== "lunch" && slot !== "dinner") throw new AppError("NOT_FOUND", "Not found");
    return { ok: true, slot, sent: await services.nudges.sendScheduled(slot) };
  });
  app.get("/api/cron/housekeeping", async (req) => {
    assertCron(req);
    const [evalUsers] = await Promise.all([
      services.users.purgeExpiredEvalUsers(),
      services.users.purgeExpiredSessions(),
      services.oauth.purgeExpired(),
    ]);
    return { ok: true, purged: { evalUsers } };
  });

  // ---- required contract: eval token -------------------------------------------------------
  app.post("/api/eval/token", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    if (!services.config.EVAL_TOKEN_ENABLED) throw new AppError("NOT_FOUND", "Not found");
    const body = parse(EvalTokenRequest, req.body);
    const { token } = await services.users.createEvalUser(body);
    reply.header("Cache-Control", "no-store");
    return { token };
  });

  // ---- demo: sign in as a fresh, private copy of "Reva" ---------------------------------------
  app.post("/api/auth/demo", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    assertSameOrigin(req, services);
    if (!services.config.DEMO_ENABLED) throw new AppError("NOT_FOUND", "Not found");
    const userId = await services.users.createDemoUser();
    // The demo starts with a nudge in the inbox, as if the lunch/dinner job had already run.
    await services.nudges.deliver(userId, "welcome").catch(() => false);
    const s = await services.users.createSession(userId);
    // Demo copies live for 24 hours, like eval users; the session never outlives them.
    reply.setCookie(SESSION_COOKIE, s.token, { ...cookieOpts, maxAge: 24 * 3600 });
    reply.code(201);
    return { profile: toProfile(await services.users.byId(userId)) };
  });

  // ---- auth ----------------------------------------------------------------------------------
  app.post("/api/auth/signup", { config: authLimit }, async (req, reply) => {
    assertSameOrigin(req, services);
    const body = parse(SignupRequest, req.body);
    const user = await services.users.signup(body);
    const s = await services.users.createSession(user.id);
    reply.setCookie(SESSION_COOKIE, s.token, { ...cookieOpts, maxAge: SESSION_TTL_MS / 1000 });
    reply.code(201);
    return { profile: toProfile(user) };
  });

  app.post("/api/auth/login", { config: authLimit }, async (req, reply) => {
    assertSameOrigin(req, services);
    const body = parse(LoginRequest, req.body);
    const user = await services.users.login(body);
    // A fresh session id on every login prevents session fixation.
    const old = req.cookies[SESSION_COOKIE];
    if (old) await services.users.destroySession(old);
    const s = await services.users.createSession(user.id);
    reply.setCookie(SESSION_COOKIE, s.token, { ...cookieOpts, maxAge: SESSION_TTL_MS / 1000 });
    return { profile: toProfile(user) };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    assertSameOrigin(req, services);
    const token = req.cookies[SESSION_COOKIE];
    if (token) await services.users.destroySession(token);
    reply.clearCookie(SESSION_COOKIE, cookieOpts);
    return { ok: true };
  });

  // ---- profile -------------------------------------------------------------------------------
  app.get("/api/me", { preHandler: auth }, async (req) => {
    const u = await services.users.byId(req.userId!);
    return { profile: { ...toProfile(u), isAdmin: services.admin.isAdmin(u.email) } };
  });

  // ---- nudges: witty, personal suggestions from order history and time of day ----------------
  app.get("/api/nudges", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const userId = token ? await services.users.sessionUser(token) : null;
    reply.header("Cache-Control", "private, no-store");
    return { nudges: await services.nudges.forUser(userId) };
  });

  // ---- notification inbox (filled by the scheduled nudge jobs) -------------------------------
  app.get(
    "/api/notifications",
    { preHandler: auth, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      return services.nudges.inbox(req.userId!);
    },
  );
  app.post(
    "/api/notifications/read",
    { preHandler: auth, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req) => {
      assertSameOrigin(req, services);
      await services.nudges.markAllRead(req.userId!);
      return { ok: true };
    },
  );

  // ---- owner dashboard: only for ADMIN_EMAILS; everyone else gets a plain 404 -------------------
  app.get(
    "/api/admin/overview",
    { preHandler: auth, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const u = await services.users.byId(req.userId!);
      if (!services.admin.isAdmin(u.email)) throw new AppError("NOT_FOUND", "Not found");
      reply.header("Cache-Control", "no-store");
      return services.admin.overview();
    },
  );

  app.patch("/api/me", { preHandler: auth }, async (req) => {
    const body = parse(ProfileUpdate, req.body);
    // Pin coordinates for a saved address so ETAs are personal; city centre when not given.
    if (body.address && (body.address.lat === undefined || body.address.lng === undefined)) {
      const c = CITY_CENTRES[body.address.city];
      body.address = { ...body.address, lat: c.lat, lng: c.lng };
    } else if (
      body.address &&
      haversineKm({ lat: body.address.lat!, lng: body.address.lng! }, CITY_CENTRES[body.address.city]) >
        MAX_PIN_KM_FROM_CENTRE
    ) {
      // A pin far outside the city would make ETAs and delivery fees meaningless.
      throw new AppError(
        "VALIDATION_ERROR",
        `That map pin is outside ${body.address.city}. Move it closer to the city.`,
      );
    }
    return { profile: toProfile(await services.users.updateProfile(req.userId!, body)) };
  });

  // ---- MCP tokens ----------------------------------------------------------------------------
  app.get("/api/tokens", { preHandler: auth }, async (req) => ({
    tokens: await services.users.listTokens(req.userId!),
  }));
  app.post("/api/tokens", { preHandler: auth }, async (req, reply) => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(40) }).strict(), req.body);
    const t = await services.users.issueToken(req.userId!, body.name, USER_TOKEN_TTL_MS);
    reply.header("Cache-Control", "no-store");
    reply.code(201);
    return { token: t.token, id: t.id, expiresAt: t.expiresAt.toISOString() };
  });
  app.delete("/api/tokens/:id", { preHandler: auth }, async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    await services.users.revokeToken(req.userId!, id);
    return { ok: true };
  });

  // ---- catalogue (public browsing uses the city's centre; signed-in users get their profile) -
  async function viewerFor(req: { userId?: string; query: unknown; cookies: Record<string, string | undefined> }) {
    const token = req.cookies[SESSION_COOKIE];
    const userId = token ? await services.users.sessionUser(token) : null;
    if (userId) return services.users.context(userId);
    const { city } = parse(z.object({ city: City.default("Bengaluru") }).passthrough(), req.query);
    return { diet: "nonveg" as const, allergens: [], city, location: CITY_CENTRES[city] };
  }

  app.get("/api/restaurants", async (req) => {
    const viewer = await viewerFor(req);
    const q = searchFromQuery(req.query as Record<string, string | undefined>);
    return {
      city: viewer.city,
      cuisines: services.catalog.cuisines(viewer.city),
      restaurants: services.catalog.search({ ...q, limit: q.limit ?? 50 }, viewer, {
        healthyOnly: (req.query as Record<string, string | undefined>).healthy_only === "true",
      }),
    };
  });

  app.get("/api/restaurants/:id", async (req) => {
    const { id } = parse(RestaurantIdParam, req.params);
    return services.catalog.menu(id, await viewerFor(req));
  });

  // ---- cart ----------------------------------------------------------------------------------
  app.get("/api/cart", { preHandler: auth }, async (req) => ({
    cart: await services.commerce.getCart(await userContext(services, req)),
  }));

  app.post("/api/cart/items", { preHandler: auth }, async (req) => {
    const body = parse(AddToCart.extend({ replace_cart: z.boolean().optional() }), req.body);
    const ctx = await userContext(services, req);
    return {
      cart: await services.commerce.addToCart(ctx, body.dish_id, body.quantity, { replace: body.replace_cart }),
    };
  });

  app.patch("/api/cart/items", { preHandler: auth }, async (req) => {
    const body = parse(UpdateCartItem, req.body);
    return {
      cart: await services.commerce.updateCartItem(await userContext(services, req), body.dish_id, body.quantity),
    };
  });

  app.delete("/api/cart", { preHandler: auth }, async (req) => ({
    cart: await services.commerce.clearCart(await userContext(services, req)),
  }));

  // ---- checkout --------------------------------------------------------------------------------
  app.post("/api/checkout/preview", { preHandler: auth }, async (req, reply) => {
    const body = parse(PreviewRequest, req.body);
    reply.header("Cache-Control", "no-store");
    return {
      preview: await services.commerce.preview(await userContext(services, req), {
        acknowledgeHighValue: body.acknowledge_high_value,
      }),
    };
  });

  app.post("/api/orders", { preHandler: auth }, async (req, reply) => {
    const body = parse(PlaceOrderRequest, req.body);
    const order = await services.commerce.placeOrder(
      await userContext(services, req),
      body.confirmation_id,
      body.idempotency_key,
    );
    services.events.orderChanged(req.userId!, order.id);
    reply.code(201);
    return { order };
  });

  app.get("/api/orders", { preHandler: auth }, async (req) => ({
    orders: await services.commerce.listOrders(await userContext(services, req)),
  }));

  app.get("/api/orders/:id", { preHandler: auth }, async (req) => {
    const { id } = parse(OrderIdParam, req.params);
    return { order: await services.commerce.track(await userContext(services, req), id) };
  });

  app.post("/api/orders/:id/cancel", { preHandler: auth }, async (req) => {
    const { id } = parse(OrderIdParam, req.params);
    const body = parse(CancelRequest, req.body);
    const order = await services.commerce.cancel(await userContext(services, req), id, body.reason);
    services.events.orderChanged(req.userId!, order.id);
    return { order };
  });

  app.get("/api/usual", { preHandler: auth }, async (req) => ({
    usual: await services.commerce.usual(await userContext(services, req)),
  }));

  /** Live order tracking: pushes the order each time its status changes, until it is final. */
  app.get("/api/orders/:id/events", { preHandler: auth }, async (req, reply) => {
    const { id } = parse(OrderIdParam, req.params);
    const ctx = await userContext(services, req);
    await services.commerce.orderRow(ctx, id); // 404 before switching to a stream
    const sse = new SseStream(reply, req.headers.origin);
    let timer: NodeJS.Timeout | undefined;
    const push = async () => {
      if (sse.isClosed) return;
      clearTimeout(timer);
      const row = await services.commerce.orderRow(ctx, id);
      const order = services.commerce.toOrder(row);
      sse.send({ type: "order", order });
      if (order.status === "DELIVERED" || order.status === "CANCELLED") return sse.close();
      const next = services.commerce.nextChange(row);
      const wait = next ? Math.max(250, next.getTime() - services.now().getTime() + 50) : 30_000;
      timer = setTimeout(() => void push().catch(() => sse.close()), Math.min(wait, 30_000));
    };
    const onEvent = (orderId: string) => orderId === id && void push().catch(() => sse.close());
    services.events.on(`order:${ctx.userId}`, onEvent);
    // On serverless, end the stream before the function's time limit; EventSource reconnects.
    const maxMs = services.config.STREAM_MAX_MS;
    const lifetime = maxMs ? setTimeout(() => sse.close(), maxMs) : undefined;
    sse.retry(3000);
    sse.onClose(() => {
      clearTimeout(lifetime);
      clearTimeout(timer);
      services.events.off(`order:${ctx.userId}`, onEvent);
    });
    await push();
  });
}
