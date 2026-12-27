import { AnthropicLlm, type LlmClient } from "./agent/llm.js";
import { FallbackLlm, OpenAiCompatLlm } from "./agent/openai-compat.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { seedCatalogue } from "./db/seed.js";
import { buildApp } from "./http/app.js";
import { createServices } from "./services/index.js";

/** Genie's models in the configured order, skipping providers that have no key. */
function buildModelChain(config: ReturnType<typeof loadConfig>): LlmClient[] {
  const out: LlmClient[] = [];
  for (const name of config.GENIE_PROVIDERS.split(",").map((s) => s.trim().toLowerCase())) {
    if (name === "groq" && config.GROQ_API_KEY)
      out.push(
        new OpenAiCompatLlm({
          provider: "groq",
          baseUrl: "https://api.groq.com/openai/v1",
          apiKey: config.GROQ_API_KEY,
          model: config.GROQ_MODEL,
          maxTokens: config.GENIE_MAX_TOKENS,
        }),
      );
    else if (name === "gemini" && config.GEMINI_API_KEY)
      out.push(
        new OpenAiCompatLlm({
          provider: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          apiKey: config.GEMINI_API_KEY,
          model: config.GEMINI_MODEL,
          maxTokens: config.GENIE_MAX_TOKENS,
        }),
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

async function main() {
  const config = loadConfig();
  const handle = await openDatabase({ url: config.DATABASE_URL, dataDir: config.DATA_DIR });
  const seeded = await seedCatalogue(handle.db);
  const services = await createServices(handle.db, config);
  const clients = buildModelChain(config);
  // FallbackLlm logs through a sink set once the app (and its logger) exists.
  let logSink: (fields: Record<string, unknown>, msg: string) => void = () => {};
  const llm = clients.length ? new FallbackLlm(clients, (f, m) => logSink(f, m)) : null;
  const app = await buildApp(services, { llm });
  logSink = (f, m) => app.log.warn(f, m);
  app.log.info(
    { db: handle.kind, ...seeded, flagged: seeded.flagged.length, genie: clients.map((c) => c.model) },
    "catalogue ready",
  );
  if (!llm) app.log.warn("No model API key is set: the store, API and MCP server work; Genie chat is disabled.");

  // Housekeeping: drop expired eval users and sessions every hour.
  const housekeeping = setInterval(() => {
    void services.users.purgeExpiredEvalUsers().catch((err) => app.log.error({ err }, "eval purge failed"));
    void services.users.purgeExpiredSessions().catch((err) => app.log.error({ err }, "session purge failed"));
  }, 3600_000);
  housekeeping.unref();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    clearInterval(housekeeping);
    await app.close();
    await handle.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
