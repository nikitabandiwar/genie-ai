import { and, eq, sql, sum } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { genieUsage } from "../db/schema.js";

/**
 * Prices per million tokens in US dollars, used only to estimate spend for the guardrail.
 * Unknown models fall back to the most expensive row so estimates err on the safe side.
 */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};
const FALLBACK = PRICES["claude-fable-5-2"]!;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Providers used on their free tier: no money is spent, so only request counts are limited. */
const FREE_PROVIDERS = ["groq:", "gemini:"];

export function estimateCostMicros(model: string, u: TokenUsage): number {
  if (FREE_PROVIDERS.some((p) => model.startsWith(p))) return 0;
  const p = PRICES[model] ?? FALLBACK;
  const usd =
    (u.inputTokens * p.input +
      u.outputTokens * p.output +
      u.cacheReadTokens * p.cacheRead +
      u.cacheWriteTokens * p.cacheWrite) /
    1_000_000;
  return Math.ceil(usd * 1_000_000);
}

/** Calendar day in India Standard Time, e.g. "2026-12-27". */
export function istDay(now: Date): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

export type BudgetDecision =
  { allowed: true; usingGrace: boolean } | { allowed: false; reason: "disabled" | "user_daily" | "global_daily" };

/**
 * Daily spend and request guardrail for Genie. Only Genie's model calls are metered: browsing, cart,
 * checkout, placing a confirmed order and tracking never touch the model and are never limited.
 * When a customer has an order in progress, a grace allowance lets Genie finish it.
 */
export class GenieUsage {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly now: () => Date,
  ) {}

  async record(userId: string, model: string, u: TokenUsage, turns = 0): Promise<void> {
    const costMicros = estimateCostMicros(model, u);
    const day = istDay(this.now());
    await this.db
      .insert(genieUsage)
      .values({ userId, day, turns, modelCalls: 1, ...u, costMicros })
      .onConflictDoUpdate({
        target: [genieUsage.userId, genieUsage.day],
        set: {
          turns: sql`${genieUsage.turns} + ${turns}`,
          modelCalls: sql`${genieUsage.modelCalls} + 1`,
          inputTokens: sql`${genieUsage.inputTokens} + ${u.inputTokens}`,
          outputTokens: sql`${genieUsage.outputTokens} + ${u.outputTokens}`,
          cacheReadTokens: sql`${genieUsage.cacheReadTokens} + ${u.cacheReadTokens}`,
          cacheWriteTokens: sql`${genieUsage.cacheWriteTokens} + ${u.cacheWriteTokens}`,
          costMicros: sql`${genieUsage.costMicros} + ${costMicros}`,
        },
      });
  }

  async spentToday(
    userId: string,
  ): Promise<{ userUsd: number; globalUsd: number; userCalls: number; globalCalls: number }> {
    const day = istDay(this.now());
    const [mine] = await this.db
      .select({ c: genieUsage.costMicros, n: genieUsage.modelCalls })
      .from(genieUsage)
      .where(and(eq(genieUsage.userId, userId), eq(genieUsage.day, day)));
    const [all] = await this.db
      .select({ c: sum(genieUsage.costMicros), n: sum(genieUsage.modelCalls) })
      .from(genieUsage)
      .where(eq(genieUsage.day, day));
    return {
      userUsd: (mine?.c ?? 0) / 1_000_000,
      globalUsd: Number(all?.c ?? 0) / 1_000_000,
      userCalls: mine?.n ?? 0,
      globalCalls: Number(all?.n ?? 0),
    };
  }

  /** Decide before a model turn. `orderInProgress` unlocks the grace allowance. */
  async check(userId: string, orderInProgress: boolean): Promise<BudgetDecision> {
    const c = this.config;
    if (!c.GENIE_ENABLED) return { allowed: false, reason: "disabled" };
    const { userUsd, globalUsd, userCalls, globalCalls } = await this.spentToday(userId);
    // Money (paid providers) and request counts (free tiers) are limited side by side.
    const grace = orderInProgress ? c.GENIE_GRACE_USD : 0;
    const callGrace = orderInProgress ? c.GENIE_GRACE_MODEL_CALLS : 0;
    // The global caps get proportional headroom for in-progress orders too.
    const globalGrace = orderInProgress ? c.GENIE_GLOBAL_DAILY_BUDGET_USD * 0.2 : 0;
    const globalCallGrace = orderInProgress ? Math.ceil(c.GENIE_GLOBAL_DAILY_MODEL_CALLS * 0.2) : 0;
    if (
      globalUsd >= c.GENIE_GLOBAL_DAILY_BUDGET_USD + globalGrace ||
      globalCalls >= c.GENIE_GLOBAL_DAILY_MODEL_CALLS + globalCallGrace
    )
      return { allowed: false, reason: "global_daily" };
    if (userUsd >= c.GENIE_DAILY_BUDGET_USD + grace || userCalls >= c.GENIE_DAILY_MODEL_CALLS + callGrace)
      return { allowed: false, reason: "user_daily" };
    const usingGrace =
      userUsd >= c.GENIE_DAILY_BUDGET_USD ||
      globalUsd >= c.GENIE_GLOBAL_DAILY_BUDGET_USD ||
      userCalls >= c.GENIE_DAILY_MODEL_CALLS ||
      globalCalls >= c.GENIE_GLOBAL_DAILY_MODEL_CALLS;
    return { allowed: true, usingGrace };
  }
}
