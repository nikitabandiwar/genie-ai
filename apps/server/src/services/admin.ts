import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { auditLog, genieUsage, orders, restaurants, users } from "../db/schema.js";
import { istDay } from "./usage.js";

/** "asha@example.com" -> "a•••@example.com": the dashboard shows who, without full emails. */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const [name, domain] = email.split("@");
  if (!name || !domain) return "•••";
  return `${name[0]}•••@${domain}`;
}

const n = (v: unknown) => Number(v ?? 0);

/**
 * Read-only numbers for the owner's dashboard: business, Genie usage and cost, health and recent
 * activity. Evaluation and demo accounts are counted separately so they don't inflate real usage.
 */
export class Admin {
  private readonly startedAt = Date.now();
  /** The Genie model chain, set once the runtime has built it. */
  models: string[] = [];

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly now: () => Date = () => new Date(),
  ) {}

  isAdmin(email: string | null | undefined): boolean {
    return Boolean(email) && this.config.adminEmails.includes(email!.toLowerCase());
  }

  async overview() {
    const now = this.now();
    const dayAgo = new Date(now.getTime() - 24 * 3600_000);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000);
    const today = istDay(now);
    const total = sql<number>`coalesce(sum((${orders.price}->>'total')::int), 0)`;

    const t0 = Date.now();
    const [userRow] = await this.db
      .select({
        real: sql<number>`count(*) filter (where not ${users.isEval})`,
        eval: sql<number>`count(*) filter (where ${users.isEval})`,
        new24h: sql<number>`count(*) filter (where not ${users.isEval} and ${users.createdAt} >= ${dayAgo})`,
        new7d: sql<number>`count(*) filter (where not ${users.isEval} and ${users.createdAt} >= ${weekAgo})`,
      })
      .from(users);
    const dbMs = Date.now() - t0;

    const [orderRow] = await this.db
      .select({
        all: sql<number>`count(*)`,
        last24h: sql<number>`count(*) filter (where ${orders.placedAt} >= ${dayAgo})`,
        cancelled24h: sql<number>`count(*) filter (where ${orders.placedAt} >= ${dayAgo} and ${orders.cancelledAt} is not null)`,
        gmv24h: sql<number>`coalesce(sum((${orders.price}->>'total')::int) filter (where ${orders.placedAt} >= ${dayAgo} and ${orders.cancelledAt} is null), 0)`,
        gmvAll: sql<number>`coalesce(sum((${orders.price}->>'total')::int) filter (where ${orders.cancelledAt} is null), 0)`,
        discountAll: sql<number>`coalesce(sum((${orders.price}->>'discount')::int) filter (where ${orders.cancelledAt} is null), 0)`,
      })
      .from(orders);

    const byHour = await this.db
      .select({
        hour: sql<string>`to_char(date_trunc('hour', ${orders.placedAt}), 'YYYY-MM-DD"T"HH24')`,
        count: sql<number>`count(*)`,
      })
      .from(orders)
      .where(gte(orders.placedAt, dayAgo))
      .groupBy(sql`1`)
      .orderBy(sql`1`);

    const byCity = await this.db
      .select({ city: restaurants.city, orders: sql<number>`count(*)`, gmv: total })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(and(gte(orders.placedAt, weekAgo), isNull(orders.cancelledAt)))
      .groupBy(restaurants.city)
      .orderBy(desc(sql`2`));

    const topRestaurants = await this.db
      .select({ name: restaurants.name, city: restaurants.city, orders: sql<number>`count(*)`, gmv: total })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(and(gte(orders.placedAt, weekAgo), isNull(orders.cancelledAt)))
      .groupBy(restaurants.name, restaurants.city)
      .orderBy(desc(sql`3`))
      .limit(6);

    const [genieRow] = await this.db
      .select({
        turns: sql<number>`coalesce(sum(${genieUsage.turns}), 0)`,
        modelCalls: sql<number>`coalesce(sum(${genieUsage.modelCalls}), 0)`,
        tokens: sql<number>`coalesce(sum(${genieUsage.inputTokens} + ${genieUsage.outputTokens}), 0)`,
        costMicros: sql<number>`coalesce(sum(${genieUsage.costMicros}), 0)`,
        people: sql<number>`count(distinct ${genieUsage.userId})`,
      })
      .from(genieUsage)
      .where(eq(genieUsage.day, today));

    const topGenieUsers = await this.db
      .select({
        name: users.name,
        email: users.email,
        isEval: users.isEval,
        turns: genieUsage.turns,
        modelCalls: genieUsage.modelCalls,
        tokens: sql<number>`${genieUsage.inputTokens} + ${genieUsage.outputTokens}`,
        costMicros: genieUsage.costMicros,
      })
      .from(genieUsage)
      .innerJoin(users, eq(genieUsage.userId, users.id))
      .where(eq(genieUsage.day, today))
      .orderBy(desc(genieUsage.modelCalls))
      .limit(8);

    const recentOrders = await this.db
      .select({
        id: orders.id,
        placedAt: orders.placedAt,
        cancelledAt: orders.cancelledAt,
        total: sql<number>`(${orders.price}->>'total')::int`,
        restaurant: restaurants.name,
        city: restaurants.city,
        customer: users.name,
        email: users.email,
        isEval: users.isEval,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .innerJoin(users, eq(orders.userId, users.id))
      .orderBy(desc(orders.placedAt))
      .limit(12);

    const activity = await this.db
      .select({ at: auditLog.at, action: auditLog.action, name: users.name, email: users.email })
      .from(auditLog)
      .leftJoin(users, eq(auditLog.userId, users.id))
      .orderBy(desc(auditLog.at))
      .limit(15);

    const mem = process.memoryUsage();
    const last24 = n(orderRow?.last24h) - n(orderRow?.cancelled24h);
    return {
      generatedAt: now.toISOString(),
      users: {
        total: n(userRow?.real),
        new24h: n(userRow?.new24h),
        new7d: n(userRow?.new7d),
        evalAndDemo: n(userRow?.eval),
      },
      orders: {
        total: n(orderRow?.all),
        last24h: n(orderRow?.last24h),
        cancelled24h: n(orderRow?.cancelled24h),
        gmv24h: n(orderRow?.gmv24h),
        gmvAll: n(orderRow?.gmvAll),
        discountsAll: n(orderRow?.discountAll),
        avgOrderValue24h: last24 > 0 ? Math.round(n(orderRow?.gmv24h) / last24) : 0,
        byHour: byHour.map((r) => ({ hour: r.hour, count: n(r.count) })),
        byCity: byCity.map((r) => ({ city: r.city, orders: n(r.orders), gmv: n(r.gmv) })),
        topRestaurants: topRestaurants.map((r) => ({ ...r, orders: n(r.orders), gmv: n(r.gmv) })),
      },
      genie: {
        day: today,
        turns: n(genieRow?.turns),
        modelCalls: n(genieRow?.modelCalls),
        modelCallCap: this.config.GENIE_GLOBAL_DAILY_MODEL_CALLS,
        tokens: n(genieRow?.tokens),
        costUsd: n(genieRow?.costMicros) / 1_000_000,
        people: n(genieRow?.people),
        models: this.models,
        topUsers: topGenieUsers.map((u) => ({
          name: u.name,
          email: maskEmail(u.email),
          kind: u.isEval ? "eval/demo" : "customer",
          turns: u.turns,
          modelCalls: u.modelCalls,
          tokens: n(u.tokens),
          costUsd: n(u.costMicros) / 1_000_000,
        })),
      },
      health: {
        status: "ok" as const,
        dbLatencyMs: dbMs,
        uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
        memoryMb: Math.round(mem.rss / 1_048_576),
        node: process.version,
        region: process.env.VERCEL_REGION ?? null,
      },
      recentOrders: recentOrders.map((o) => ({
        id: o.id,
        placedAt: o.placedAt.toISOString(),
        cancelled: Boolean(o.cancelledAt),
        total: n(o.total),
        restaurant: o.restaurant,
        city: o.city,
        customer: o.customer,
        email: maskEmail(o.email),
        kind: o.isEval ? "eval/demo" : "customer",
      })),
      activity: activity.map((a) => ({
        at: a.at.toISOString(),
        action: a.action,
        who: a.name ?? "system",
        email: maskEmail(a.email ?? null),
      })),
    };
  }
}

export type AdminOverview = Awaited<ReturnType<Admin["overview"]>>;
