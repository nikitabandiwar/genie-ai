import { AnthropicLlm, type LlmClient } from "./agent/llm.js";
import { FallbackLlm, OpenAiCompatLlm } from "./agent/openai-compat.js";
import type { Config } from "./config.js";
import { openDatabase, type DbHandle } from "./db/client.js";
import { seedCatalogue } from "./db/seed.js";
import { buildApp } from "./http/app.js";
import { createServices, type Services } from "./services/index.js";

const list = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Genie's models in the configured order, skipping providers that have no key. */
export function buildModelChain(config: Config): LlmClient[] {
  const out: LlmClient[] = [];
  const compat = (provider: string, baseUrl: string, apiKey: string, models: string) => {
    for (const model of list(models))
      out.push(
        new OpenAiCompatLlm({
          provider,
          baseUrl,
          apiKey,
          model,
          maxTokens: config.GENIE_MAX_TOKENS,
          timeoutMs: 30_000,
        }),
      );
  };
  for (const name of list(config.GENIE_PROVIDERS.toLowerCase())) {
    if (name === "groq" && config.GROQ_API_KEY)
      compat("groq", "https://api.groq.com/openai/v1", config.GROQ_API_KEY, config.GROQ_MODELS);
    else if (name === "gemini" && config.GEMINI_API_KEY)
      compat(
        "gemini",
        "https://generativelanguage.googleapis.com/v1beta/openai",
        config.GEMINI_API_KEY,
        config.GEMINI_MODELS,
      );
    else if (name === "anthropic" && config.ANTHROPIC_API_KEY)
      out.push(
        new AnthropicLlm(config.ANTHROPIC_API_KEY, config.GENIE_MODEL, {
          effort: config.GENIE_EFFORT,
          maxTokens: config.GENIE_MAX_TOKENS,
        }),
      );
  }
  return out;
}

export interface Runtime {
  app: Awaited<ReturnType<typeof buildApp>>;
  services: Services;
  handle: DbHandle;
  models: string[];
}

/**
 * Everything the server needs, wired once. The long-running server migrates and seeds on start;
 * a serverless runtime passes `prepare: false` because the build step already did both, which
 * keeps cold starts short.
 */
export async function createRuntime(config: Config, opts: { prepare?: boolean } = {}): Promise<Runtime> {
  const prepare = opts.prepare ?? true;
  const handle = await openDatabase({
    url: config.DATABASE_URL,
    dataDir: config.DATA_DIR,
    migrate: prepare,
    poolMax: config.DB_POOL_MAX,
  });
  const seeded = prepare ? await seedCatalogue(handle.db) : null;
  const services = await createServices(handle.db, config);
  const clients = buildModelChain(config);
  // FallbackLlm logs through a sink set once the app (and its logger) exists.
  let logSink: (fields: Record<string, unknown>, msg: string) => void = () => {};
  const llm = clients.length ? new FallbackLlm(clients, (f, m) => logSink(f, m)) : null;
  const app = await buildApp(services, { llm });
  logSink = (f, m) => app.log.warn(f, m);
  const models = clients.map((c) => c.model);
  services.admin.models = models;
  app.log.info(
    { db: handle.kind, ...(seeded ? { ...seeded, flagged: seeded.flagged.length } : {}), genie: models },
    "runtime ready",
  );
  if (!llm) app.log.warn("No model API key is set: the store, API and MCP server work; Genie chat is disabled.");
  return { app, services, handle, models };
}
