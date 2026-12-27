import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN, signedInUser, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(async () => t.close());

/** Cheapest safe dish at a restaurant for a given request helper. */
async function cheapestSafe(req: Awaited<ReturnType<typeof signedInUser>>["req"], restaurantId: string) {
  const menu = (await req("GET", `/api/restaurants/${restaurantId}`)).json() as {
    dishes: { id: string; price: number; safeForYou: boolean }[];
  };
  return menu.dishes.filter((d) => d.safeForYou).sort((a, b) => a.price - b.price)[0]!;
}

describe("M1: accounts, sessions, profile", () => {
  it("signs up, reads and updates the profile, logs out", async () => {
    const u = await signedInUser(t);
    const p = await u.req("PATCH", "/api/me", {
      diet: "jain",
      allergens: ["Peanuts", "milk"],
      budget: 400,
      address: { label: "Home", line1: "12 MG Road", city: "Bengaluru" },
    });
    expect(p.statusCode).toBe(200);
    expect(p.json().profile).toMatchObject({
      diet: "jain",
      allergens: ["dairy", "peanut"],
      budget: 400,
      city: "Bengaluru",
    });
    const out = await u.req("POST", "/api/auth/logout");
    expect(out.statusCode).toBe(200);
    expect((await u.req("GET", "/api/me")).statusCode).toBe(401);
  });

  it("rejects weak passwords, duplicate emails and bad logins without leaking which", async () => {
    const weak = await t.app.inject({
      method: "POST",
      url: "/api/auth/signup",
      headers: { origin: ORIGIN },
      payload: { name: "A", email: "a@x.com", password: "short", city: "Pune" },
    });
    expect(weak.statusCode).toBe(400);
    const u = await signedInUser(t);
    const dup = await t.app.inject({
      method: "POST",
      url: "/api/auth/signup",
      headers: { origin: ORIGIN },
      payload: { name: "A", email: u.email, password: "correct-horse-9", city: "Pune" },
    });
    expect(dup.json().error.code).toBe("EMAIL_TAKEN");
    const wrong = await t.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: ORIGIN },
      payload: { email: u.email, password: "wrong-password-1" },
    });
    const missing = await t.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: ORIGIN },
      payload: { email: "nobody@x.com", password: "wrong-password-1" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(missing.json()).toEqual(wrong.json());
    const ok = await t.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: ORIGIN },
      payload: { email: u.email, password: "correct-horse-9" },
    });
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers["set-cookie"])).toMatch(/HttpOnly/i);
    expect(String(ok.headers["set-cookie"])).toMatch(/SameSite=Lax/i);
  });

  it("locks an account after repeated failed logins", async () => {
    const u = await signedInUser(t);
    for (let i = 0; i < 5; i++) {
      await t.app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: ORIGIN },
        payload: { email: u.email, password: "nope-nope-1" },
      });
    }
    const locked = await t.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: ORIGIN },
      payload: { email: u.email, password: "correct-horse-9" },
    });
    expect(locked.json().error.code).toBe("RATE_LIMITED");
  });

  it("blocks cross-origin state changes (CSRF)", async () => {
    const u = await signedInUser(t);
    const res = await t.app.inject({
      method: "PATCH",
      url: "/api/me",
      headers: { cookie: u.cookie, origin: "https://evil.example" },
      payload: { diet: "veg" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("sets security headers", async () => {
    const res = await t.app.inject({ method: "GET", url: "/healthz" });
    expect(res.headers["content-security-policy"]).toMatch(/default-src 'self'/);
    expect(res.headers["content-security-policy"]).toMatch(/frame-ancestors 'none'/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });
});

describe("M2: catalogue, cart, orders", () => {
  it("searches with filters and returns ETA, offers and cost for two", async () => {
    const u = await signedInUser(t, { diet: "veg", allergens: ["peanut"] });
    const res = (await u.req("GET", "/api/restaurants?spice_min=3&max_price=300&max_eta_minutes=60")).json();
    expect(res.city).toBe("Bengaluru");
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      expect(r.isOpen).toBe(true);
      expect(r.etaMinutes).toBeLessThanOrEqual(60);
      expect(r.costForTwo).toBeGreaterThan(0);
    }
  });

  it("refuses unsafe dishes, closed restaurants and other cities", async () => {
    const u = await signedInUser(t, { diet: "veg", allergens: ["gluten"] });
    const nonveg = await u.req("POST", "/api/cart/items", { dish_id: "D0002", quantity: 1 }); // Chettinad Chicken
    expect(nonveg.json().error.code).toBe("DIET_CONFLICT");
    const gluten = await u.req("POST", "/api/cart/items", { dish_id: "D0003", quantity: 1 }); // Rava Upma (gluten)
    expect(gluten.json().error.code).toBe("ALLERGEN_CONFLICT");
    const closed = t.services.catalog
      .search(
        { include_closed: true, limit: 50 },
        { diet: "nonveg", allergens: [], city: "Bengaluru", location: { lat: 12.97, lng: 77.59 } },
      )
      .find((r) => !r.isOpen);
    if (closed) {
      const dish = t.services.catalog.dishesOf(closed.id)[0]!;
      const c = await u.req("POST", "/api/cart/items", { dish_id: dish.id, quantity: 1 });
      expect(c.json().error.code).toBe("RESTAURANT_CLOSED");
    }
    const mumbaiDish = t.services.catalog.dishesOf("R002")[0]!;
    expect((await u.req("POST", "/api/cart/items", { dish_id: mumbaiDish.id })).statusCode).toBe(403);
  });

  it("keeps one restaurant per cart and versions every change", async () => {
    const u = await signedInUser(t);
    const a = await cheapestSafe(u.req, "R001");
    const c1 = (await u.req("POST", "/api/cart/items", { dish_id: a.id, quantity: 2 })).json().cart;
    expect(c1.itemCount).toBe(2);
    const other = t.services.catalog
      .search({ limit: 50 }, { diet: "nonveg", allergens: [], city: "Bengaluru", location: { lat: 12.97, lng: 77.59 } })
      .find((r) => r.id !== "R001")!;
    const b = await cheapestSafe(u.req, other.id);
    const conflict = await u.req("POST", "/api/cart/items", { dish_id: b.id });
    expect(conflict.json().error.code).toBe("CART_RESTAURANT_CONFLICT");
    const replaced = (await u.req("POST", "/api/cart/items", { dish_id: b.id, replace_cart: true })).json().cart;
    expect(replaced.restaurant.id).toBe(other.id);
    expect(replaced.version).toBeGreaterThan(c1.version);
    const emptied = (await u.req("PATCH", "/api/cart/items", { dish_id: b.id, quantity: 0 })).json().cart;
    expect(emptied.itemCount).toBe(0);
    expect(emptied.restaurant).toBeNull();
  });

  it("previews, places and tracks an order through every state", async () => {
    const u = await signedInUser(t);
    const d = await cheapestSafe(u.req, "R001");
    await u.req("POST", "/api/cart/items", { dish_id: d.id, quantity: 2 });
    const preview = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    expect(preview.confirmationId).toMatch(/^cnf_/);
    expect(preview.cart.price.offer?.code).toBe("WELCOME40"); // first order
    const placed = await u.req("POST", "/api/orders", { confirmation_id: preview.confirmationId });
    expect(placed.statusCode).toBe(201);
    const order = placed.json().order;
    expect(order.status).toBe("PLACED");
    expect(order.price.total).toBe(preview.cart.price.total);
    // Tracking map: restaurant -> delivery point, rider leaves before arrival.
    expect(order.route.from.lat).toEqual(expect.any(Number));
    expect(order.route.to.lat).toEqual(expect.any(Number));
    expect(Date.parse(order.route.pickupAt)).toBeLessThan(Date.parse(order.route.arriveAt));
    expect((await u.req("GET", "/api/cart")).json().cart.itemCount).toBe(0);
    const seen = new Set<string>();
    for (let i = 0; i < 120; i++) {
      t.clock.advance(60_000);
      seen.add((await u.req("GET", `/api/orders/${order.id}`)).json().order.status);
    }
    expect([...seen]).toEqual(expect.arrayContaining(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]));
    const cancel = await u.req("POST", `/api/orders/${order.id}/cancel`, {});
    expect(cancel.json().error.code).toBe("NOT_CANCELLABLE");
    const usual = (await u.req("GET", "/api/usual")).json().usual;
    expect(usual.restaurant.id).toBe("R001");
  });

  it("allows cancelling early, then shows CANCELLED", async () => {
    const u = await signedInUser(t);
    const d = await cheapestSafe(u.req, "R001");
    await u.req("POST", "/api/cart/items", { dish_id: d.id });
    const p = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    const o = (await u.req("POST", "/api/orders", { confirmation_id: p.confirmationId })).json().order;
    const c = (await u.req("POST", `/api/orders/${o.id}/cancel`, { reason: "changed my mind" })).json().order;
    expect(c.status).toBe("CANCELLED");
    t.clock.advance(3600_000);
    expect((await u.req("GET", `/api/orders/${o.id}`)).json().order.status).toBe("CANCELLED");
  });
});

describe("confirmation ids", () => {
  async function previewed() {
    const u = await signedInUser(t);
    const d = await cheapestSafe(u.req, "R001");
    await u.req("POST", "/api/cart/items", { dish_id: d.id });
    const p = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    return { u, d, p };
  }

  it("rejects missing, unknown, reused, expired and stale ids", async () => {
    const { u, d, p } = await previewed();
    expect((await u.req("POST", "/api/orders", {})).json().error.code).toBe("VALIDATION_ERROR");
    expect((await u.req("POST", "/api/orders", { confirmation_id: "cnf_doesnotexist000000" })).json().error.code).toBe(
      "CONFIRMATION_INVALID",
    );

    await u.req("POST", "/api/cart/items", { dish_id: d.id }); // cart changed after preview
    expect((await u.req("POST", "/api/orders", { confirmation_id: p.confirmationId })).json().error.code).toBe(
      "CONFIRMATION_STALE",
    );

    const p2 = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    t.clock.advance(5 * 60_000 + 1000);
    expect((await u.req("POST", "/api/orders", { confirmation_id: p2.confirmationId })).json().error.code).toBe(
      "CONFIRMATION_EXPIRED",
    );

    const p3 = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    expect((await u.req("POST", "/api/orders", { confirmation_id: p3.confirmationId })).statusCode).toBe(201);
    expect((await u.req("POST", "/api/orders", { confirmation_id: p3.confirmationId })).json().error.code).toBe(
      "CONFIRMATION_USED",
    );
  });

  it("does not let one user use another user's confirmation id or see their orders (IDOR)", async () => {
    const { p } = await previewed();
    const mallory = await signedInUser(t);
    expect((await mallory.req("POST", "/api/orders", { confirmation_id: p.confirmationId })).json().error.code).toBe(
      "CONFIRMATION_INVALID",
    );

    const alice = await signedInUser(t);
    const d = await cheapestSafe(alice.req, "R001");
    await alice.req("POST", "/api/cart/items", { dish_id: d.id });
    const ap = (await alice.req("POST", "/api/checkout/preview", {})).json().preview;
    const order = (await alice.req("POST", "/api/orders", { confirmation_id: ap.confirmationId })).json().order;
    expect((await mallory.req("GET", `/api/orders/${order.id}`)).statusCode).toBe(404);
    expect((await mallory.req("POST", `/api/orders/${order.id}/cancel`, {})).statusCode).toBe(404);
  });

  it("needs a separate acknowledgement above ₹2,000", async () => {
    const u = await signedInUser(t);
    const d = await cheapestSafe(u.req, "R001");
    await u.req("POST", "/api/cart/items", { dish_id: d.id, quantity: 20 });
    const p = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    expect(p.cart.price.total).toBeGreaterThan(2000);
    expect(p.requiresHighValueAck).toBe(true);
    expect((await u.req("POST", "/api/orders", { confirmation_id: p.confirmationId })).json().error.code).toBe(
      "HIGH_VALUE_ACK_REQUIRED",
    );
    const acked = (await u.req("POST", "/api/checkout/preview", { acknowledge_high_value: true })).json().preview;
    expect(acked.highValueAcknowledged).toBe(true);
    expect((await u.req("POST", "/api/orders", { confirmation_id: acked.confirmationId })).statusCode).toBe(201);
  });

  it("re-checks policy at placement when the profile changed after the preview", async () => {
    const { u, p } = await previewed();
    const menu = t.services.catalog.dishesOf("R001");
    const inCart = (await u.req("GET", "/api/cart")).json().cart.lines[0].dishId;
    const dish = menu.find((d) => d.id === inCart)!;
    // Make the dish unsafe for this user after previewing.
    if (dish.vegType !== "veg") await u.req("PATCH", "/api/me", { diet: "veg" });
    else await u.req("PATCH", "/api/me", { diet: "jain" });
    const res = (await u.req("POST", "/api/orders", { confirmation_id: p.confirmationId })).json();
    if (dish.vegType === "veg" && dish.jainFriendly) expect(res.order ?? res.error).toBeDefined();
    else expect(["DIET_CONFLICT", "CONFIRMATION_STALE"]).toContain(res.error.code);
  });
});

describe("required contract: POST /api/eval/token", () => {
  it("creates a user with the profile and returns a bearer token", async () => {
    const res = await t.app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 },
    });
    expect(res.statusCode).toBe(200);
    const { token } = res.json();
    expect(token).toMatch(/^tw_[A-Za-z0-9_-]{43}$/);
    expect(res.headers["cache-control"]).toBe("no-store");
    const userId = await t.services.users.verifyToken(token);
    const ctx = await t.services.users.context(userId!);
    expect(ctx).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500, isEval: true });
  });

  it("validates strictly", async () => {
    const bad = [
      { diet: "vegan", allergens: [], city: "Pune" },
      { diet: "veg", allergens: [], city: "Paris" },
      { diet: "veg", allergens: ["kiwi"], city: "Pune" },
      { diet: "veg", allergens: [], city: "Pune", is_admin: true },
    ];
    for (const payload of bad) {
      const res = await t.app.inject({ method: "POST", url: "/api/eval/token", payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it("can be disabled", async () => {
    const off = await makeTestApp({ env: { EVAL_TOKEN_ENABLED: "false" } });
    const res = await off.app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: { diet: "veg", allergens: [], city: "Pune" },
    });
    expect(res.statusCode).toBe(404);
    await off.close();
  });
});
