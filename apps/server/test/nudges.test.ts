import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, signedInUser, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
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
});
