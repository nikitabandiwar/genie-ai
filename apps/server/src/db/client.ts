import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.js";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  kind: "postgres" | "pglite";
  close(): Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
/** Migrations ship next to the bundle in production and live in apps/server/drizzle in dev. */
export function migrationsFolder(): string {
  const candidates = [path.resolve(here, "drizzle"), path.resolve(here, "../../drizzle")];
  return candidates.find((p) => existsSync(path.join(p, "meta", "_journal.json"))) ?? candidates[1]!;
}

/**
 * Production uses real PostgreSQL (DATABASE_URL). Local development and tests use PGlite,
 * which is Postgres compiled to WebAssembly: same SQL, same migrations, no Docker needed.
 * `dataDir: "memory://"` gives each test an isolated, throwaway database.
 */
export async function openDatabase(opts: {
  url: string;
  dataDir: string;
  /** Apply pending migrations on open. Serverless runtimes skip this: the build step migrates. */
  migrate?: boolean;
  poolMax?: number;
}): Promise<DbHandle> {
  const runMigrations = opts.migrate ?? true;
  if (opts.url) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new Pool({ connectionString: opts.url, max: opts.poolMax ?? 10, idleTimeoutMillis: 10_000 });
    const db = drizzle(pool, { schema });
    if (runMigrations) await migrate(db, { migrationsFolder: migrationsFolder() });
    return { db: db as unknown as Db, kind: "postgres", close: () => pool.end() };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  if (opts.dataDir !== "memory://") mkdirSync(opts.dataDir, { recursive: true });
  const client = new PGlite(opts.dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: migrationsFolder() });
  return { db: db as unknown as Db, kind: "pglite", close: () => client.close() };
}
