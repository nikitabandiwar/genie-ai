import type { IncomingMessage, ServerResponse } from "node:http";
import { createRuntime, type Runtime } from "./bootstrap.js";
import { loadConfig } from "./config.js";

/**
 * Serverless entry (Vercel Functions). The runtime is created once per instance and reused across
 * requests; the build step has already migrated and seeded the database.
 */
let runtime: Promise<Runtime> | null = null;

function getRuntime(): Promise<Runtime> {
  runtime ??= (async () => {
    const rt = await createRuntime(loadConfig(), { prepare: false });
    await rt.app.ready();
    return rt;
  })().catch((err: unknown) => {
    runtime = null; // let the next request retry a failed cold start
    throw err;
  });
  return runtime;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const { app } = await getRuntime();
    app.server.emit("request", req, res);
  } catch (err) {
    console.error("cold start failed", err);
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.setHeader("retry-after", "5");
    res.end(JSON.stringify({ error: { code: "UNAVAILABLE", message: "Starting up. Please try again in a moment." } }));
  }
}
