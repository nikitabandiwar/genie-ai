import { EventEmitter } from "node:events";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { Admin } from "./admin.js";
import { Catalog } from "./catalog.js";
import { Nudges } from "./nudges.js";
import { Commerce } from "./commerce.js";
import { OAuth } from "./oauth.js";
import { GenieUsage } from "./usage.js";
import { Users } from "./users.js";

/** In-process notifications (single instance). Swap for Postgres LISTEN/NOTIFY when scaling out. */
export class AppEvents extends EventEmitter {
  orderChanged(userId: string, orderId: string): void {
    this.emit(`order:${userId}`, orderId);
  }
}

export interface Services {
  db: Db;
  config: Config;
  catalog: Catalog;
  users: Users;
  commerce: Commerce;
  events: AppEvents;
  usage: GenieUsage;
  oauth: OAuth;
  admin: Admin;
  nudges: Nudges;
  now: () => Date;
}

export async function createServices(db: Db, config: Config, now: () => Date = () => new Date()): Promise<Services> {
  const catalog = new Catalog({ enforceOpenHours: config.ENFORCE_OPEN_HOURS, now });
  await catalog.load(db);
  const users = new Users(db, now);
  const commerce = new Commerce(db, catalog, users, { simSpeed: config.SIM_SPEED, now });
  const events = new AppEvents();
  events.setMaxListeners(1000);
  const usage = new GenieUsage(db, config, now);
  const oauth = new OAuth(db, users, `${config.PUBLIC_ORIGIN.replace(/\/$/, "")}/mcp`, now);
  const admin = new Admin(db, config, now);
  const nudges = new Nudges(db, now);
  return { db, config, catalog, users, commerce, events, usage, oauth, admin, nudges, now };
}
