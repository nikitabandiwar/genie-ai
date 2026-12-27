import { createRuntime } from "./bootstrap.js";
import { loadConfig } from "./config.js";

/** Long-running server (local development, Docker). Serverless entry: serverless.ts. */
async function main() {
  const config = loadConfig();
  const { app, services, handle } = await createRuntime(config);

  // Housekeeping: drop expired eval users and sessions every hour.
  const housekeeping = setInterval(() => {
    void services.users.purgeExpiredEvalUsers().catch((err) => app.log.error({ err }, "eval purge failed"));
    void services.users.purgeExpiredSessions().catch((err) => app.log.error({ err }, "session purge failed"));
    void services.oauth.purgeExpired().catch((err) => app.log.error({ err }, "oauth purge failed"));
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

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
