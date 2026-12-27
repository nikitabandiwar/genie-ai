import { and, desc, eq, sql } from "drizzle-orm";
import type { Cart, CartLine, Order, OrderPreview } from "@twiggy/contracts";
import type { Db } from "../db/client.js";
import { cartItems, carts, confirmations, orders } from "../db/schema.js";
import { assessDish } from "../domain/diet.js";
import { AppError } from "../domain/errors.js";
import { etaMinutes, travelMinutes } from "../domain/geo.js";
import { deriveStatus, isCancellable, milestones } from "../domain/orders.js";
import { HIGH_VALUE_THRESHOLD, priceCart, WELCOME_OFFER } from "../domain/pricing.js";
import { orderId, randomId, sha256 } from "../lib/crypto.js";
import type { Catalog } from "./catalog.js";
import type { UserContext, Users } from "./users.js";

export const CONFIRMATION_TTL_MS = 5 * 60_000;
const MAX_QTY = 20;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type OrderRow = typeof orders.$inferSelect;

export interface CommerceOptions {
  simSpeed: number;
  now: () => Date;
}

/**
 * Carts, previews, orders. Every method takes the caller's UserContext and scopes every query by
 * its userId, so one user can never read or change another's cart or orders (no IDOR).
 * Every safety rule is re-checked at each step: the caller (a person, a model, an MCP client) is
 * never trusted to have checked first.
 */
export class Commerce {
  constructor(
    private readonly db: Db,
    private readonly catalog: Catalog,
    private readonly users: Users,
    private readonly opts: CommerceOptions,
  ) {}

  // ---- cart --------------------------------------------------------------------------------
  private async cartRow(tx: Db | Tx, userId: string, lock = false) {
    await tx.insert(carts).values({ userId }).onConflictDoNothing();
    const q = tx.select().from(carts).where(eq(carts.userId, userId));
    const [row] = lock ? await q.for("update") : await q;
    return row!;
  }

  private async isFirstOrder(tx: Db | Tx, userId: string): Promise<boolean> {
    const [row] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.userId, userId)).limit(1);
    return !row;
  }

  private async buildCart(tx: Db | Tx, ctx: UserContext): Promise<Cart> {
    const row = await this.cartRow(tx, ctx.userId);
    const items = await tx.select().from(cartItems).where(eq(cartItems.userId, ctx.userId)).orderBy(cartItems.addedAt);
    const r = row.restaurantId ? this.catalog.restaurant(row.restaurantId) : undefined;
    const lines: CartLine[] = [];
    const prep: number[] = [];
    for (const it of items) {
      const d = this.catalog.dish(it.dishId);
      if (!d) continue;
      prep.push(d.prepMinutes);
      lines.push({
        dishId: d.id,
        name: d.name,
        vegType: d.vegType as CartLine["vegType"],
        price: d.price,
        quantity: it.quantity,
        lineTotal: d.price * it.quantity,
      });
    }
    const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
    const offers = [r ? this.catalog.offerFor(r) : null];
    if (lines.length && (await this.isFirstOrder(tx, ctx.userId))) offers.push(WELCOME_OFFER);
    return {
      restaurant: r && lines.length ? { id: r.id, name: r.name, isOpen: this.catalog.isOpen(r) } : null,
      lines,
      price: priceCart(subtotal, offers),
      etaMinutes: r && lines.length ? etaMinutes(prep, { lat: r.lat, lng: r.lng }, ctx.location) : null,
      version: row.version,
      itemCount: lines.reduce((s, l) => s + l.quantity, 0),
    };
  }

  async getCart(ctx: UserContext): Promise<Cart> {
    return this.buildCart(this.db, ctx);
  }

  /** Throws a typed error when this user must not order this dish. */
  private assertOrderable(ctx: UserContext, dishId: string) {
    const d = this.catalog.dish(dishId);
    if (!d) throw new AppError("NOT_FOUND", `Dish ${dishId} not found`);
    const r = this.catalog.restaurant(d.restaurantId)!;
    if (r.city !== ctx.city) {
      throw new AppError("FORBIDDEN", `${r.name} does not deliver to ${ctx.city}`);
    }
    if (!this.catalog.isOpen(r)) {
      throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and is not taking orders`);
    }
    const v = assessDish(ctx.diet, ctx.allergens, d);
    if (v.conflicts.length) {
      throw new AppError("ALLERGEN_CONFLICT", `${d.name} (${d.id}) ${v.reason}, which is on your allergy list`, {
        dish_id: d.id,
        allergens: v.conflicts,
      });
    }
    if (!v.dietOk) {
      throw new AppError("DIET_CONFLICT", `${d.name} (${d.id}) does not fit your ${ctx.diet} diet: ${v.reason}`, {
        dish_id: d.id,
      });
    }
    return { d, r };
  }

  async addToCart(ctx: UserContext, dishId: string, quantity: number, opts: { replace?: boolean } = {}): Promise<Cart> {
    const { d, r } = this.assertOrderable(ctx, dishId);
    await this.db.transaction(async (tx) => {
      const cart = await this.cartRow(tx, ctx.userId, true);
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(cartItems)
        .where(eq(cartItems.userId, ctx.userId));
      if (n > 0 && cart.restaurantId && cart.restaurantId !== r.id) {
        if (!opts.replace) {
          const current = this.catalog.restaurant(cart.restaurantId);
          throw new AppError(
            "CART_RESTAURANT_CONFLICT",
            `Your cart has items from ${current?.name ?? cart.restaurantId}. A cart can hold one restaurant; ask before replacing it.`,
            { cart_restaurant_id: cart.restaurantId },
          );
        }
        await tx.delete(cartItems).where(eq(cartItems.userId, ctx.userId));
      }
      const [existing] = await tx
        .select()
        .from(cartItems)
        .where(and(eq(cartItems.userId, ctx.userId), eq(cartItems.dishId, d.id)));
      const qty = Math.min(MAX_QTY, (existing?.quantity ?? 0) + quantity);
      if (existing) {
        await tx
          .update(cartItems)
          .set({ quantity: qty })
          .where(and(eq(cartItems.userId, ctx.userId), eq(cartItems.dishId, d.id)));
      } else {
        await tx.insert(cartItems).values({ userId: ctx.userId, dishId: d.id, quantity: qty });
      }
      await tx
        .update(carts)
        .set({ restaurantId: r.id, version: sql`${carts.version} + 1`, updatedAt: this.opts.now() })
        .where(eq(carts.userId, ctx.userId));
    });
    return this.getCart(ctx);
  }

  async updateCartItem(ctx: UserContext, dishId: string, quantity: number): Promise<Cart> {
    await this.db.transaction(async (tx) => {
      await this.cartRow(tx, ctx.userId, true);
      const where = and(eq(cartItems.userId, ctx.userId), eq(cartItems.dishId, dishId));
      const [existing] = await tx.select().from(cartItems).where(where);
      if (!existing) throw new AppError("NOT_FOUND", `${dishId} is not in your cart`);
      if (quantity <= 0) await tx.delete(cartItems).where(where);
      else
        await tx
          .update(cartItems)
          .set({ quantity: Math.min(MAX_QTY, quantity) })
          .where(where);
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(cartItems)
        .where(eq(cartItems.userId, ctx.userId));
      await tx
        .update(carts)
        .set({
          version: sql`${carts.version} + 1`,
          updatedAt: this.opts.now(),
          ...(n === 0 ? { restaurantId: null } : {}),
        })
        .where(eq(carts.userId, ctx.userId));
    });
    return this.getCart(ctx);
  }

  async clearCart(ctx: UserContext): Promise<Cart> {
    await this.db.transaction(async (tx) => {
      await this.cartRow(tx, ctx.userId, true);
      await tx.delete(cartItems).where(eq(cartItems.userId, ctx.userId));
      await tx
        .update(carts)
        .set({ restaurantId: null, version: sql`${carts.version} + 1`, updatedAt: this.opts.now() })
        .where(eq(carts.userId, ctx.userId));
    });
    return this.getCart(ctx);
  }

  // ---- preview and confirmation --------------------------------------------------------------
  /** Re-runs every rule on the whole cart. Used at preview and again, inside the lock, at placement. */
  private validateCart(ctx: UserContext, cart: Cart) {
    if (!cart.lines.length || !cart.restaurant) throw new AppError("CART_EMPTY", "Your cart is empty");
    const r = this.catalog.restaurant(cart.restaurant.id)!;
    if (!this.catalog.isOpen(r))
      throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and is not taking orders`);
    for (const l of cart.lines) this.assertOrderable(ctx, l.dishId);
  }

  async preview(ctx: UserContext, opts: { acknowledgeHighValue?: boolean } = {}): Promise<OrderPreview> {
    const cart = await this.getCart(ctx);
    this.validateCart(ctx, cart);
    const requiresHighValueAck = cart.price.total > HIGH_VALUE_THRESHOLD;
    const highValueAcknowledged = requiresHighValueAck && opts.acknowledgeHighValue === true;
    const warnings: string[] = [];
    if (ctx.budget !== null && cart.price.total > ctx.budget) {
      warnings.push(`Total ₹${cart.price.total} is above your usual budget of ₹${ctx.budget}.`);
    }
    if (requiresHighValueAck && !highValueAcknowledged) {
      warnings.push(
        `Total ₹${cart.price.total} is above ₹${HIGH_VALUE_THRESHOLD}. Please confirm this amount separately.`,
      );
    }
    if (ctx.usingCityCentre) warnings.push(`No delivery location saved; the ETA assumes ${ctx.city} city centre.`);

    const confirmationId = randomId("cnf_");
    const expiresAt = new Date(this.opts.now().getTime() + CONFIRMATION_TTL_MS);
    await this.db.insert(confirmations).values({
      idHash: sha256(confirmationId),
      userId: ctx.userId,
      cartVersion: cart.version,
      restaurantId: cart.restaurant!.id,
      total: cart.price.total,
      deliverTo: ctx.deliverTo,
      highValueAck: highValueAcknowledged,
      expiresAt,
    });
    return {
      confirmationId,
      expiresAt: expiresAt.toISOString(),
      cart,
      deliverTo: ctx.deliverTo,
      requiresHighValueAck,
      highValueAcknowledged,
      warnings,
    };
  }

  /**
   * Places the order for a confirmation id, atomically. The id must belong to this user, be
   * unused and unexpired, and match the cart exactly as it was previewed (version, restaurant,
   * total, address). All policy checks run again inside the transaction.
   */
  async placeOrder(ctx: UserContext, confirmationId: string, idempotencyKey?: string): Promise<Order> {
    const placed = await this.db.transaction(async (tx) => {
      if (idempotencyKey) {
        const [prior] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.userId, ctx.userId), eq(orders.idempotencyKey, idempotencyKey)));
        if (prior) return prior;
      }
      const [conf] = await tx
        .select()
        .from(confirmations)
        .where(eq(confirmations.idHash, sha256(confirmationId)))
        .for("update");
      if (!conf || conf.userId !== ctx.userId) {
        throw new AppError("CONFIRMATION_INVALID", "That confirmation id is not valid. Preview the order again.");
      }
      if (conf.usedAt) throw new AppError("CONFIRMATION_USED", "That confirmation id has already been used.");
      if (conf.expiresAt <= this.opts.now()) {
        throw new AppError("CONFIRMATION_EXPIRED", "That confirmation id has expired. Preview the order again.");
      }
      const cartRow = await this.cartRow(tx, ctx.userId, true);
      const cart = await this.buildCart(tx, ctx);
      if (cartRow.version !== conf.cartVersion || cart.restaurant?.id !== conf.restaurantId) {
        throw new AppError("CONFIRMATION_STALE", "Your cart changed after the preview. Preview the order again.");
      }
      if (cart.price.total !== conf.total || ctx.deliverTo !== conf.deliverTo) {
        throw new AppError("CONFIRMATION_STALE", "The price or address changed after the preview. Preview again.");
      }
      this.validateCart(ctx, cart);
      if (cart.price.total > HIGH_VALUE_THRESHOLD && !conf.highValueAck) {
        throw new AppError(
          "HIGH_VALUE_ACK_REQUIRED",
          `This order is ₹${cart.price.total}, above ₹${HIGH_VALUE_THRESHOLD}. The customer must confirm the amount separately, then preview again with acknowledge_high_value.`,
          { total: cart.price.total },
        );
      }
      const r = this.catalog.restaurant(conf.restaurantId)!;
      const prep = Math.max(...cart.lines.map((l) => this.catalog.dish(l.dishId)!.prepMinutes));
      const [row] = await tx
        .insert(orders)
        .values({
          id: orderId(),
          userId: ctx.userId,
          restaurantId: r.id,
          lines: cart.lines,
          price: cart.price,
          deliverTo: conf.deliverTo,
          deliverLat: ctx.location.lat,
          deliverLng: ctx.location.lng,
          prepMinutes: prep,
          travelMinutes: travelMinutes({ lat: r.lat, lng: r.lng }, ctx.location),
          simSpeed: this.opts.simSpeed,
          idempotencyKey: idempotencyKey ?? null,
          placedAt: this.opts.now(),
        })
        .returning();
      await tx.update(confirmations).set({ usedAt: this.opts.now() }).where(eq(confirmations.idHash, conf.idHash));
      await tx.delete(cartItems).where(eq(cartItems.userId, ctx.userId));
      await tx
        .update(carts)
        .set({ restaurantId: null, version: sql`${carts.version} + 1`, updatedAt: this.opts.now() })
        .where(eq(carts.userId, ctx.userId));
      return row!;
    });
    await this.users.audit(ctx.userId, "order.place", { orderId: placed.id, total: placed.price.total });
    return this.toOrder(placed);
  }

  // ---- orders ----------------------------------------------------------------------------------
  toOrder(o: OrderRow): Order {
    const now = this.opts.now();
    const st = deriveStatus(
      { placedAt: o.placedAt, prepMinutes: o.prepMinutes, travelMinutes: o.travelMinutes },
      o.simSpeed,
      now,
      o.cancelledAt,
    );
    const r = this.catalog.restaurant(o.restaurantId);
    const pickupAt = milestones(o, o.simSpeed).find((m) => m.status === "OUT_FOR_DELIVERY")!.at;
    const etaAt = new Date(o.placedAt.getTime() + (o.prepMinutes + o.travelMinutes) * 60_000);
    // Remaining time scales with simulated progress so the countdown and the status agree.
    const total = st.deliveredAt.getTime() - o.placedAt.getTime();
    const left = Math.max(0, st.deliveredAt.getTime() - now.getTime());
    const remaining =
      st.status === "DELIVERED" || st.status === "CANCELLED"
        ? 0
        : Math.ceil(((o.prepMinutes + o.travelMinutes) * left) / Math.max(1, total));
    return {
      id: o.id,
      restaurant: { id: o.restaurantId, name: r?.name ?? o.restaurantId },
      lines: o.lines,
      price: o.price,
      status: st.status,
      timeline: st.timeline,
      placedAt: o.placedAt.toISOString(),
      etaAt: etaAt.toISOString(),
      etaMinutesRemaining: remaining,
      deliverTo: o.deliverTo,
      cancellable: isCancellable(st.status),
      route: r
        ? {
            from: { lat: r.lat, lng: r.lng },
            to: o.deliverLat !== null && o.deliverLng !== null ? { lat: o.deliverLat, lng: o.deliverLng } : null,
            pickupAt: pickupAt.toISOString(),
            arriveAt: st.deliveredAt.toISOString(),
          }
        : null,
    };
  }

  /** When the order's status will next change (for push updates), or null if final. */
  nextChange(o: OrderRow): Date | null {
    return deriveStatus(
      { placedAt: o.placedAt, prepMinutes: o.prepMinutes, travelMinutes: o.travelMinutes },
      o.simSpeed,
      this.opts.now(),
      o.cancelledAt,
    ).next;
  }

  async orderRow(ctx: UserContext, id: string): Promise<OrderRow> {
    const [o] = await this.db
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.userId, ctx.userId)));
    // Another user's order id looks exactly like a missing one.
    if (!o) throw new AppError("NOT_FOUND", `Order ${id} not found`);
    return o;
  }

  async track(ctx: UserContext, id: string): Promise<Order> {
    return this.toOrder(await this.orderRow(ctx, id));
  }

  async listOrders(ctx: UserContext, limit = 20): Promise<Order[]> {
    const rows = await this.db
      .select()
      .from(orders)
      .where(eq(orders.userId, ctx.userId))
      .orderBy(desc(orders.placedAt))
      .limit(limit);
    return rows.map((o) => this.toOrder(o));
  }

  async cancel(ctx: UserContext, id: string, reason?: string): Promise<Order> {
    const updated = await this.db.transaction(async (tx) => {
      const [o] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, id), eq(orders.userId, ctx.userId)))
        .for("update");
      if (!o) throw new AppError("NOT_FOUND", `Order ${id} not found`);
      const current = this.toOrder(o);
      if (!current.cancellable) {
        throw new AppError(
          "NOT_CANCELLABLE",
          `Order ${id} is ${current.status.replace(/_/g, " ").toLowerCase()} and can no longer be cancelled`,
          { status: current.status },
        );
      }
      const [row] = await tx
        .update(orders)
        .set({ cancelledAt: this.opts.now(), cancelReason: reason ?? null })
        .where(eq(orders.id, o.id))
        .returning();
      return row!;
    });
    await this.users.audit(ctx.userId, "order.cancel", { orderId: id });
    return this.toOrder(updated);
  }

  /**
   * "Your usual": the restaurant and dishes this user orders most, if still open and still safe
   * for their current profile.
   */
  async usual(ctx: UserContext) {
    const rows = await this.db
      .select({ restaurantId: orders.restaurantId, lines: orders.lines, cancelledAt: orders.cancelledAt })
      .from(orders)
      .where(eq(orders.userId, ctx.userId))
      .orderBy(desc(orders.placedAt))
      .limit(50);
    const byRestaurant = new Map<string, { count: number; dishes: Map<string, number> }>();
    for (const o of rows) {
      if (o.cancelledAt) continue;
      const e = byRestaurant.get(o.restaurantId) ?? { count: 0, dishes: new Map() };
      e.count += 1;
      for (const l of o.lines) e.dishes.set(l.dishId, (e.dishes.get(l.dishId) ?? 0) + l.quantity);
      byRestaurant.set(o.restaurantId, e);
    }
    const top = [...byRestaurant.entries()].sort((a, b) => b[1].count - a[1].count)[0];
    if (!top) return null;
    const r = this.catalog.restaurant(top[0]);
    if (!r) return null;
    const dishes = [...top[1].dishes.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, qty]) => ({ dish: this.catalog.dish(id), qty }))
      .filter((x) => x.dish && assessDish(ctx.diet, ctx.allergens, x.dish).safe)
      .slice(0, 3)
      .map((x) => ({ ...this.catalog.toDish(x.dish!, ctx), usualQuantity: x.qty }));
    return {
      restaurant: this.catalog.summarise(r, ctx, dishes.length),
      orders: top[1].count,
      dishes,
    };
  }
}
