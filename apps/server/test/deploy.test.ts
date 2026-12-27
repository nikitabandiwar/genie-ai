import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { makeTestApp } from "./helpers.js";

describe("Vercel platform defaults", () => {
  const vercel = {
    VERCEL: "1",
    NODE_ENV: "production",
    VERCEL_PROJECT_PRODUCTION_URL: "twiggy.vercel.app",
    VERCEL_URL: "twiggy-abc123.vercel.app",
    KV_URL: "rediss://default:pw@example.upstash.io:6379",
  } as NodeJS.ProcessEnv;

  it("derives the public origin, preview origins and serverless settings", () => {
    const c = loadConfig(vercel);
    expect(c.PUBLIC_ORIGIN).toBe("https://twiggy.vercel.app");
    expect(c.allowedOrigins).toEqual(["https://twiggy.vercel.app", "https://twiggy-abc123.vercel.app"]);
    expect(c.TRUST_PROXY).toBe(true);
    expect(c.DB_POOL_MAX).toBe(3);
    expect(c.STREAM_MAX_MS).toBe(240_000);
    expect(c.REDIS_URL).toMatch(/^rediss:/);
  });

  it("keeps values set explicitly", () => {
    const c = loadConfig({ ...vercel, PUBLIC_ORIGIN: "https://twiggy.example.com", DB_POOL_MAX: "5" });
    expect(c.PUBLIC_ORIGIN).toBe("https://twiggy.example.com");
    expect(c.DB_POOL_MAX).toBe(5);
  });

  it("changes nothing off Vercel", () => {
    const c = loadConfig({ NODE_ENV: "development" });
    expect(c.TRUST_PROXY).toBe(false);
    expect(c.STREAM_MAX_MS).toBe(0);
  });
});

describe("scheduled housekeeping", () => {
  it("runs only with the cron secret and hides itself otherwise", async () => {
    const t = await makeTestApp({ env: { CRON_SECRET: "s3cret-value-for-tests" } });
    const call = (auth?: string) =>
      t.app.inject({ method: "GET", url: "/api/cron/housekeeping", headers: auth ? { authorization: auth } : {} });
    expect((await call()).statusCode).toBe(404);
    expect((await call("Bearer wrong")).statusCode).toBe(404);
    const ok = await call("Bearer s3cret-value-for-tests");
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true });
    await t.close();
  });

  it("is disabled entirely when no secret is configured", async () => {
    const t = await makeTestApp();
    const res = await t.app.inject({
      method: "GET",
      url: "/api/cron/housekeeping",
      headers: { authorization: "Bearer " },
    });
    expect(res.statusCode).toBe(404);
    await t.close();
  });
});
