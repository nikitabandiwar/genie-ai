import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { maskEmail } from "../src/services/admin.js";
import { makeTestApp, signedInUser, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp({ env: { ADMIN_EMAILS: " Owner@Example.com , ops@example.com" } });
}, 60_000);
afterAll(async () => t.close());

describe("owner dashboard", () => {
  it("is invisible to everyone not in ADMIN_EMAILS", async () => {
    const u = await signedInUser(t);
    expect((await u.req("GET", "/api/me")).json().profile.isAdmin).toBe(false);
    expect((await u.req("GET", "/api/admin/overview")).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/admin/overview" })).statusCode).toBe(401);
  });

  it("shows the owner orders, revenue, Genie usage and activity, with emails masked", async () => {
    const buyer = await signedInUser(t, { email: "buyer@example.com" });
    const menu = (await buyer.req("GET", "/api/restaurants/R001")).json() as {
      dishes: { id: string; price: number; safeForYou: boolean }[];
    };
    const dish = menu.dishes.filter((d) => d.safeForYou).sort((a, b) => a.price - b.price)[0]!;
    await buyer.req("POST", "/api/cart/items", { dish_id: dish.id, quantity: 2 });
    const preview = (await buyer.req("POST", "/api/checkout/preview", {})).json().preview;
    const placed = await buyer.req("POST", "/api/orders", { confirmation_id: preview.confirmationId });
    expect(placed.statusCode).toBe(201);

    const owner = await signedInUser(t, { email: "owner@example.com" });
    expect((await owner.req("GET", "/api/me")).json().profile.isAdmin).toBe(true);
    const res = await owner.req("GET", "/api/admin/overview");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const o = res.json();
    expect(o.orders.last24h).toBeGreaterThanOrEqual(1);
    expect(o.orders.gmv24h).toBeGreaterThanOrEqual(preview.cart.price.total);
    expect(o.orders.byCity[0].city).toBe("Bengaluru");
    expect(o.users.total).toBeGreaterThanOrEqual(2);
    expect(o.recentOrders[0]).toMatchObject({ email: "b•••@example.com", total: preview.cart.price.total });
    expect(o.activity.some((a: { action: string }) => a.action === "auth.signup")).toBe(true);
    expect(o.health.status).toBe("ok");
    expect(JSON.stringify(o)).not.toContain("buyer@example.com");
  });

  it("masks emails", () => {
    expect(maskEmail("asha@gmail.com")).toBe("a•••@gmail.com");
    expect(maskEmail(null)).toBeNull();
  });
});

describe("delivery pin", () => {
  it("saves a pin inside the city and refuses one far outside it", async () => {
    const u = await signedInUser(t);
    const ok = await u.req("PATCH", "/api/me", {
      address: { label: "Home", line1: "12 MG Road", city: "Bengaluru", lat: 12.975, lng: 77.605 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().profile.address).toMatchObject({ lat: 12.975, lng: 77.605 });
    const far = await u.req("PATCH", "/api/me", {
      address: { label: "Home", line1: "12 MG Road", city: "Bengaluru", lat: 19.07, lng: 72.87 },
    });
    expect(far.statusCode).toBe(400);
  });
});
