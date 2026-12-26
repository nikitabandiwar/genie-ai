import { AnthropicLlm } from "./agent/llm.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { seedCatalogue } from "./db/seed.js";
import { buildApp } from "./http/app.js";
import { createServices } from "./services/index.js";

async function main() {
  const config = loadConfig();
  const handle = await openDatabase({ url: config.DATABASE_URL, dataDir: config.DATA_DIR });
  const seeded = await seedCatalogue(handle.db);
  const services = await createServices(handle.db, config);
  const llm = config.ANTHROPIC_API_KEY
    ? new AnthropicLlm(config.ANTHROPIC_API_KEY, config.GENIE_MODEL, {
        effort: config.GENIE_EFFORT,
        maxTokens: config.GENIE_MAX_TOKENS,
      })
    : null;
  const app = await buildApp(services, { llm });
  app.log.info({ db: handle.kind, ...seeded, flagged: seeded.flagged.length, genie: Boolean(llm) }, "catalogue ready");
  if (!llm) app.log.warn("ANTHROPIC_API_KEY is not set: the store, API and MCP server work; Genie chat is disabled.");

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
