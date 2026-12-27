import { existsSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import cookie from "@fastify/cookie";
import { ZodError } from "zod";
import { Genie } from "../agent/genie.js";
import type { LlmClient } from "../agent/llm.js";
import { isAppError } from "../domain/errors.js";
import type { Services } from "../services/index.js";
import { apiRoutes } from "./routes/api.js";
import { genieRoutes } from "./routes/genie.js";
import { mcpRoutes } from "./routes/mcp.js";
import { oauthRoutes } from "./routes/oauth.js";

export interface AppOptions {
  llm?: LlmClient | null;
  logger?: boolean;
}

export async function buildApp(services: Services, opts: AppOptions = {}): Promise<FastifyInstance> {
  const { config } = services;
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: config.LOG_LEVEL,
            // Never log credentials or session cookies.
            redact: {
              paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
              censor: "[redacted]",
            },
            ...(config.isProd ? {} : { transport: { target: "pino-pretty", options: { singleLine: true } } }),
          },
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 64 * 1024,
    genReqId: () => crypto.randomUUID(),
    requestIdHeader: false,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Inline style attributes are used for sprite cropping and dynamic widths; no inline script.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https://tile.openstreetmap.org"],
        fontSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        mediaSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    hsts: config.isProd ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  });
  await app.register(cookie);
  // Shared counters in Redis when configured (several serverless instances), otherwise per-instance
  // memory. If Redis is unreachable, limits fail open: availability for customers, while account
  // lockouts (in Postgres) keep protecting logins.
  let redis: import("ioredis").Redis | undefined;
  if (config.REDIS_URL) {
    const { Redis } = await import("ioredis");
    redis = new Redis(config.REDIS_URL, { connectTimeout: 1000, maxRetriesPerRequest: 1, lazyConnect: true });
    redis.on("error", (err: Error) => app.log.warn({ err: err.message }, "rate-limit redis error"));
    app.addHook("onClose", async () => void redis?.disconnect());
  }
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    ...(redis ? { redis, skipOnError: true, nameSpace: "twiggy-rl:" } : {}),
    // Thrown into the error handler below, which renders the standard error body.
    errorResponseBuilder: (_req, ctx) => Object.assign(new Error("Too many requests"), { statusCode: ctx.statusCode }),
  });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Request-Id", reply.request.id);
    if (reply.request.url.startsWith("/api/"))
      reply.header("Cache-Control", reply.getHeader("Cache-Control") ?? "no-store");
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (isAppError(err)) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      return reply
        .code(400)
        .send({ error: { code: "VALIDATION_ERROR", message: err.issues[0]?.message ?? "Invalid input" } });
    }
    const e = err as { statusCode?: number; message?: string; code?: string };
    if (e.statusCode === 429) {
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "Too many requests. Please slow down." } });
    }
    if (e.statusCode && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ error: { code: "VALIDATION_ERROR", message: e.message ?? "Bad request" } });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Something went wrong. Please try again." } });
  });

  const genie = opts.llm ? new Genie(services, opts.llm, (fields, msg) => app.log.error(fields, msg)) : null;
  await app.register(async (scope) => {
    await apiRoutes(scope, services, { genieAvailable: Boolean(genie) });
    await mcpRoutes(scope, services);
    await oauthRoutes(scope, services);
    await genieRoutes(scope, services, genie);
  });

  // Serve the built web app (single origin: no CORS, cookies just work). On Vercel the CDN serves
  // it, and the static plugin is never loaded: Vercel's function loader can't require() its
  // ESM-only dependency.
  const webDist = config.WEB_DIST || path.resolve(process.cwd(), "../web/dist");
  if (!process.env.VERCEL && existsSync(path.join(webDist, "index.html"))) {
    const { default: fastifyStatic } = await import("@fastify/static");
    await app.register(fastifyStatic, { root: webDist, wildcard: false, maxAge: config.isProd ? "1h" : 0 });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !/^\/(api|mcp|oauth|\.well-known)(\/|$|\?)/.test(req.url)) {
        return reply.type("text/html").sendFile("index.html", { maxAge: 0 });
      }
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
    });
  } else {
    app.setNotFoundHandler((_req, reply) =>
      reply.code(404).send({ error: { code: "NOT_FOUND", message: "Not found" } }),
    );
  }
  return app;
}
