import { loadConfig } from "./config.js";
import { openDatabase } from "./db/client.js";
import { seedCatalogue } from "./db/seed.js";

/**
 * Build-time step for serverless deployments: apply migrations and load the catalogue, so
 * functions start without either. Safe to run repeatedly.
 */
const config = loadConfig();
if (!config.DATABASE_URL)
  console.log(`prepare: DATABASE_URL is not set; preparing the embedded database in ${config.DATA_DIR}.`);
const handle = await openDatabase({ url: config.DATABASE_URL, dataDir: config.DATA_DIR, poolMax: 2 });
const seeded = await seedCatalogue(handle.db);
console.log(`prepare: migrations applied; ${seeded.restaurants} restaurants, ${seeded.dishes} dishes loaded.`);
await handle.close();
