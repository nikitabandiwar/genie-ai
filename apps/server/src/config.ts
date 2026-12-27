import { z } from "zod";

/**
 * All configuration comes from the environment and is validated once at boot.
 * The app refuses to start with an unsafe production configuration.
 */
const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  /** Public origin of the app, e.g. https://twiggy.example.com. Used for Origin checks. */
  PUBLIC_ORIGIN: z.string().url().default("http://localhost:5173"),
  /** Extra allowed origins (comma separated), e.g. the Vite dev server. */
  EXTRA_ORIGINS: z.string().default(""),
  /** postgres://… in production. Empty means embedded Postgres (PGlite) under DATA_DIR. */
  DATABASE_URL: z.string().default(""),
  DATA_DIR: z.string().default(".data/pg"),
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Free-tier providers reached through their OpenAI-compatible endpoints. */
  GROQ_API_KEY: z.string().optional(),
  /**
   * Comma-separated, best first. Each Groq model has its own free allowance (requests per day and
   * tokens per minute), so listing several multiplies Genie's free capacity.
   */
  GROQ_MODELS: z.string().default("openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODELS: z.string().default("gemini-3.5-flash,gemini-3.5-flash-lite"),
  /**
   * Order in which Genie tries providers; ones without a key are skipped. A rate-limited or
   * unreachable provider falls through to the next one.
   */
  GENIE_PROVIDERS: z.string().default("groq,gemini,anthropic"),
  GENIE_MODEL: z.string().default("claude-opus-5-5"),
  GENIE_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  /** Hard caps per user turn, so a looping or attacked model cannot run up cost. */
  GENIE_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(50).default(14),
  GENIE_MAX_TOKENS: z.coerce.number().int().min(256).max(16000).default(2048),
  /** Off switch for the AI assistant. The store, API and MCP server keep working. */
  GENIE_ENABLED: bool.default("true"),
  /** Estimated Claude spend allowed per user per day (IST), in US dollars. */
  GENIE_DAILY_BUDGET_USD: z.coerce.number().min(0).max(1000).default(1),
  /**
   * Extra allowance used only to finish an order already in progress (items in the cart, a
   * preview waiting for a yes, or an undelivered order), so a limit never strands a customer.
   */
  GENIE_GRACE_USD: z.coerce.number().min(0).max(1000).default(1),
  /** Estimated spend allowed across all users per day; protects the owner's bill. */
  GENIE_GLOBAL_DAILY_BUDGET_USD: z.coerce.number().min(0).max(100_000).default(25),
  /** Model requests allowed per user per day (IST). Free tiers meter requests, not money. */
  GENIE_DAILY_MODEL_CALLS: z.coerce.number().int().min(0).max(100_000).default(60),
  /** Extra requests used only to finish an order already in progress. */
  GENIE_GRACE_MODEL_CALLS: z.coerce.number().int().min(0).max(100_000).default(30),
  /** Model requests allowed across all users per day; keep it under the providers' free quota. */
  GENIE_GLOBAL_DAILY_MODEL_CALLS: z.coerce.number().int().min(0).max(10_000_000).default(280),
  EVAL_TOKEN_ENABLED: bool.default("true"),
  /** "Try the demo as Reva": a private 24-hour demo account per visitor. */
  DEMO_ENABLED: bool.default("true"),
  /** Comma-separated emails allowed to open the admin dashboard. Set only in the environment. */
  ADMIN_EMAILS: z.string().default(""),
  /** Demo time compression for the order simulator (1 = real time). */
  SIM_SPEED: z.coerce.number().int().min(1).max(600).default(20),
  ENFORCE_OPEN_HOURS: bool.default("false"),
  TRUST_PROXY: bool.default("false"),
  /** Per-IP limit on signup and login attempts per minute. */
  AUTH_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(10),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  WEB_DIST: z.string().default(""),
  /** Maximum database connections per server instance (keep small on serverless). */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Shared secret for scheduled jobs (Vercel Cron sends it as a bearer token). Empty = disabled. */
  CRON_SECRET: z.string().default(""),
  /** Close live streams after this long so serverless functions end; clients reconnect. 0 = never. */
  STREAM_MAX_MS: z.coerce.number().int().min(0).max(3_600_000).default(0),
  /** Redis for rate limits shared across instances (rediss://…). Empty = per-instance memory. */
  REDIS_URL: z.string().default(""),
});

export type Config = z.infer<typeof EnvSchema> & { allowedOrigins: string[]; isProd: boolean; adminEmails: string[] };

/**
 * Fill gaps from the hosting platform so a Vercel deployment needs no hand-typed URLs: the
 * production domain becomes PUBLIC_ORIGIN, the proxy is trusted, pools stay small, streams end
 * before the function time limit, and a Redis/KV URL from the Upstash integration is picked up.
 */
function platformDefaults(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.VERCEL !== "1") return env;
  const e = { ...env };
  if (!e.PUBLIC_ORIGIN && e.VERCEL_PROJECT_PRODUCTION_URL)
    e.PUBLIC_ORIGIN = `https://${e.VERCEL_PROJECT_PRODUCTION_URL}`;
  e.TRUST_PROXY ??= "true";
  e.DB_POOL_MAX ??= "3";
  e.STREAM_MAX_MS ??= "240000";
  e.REDIS_URL ??= e.KV_URL ?? e.UPSTASH_REDIS_URL ?? "";
  // Preview deployments get their own URLs; allow them alongside the production origin.
  const extra = [
    e.EXTRA_ORIGINS,
    e.VERCEL_URL && `https://${e.VERCEL_URL}`,
    e.VERCEL_BRANCH_URL && `https://${e.VERCEL_BRANCH_URL}`,
  ];
  e.EXTRA_ORIGINS = extra.filter(Boolean).join(",");
  return e;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(platformDefaults(env));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  const isProd = c.NODE_ENV === "production";
  if (isProd && !c.PUBLIC_ORIGIN.startsWith("https://")) {
    throw new Error("PUBLIC_ORIGIN must be https in production");
  }
  const allowedOrigins = [c.PUBLIC_ORIGIN, ...c.EXTRA_ORIGINS.split(",")]
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
  // In development, localhost and 127.0.0.1 are the same machine; browsers treat them as different
  // origins, so accept both spellings. Production keeps the exact list.
  if (!isProd) {
    for (const o of [...allowedOrigins]) {
      const twin = o.includes("//localhost")
        ? o.replace("//localhost", "//127.0.0.1")
        : o.replace("//127.0.0.1", "//localhost");
      if (!allowedOrigins.includes(twin)) allowedOrigins.push(twin);
    }
  }
  const adminEmails = c.ADMIN_EMAILS.split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  return { ...c, allowedOrigins, isProd, adminEmails };
}
