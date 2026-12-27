import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(async () => t.close());

const startDemo = () => t.app.inject({ method: "POST", url: "/api/auth/demo", headers: { origin: ORIGIN } });

describe("Try the demo as Reva", () => {
  it("signs each visitor in as their own private copy of Reva", async () => {
    const a = await startDemo();
    const b = await startDemo();
    expect(a.statusCode).toBe(201);
    expect(a.json().profile).toMatchObject({
      name: "Reva",
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      budget: 500,
    });
    expect(a.json().profile.id).not.toBe(b.json().profile.id);
    const cookie = String(a.headers["set-cookie"]).split(";")[0]!;
    const me = await t.app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.json().profile.name).toBe("Reva");
  });

  it("is removed after 24 hours with everything it did", async () => {
    const a = await startDemo();
    const cookie = String(a.headers["set-cookie"]).split(";")[0]!;
    t.clock.advance(25 * 3600_000);
    await t.services.users.purgeExpiredEvalUsers();
    expect((await t.app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("refuses cross-site requests", async () => {
    const res = await t.app.inject({
      method: "POST",
      url: "/api/auth/demo",
      headers: { origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(403);
  });
});
