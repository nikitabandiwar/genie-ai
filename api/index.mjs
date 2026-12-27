// Vercel Functions entry: every /api, /mcp, /.well-known and /healthz request lands here and is
// served by the same Fastify app the long-running server uses (see apps/server/src/serverless.ts).
// The bundle is built by `pnpm --filter @twiggy/server build` during the Vercel build.
export { default } from "../apps/server/dist/serverless.js";
