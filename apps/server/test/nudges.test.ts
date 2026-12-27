import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, signedInUser, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp({ env: { CRON_SECRET: "cron-secret-for-tests-123" } });
}, 60_000);
afterAll(async () => t.close());

describe("witty nudges from order history", () => {
  it("gives guests a time-of-day nudge with a ready Genie prompt", async () => {
    const res = await t.app.inject({ method: "GET", url: "/api/nudges" });
    expect(res.statusCode).toBe(200);
    const n = res.json().nudges;
    expect(n.length).toBeGreaterThanOrEqual(1);
    expect(n[0].prompt.length).toBeGreaterThan(5);
  });

  it("suggests the customer's most-ordered dish first, with a witty line", async () => {
    const u = await signedInUser(t);
    const menu = (await u.req("GET", "/api/restaurants/R001")).json() as {
      dishes: { id: string; name: string; price: number; safeForYou: boolean }[];
    };
    const dish = menu.dishes.filter((d) => d.safeForYou).sort((a, b) => a.price - b.price)[0]!;
    await u.req("POST", "/api/cart/items", { dish_id: dish.id, quantity: 2 });
    const preview = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    expect((await u.req("POST", "/api/orders", { confirmation_id: preview.confirmationId })).statusCode).toBe(201);
    const n = (await u.req("GET", "/api/nudges")).json().nudges;
    const base = dish.name.replace(/\s*\(.*\)\s*$/, "");
    expect(n[0].id).toBe(`usual:${base}`);
    expect(n[0].prompt).toContain(base);
    expect(`${n[0].title} ${n[0].body}`).toContain(base);
  });

  it("the scheduled job fills the inbox once per slot, only behind the cron secret", async () => {
    const u = await signedInUser(t);
    const menu = (await u.req("GET", "/api/restaurants/R001")).json() as {
      dishes: { id: string; price: number; safeForYou: boolean }[];
    };
    const dish = menu.dishes.filter((d) => d.safeForYou).sort((a, b) => a.price - b.price)[0]!;
    await u.req("POST", "/api/cart/items", { dish_id: dish.id, quantity: 1 });
    const preview = (await u.req("POST", "/api/checkout/preview", {})).json().preview;
    await u.req("POST", "/api/orders", { confirmation_id: preview.confirmationId });

    expect((await t.app.inject({ method: "GET", url: "/api/cron/nudges/lunch" })).statusCode).toBe(404);
    const auth = { authorization: "Bearer cron-secret-for-tests-123" };
    const first = await t.app.inject({ method: "GET", url: "/api/cron/nudges/lunch", headers: auth });
    expect(first.statusCode).toBe(200);
    expect(first.json().sent).toBeGreaterThanOrEqual(1);
    const again = await t.app.inject({ method: "GET", url: "/api/cron/nudges/lunch", headers: auth });
    expect(again.json().sent).toBe(0);
    expect((await t.app.inject({ method: "GET", url: "/api/cron/nudges/brunch", headers: auth })).statusCode).toBe(404);

    const inbox = (await u.req("GET", "/api/notifications")).json();
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0].prompt.length).toBeGreaterThan(5);
    expect((await u.req("POST", "/api/notifications/read", {})).statusCode).toBe(200);
    expect((await u.req("GET", "/api/notifications")).json().unread).toBe(0);
  });

  it("healthy_only hides restaurants whose only matches are treats", async () => {
    const all = (await t.app.inject({ method: "GET", url: "/api/restaurants?city=Bengaluru&query=gulab" })).json();
    const healthy = (
      await t.app.inject({ method: "GET", url: "/api/restaurants?city=Bengaluru&query=gulab&healthy_only=true" })
    ).json();
    expect(all.restaurants.length).toBeGreaterThan(0);
    expect(healthy.restaurants.length).toBe(0);
  });
});
