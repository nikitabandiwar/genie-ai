import type { FastifyInstance } from "fastify";
import type { LlmClient } from "../src/agent/llm.js";
import { loadConfig } from "../src/config.js";
import { openDatabase, type DbHandle } from "../src/db/client.js";
import { seedCatalogue } from "../src/db/seed.js";
import { buildApp } from "../src/http/app.js";
import { createServices, type Services } from "../src/services/index.js";

export const ORIGIN = "http://localhost:5173";

export class Clock {
  t = new Date("2026-12-26T07:30:00Z"); // 13:00 IST
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t = new Date(this.t.getTime() + ms);
  }
}

export interface TestApp {
  app: FastifyInstance;
  services: Services;
  clock: Clock;
  handle: DbHandle;
  close(): Promise<void>;
}

/** A fully wired app on a throwaway in-memory Postgres, seeded from the real dataset. */
export async function makeTestApp(
  opts: { env?: Record<string, string>; llm?: LlmClient | null } = {},
): Promise<TestApp> {
  const config = loadConfig({
    NODE_ENV: "test",
    PUBLIC_ORIGIN: ORIGIN,
    LOG_LEVEL: "silent",
    SIM_SPEED: "1",
    AUTH_RATE_LIMIT: "10000",
    ...opts.env,
  });
  const handle = await openDatabase({ url: "", dataDir: "memory://" });
  await seedCatalogue(handle.db);
  const clock = new Clock();
  const services = await createServices(handle.db, config, clock.now);
  const app = await buildApp(services, { llm: opts.llm ?? null, logger: false });
  await app.ready();
  return {
    app,
    services,
    clock,
    handle,
    close: async () => {
      await app.close();
      await handle.close();
    },
  };
}

/** Signs up a user through the API and returns a cookie-carrying request helper. */
export async function signedInUser(
  t: TestApp,
  over: { email?: string; city?: string; diet?: string; allergens?: string[]; budget?: number | null } = {},
) {
  const email = over.email ?? `u${Math.random().toString(36).slice(2, 10)}@example.com`;
  const res = await t.app.inject({
    method: "POST",
    url: "/api/auth/signup",
    headers: { origin: ORIGIN },
    payload: { name: "Asha", email, password: "correct-horse-9", city: over.city ?? "Bengaluru" },
  });
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.body}`);
  const cookie = String(res.headers["set-cookie"]).split(";")[0]!;
  const req = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
    t.app.inject({
      method,
      url,
      headers: { cookie, origin: ORIGIN },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    });
  const patch: Record<string, unknown> = {};
  if (over.diet) patch.diet = over.diet;
  if (over.allergens) patch.allergens = over.allergens;
  if (over.budget !== undefined) patch.budget = over.budget;
  if (Object.keys(patch).length) {
    const p = await req("PATCH", "/api/me", patch);
    if (p.statusCode !== 200) throw new Error(`profile failed: ${p.body}`);
  }
  const me = (await req("GET", "/api/me")).json() as { profile: { id: string } };
  return { req, cookie, email, userId: me.profile.id };
}
