import type { Allergen, City, Diet, Dish, Menu, Offer, RestaurantSummary, SearchQuery } from "@twiggy/contracts";
import { HEALTHY_MIN, healthScore } from "@twiggy/contracts";
import type { Db } from "../db/client.js";
import { dishes as dishesT, restaurants as restaurantsT } from "../db/schema.js";
import { assessDish } from "../domain/diet.js";
import { etaMinutes, haversineKm, ROAD_FACTOR, type Point } from "../domain/geo.js";
import { costForTwo, restaurantOffer } from "../domain/pricing.js";
import { sanitiseUntrusted } from "../domain/untrusted.js";
import { AppError } from "../domain/errors.js";

export type RestaurantRow = typeof restaurantsT.$inferSelect;
export type DishRow = typeof dishesT.$inferSelect;

/** Who is asking: every list is filtered and annotated for this person's diet and allergens. */
export interface Viewer {
  diet: Diet;
  allergens: Allergen[];
  city: City;
  location: Point;
}

/** "HH:MM-HH:MM" in IST, windows may cross midnight (18:00-02:00). */
export function isWithinHours(openHours: string, now: Date): boolean {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours);
  if (!m) return true;
  const [, h1, m1, h2, m2] = m.map(Number) as [number, number, number, number, number];
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const cur = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const start = h1 * 60 + m1;
  const end = h2 * 60 + m2;
  return start <= end ? cur >= start && cur < end : cur >= start || cur < end;
}

/**
 * The catalogue is read-only reference data (120 restaurants, 3,000 dishes), so it is loaded
 * once into memory and indexed. Search and menus are then pure functions of the viewer: fast,
 * and impossible to get out of sync with the policy engine.
 */
export class Catalog {
  private restaurants = new Map<string, RestaurantRow>();
  private dishes = new Map<string, DishRow>();
  private byRestaurant = new Map<string, DishRow[]>();

  constructor(private readonly opts: { enforceOpenHours: boolean; now: () => Date }) {}

  async load(db: Db): Promise<void> {
    const rs = await db.select().from(restaurantsT);
    const ds = await db.select().from(dishesT);
    this.restaurants = new Map(rs.map((r) => [r.id, r]));
    this.dishes = new Map(ds.map((d) => [d.id, d]));
    this.byRestaurant = new Map();
    for (const d of ds) {
      const list = this.byRestaurant.get(d.restaurantId) ?? [];
      list.push(d);
      this.byRestaurant.set(d.restaurantId, list);
    }
  }

  get size() {
    return { restaurants: this.restaurants.size, dishes: this.dishes.size };
  }

  restaurant(id: string): RestaurantRow | undefined {
    return this.restaurants.get(id);
  }

  dish(id: string): DishRow | undefined {
    return this.dishes.get(id);
  }

  dishesOf(restaurantId: string): DishRow[] {
    return this.byRestaurant.get(restaurantId) ?? [];
  }

  /** Authoritative open state: the dataset flag, plus opening hours when enforcement is on. */
  isOpen(r: RestaurantRow): boolean {
    if (!r.isOpen) return false;
    return this.opts.enforceOpenHours ? isWithinHours(r.openHours, this.opts.now()) : true;
  }

  offerFor(r: RestaurantRow): Offer | null {
    return restaurantOffer(r.id);
  }

  toDish(d: DishRow, viewer: Viewer): Dish {
    const v = assessDish(viewer.diet, viewer.allergens, d);
    return {
      id: d.id,
      restaurantId: d.restaurantId,
      name: d.name,
      vegType: d.vegType as Dish["vegType"],
      jainFriendly: d.jainFriendly,
      spiceLevel: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prepMinutes,
      rating: d.rating,
      safeForYou: v.safe,
      unsafeReason: v.reason,
    };
  }

  summarise(r: RestaurantRow, viewer: Viewer, matchingDishes: number, prepForEta?: number[]): RestaurantSummary {
    const ds = this.dishesOf(r.id);
    const prep = prepForEta ?? [Math.min(...ds.map((d) => d.prepMinutes))];
    const loc = { lat: r.lat, lng: r.lng };
    return {
      id: r.id,
      name: r.name,
      city: r.city as City,
      cuisine: r.cuisine,
      rating: r.rating,
      priceBand: r.priceBand,
      openHours: r.openHours,
      isOpen: this.isOpen(r),
      etaMinutes: etaMinutes(prep, loc, viewer.location),
      distanceKm: Math.round(haversineKm(loc, viewer.location) * ROAD_FACTOR * 10) / 10,
      costForTwo: costForTwo(ds.map((d) => d.price)),
      matchingDishes,
      offer: this.offerFor(r),
      description: r.descriptionFlagged ? null : sanitiseUntrusted(r.description),
    };
  }

  /**
   * Restaurant search in the viewer's city. Dishes are filtered by the viewer's diet and
   * allergens first, then by the query's filters; a restaurant appears only if at least one dish
   * survives. The ETA shown is for the fastest matching dish.
   */
  search(q: SearchQuery, viewer: Viewer, opts: { healthyOnly?: boolean } = {}): RestaurantSummary[] {
    const text = q.query?.toLowerCase().trim();
    const cuisine = q.cuisine?.toLowerCase().trim();
    const results: { s: RestaurantSummary; score: number }[] = [];
    for (const r of this.restaurants.values()) {
      if (r.city !== viewer.city) continue;
      const open = this.isOpen(r);
      if (!open && !q.include_closed) continue;
      if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
      if (q.min_rating !== undefined && r.rating < q.min_rating) continue;
      const nameHit = text ? r.name.toLowerCase().includes(text) || r.cuisine.toLowerCase().includes(text) : false;
      const matching = this.dishesOf(r.id).filter((d) => {
        if (!assessDish(viewer.diet, viewer.allergens, d).safe) return false;
        if (q.veg_only && d.vegType !== "veg") return false;
        if (opts.healthyOnly && healthScore(d.name) < HEALTHY_MIN) return false;
        if (q.max_price !== undefined && d.price > q.max_price) return false;
        if (q.spice_min !== undefined && d.spiceLevel < q.spice_min) return false;
        if (q.spice_max !== undefined && d.spiceLevel > q.spice_max) return false;
        if (text && !nameHit && !d.name.toLowerCase().includes(text)) return false;
        return true;
      });
      if (!matching.length) continue;
      const s = this.summarise(r, viewer, matching.length, [Math.min(...matching.map((d) => d.prepMinutes))]);
      if (q.max_eta_minutes !== undefined && s.etaMinutes > q.max_eta_minutes) continue;
      const score = (open ? 100 : 0) + r.rating * 10 + Math.min(matching.length, 10) - s.etaMinutes / 10;
      results.push({ s, score });
    }
    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, q.limit ?? 20)
      .map((x) => x.s);
  }

  menu(
    restaurantId: string,
    viewer: Viewer,
    filters: {
      safe_only?: boolean;
      max_price?: number;
      spice_min?: number;
      spice_max?: number;
      veg_only?: boolean;
    } = {},
  ): Menu {
    const r = this.restaurants.get(restaurantId);
    if (!r) throw new AppError("NOT_FOUND", `Restaurant ${restaurantId} not found`);
    const all = this.dishesOf(r.id).map((d) => this.toDish(d, viewer));
    const dishes = all.filter((d) => {
      if (filters.safe_only && !d.safeForYou) return false;
      if (filters.veg_only && d.vegType !== "veg") return false;
      if (filters.max_price !== undefined && d.price > filters.max_price) return false;
      if (filters.spice_min !== undefined && d.spiceLevel < filters.spice_min) return false;
      if (filters.spice_max !== undefined && d.spiceLevel > filters.spice_max) return false;
      return true;
    });
    const safe = all.filter((d) => d.safeForYou);
    return { restaurant: this.summarise(r, viewer, safe.length), dishes };
  }

  cuisines(city: City): string[] {
    const set = new Set<string>();
    for (const r of this.restaurants.values()) if (r.city === city) set.add(r.cuisine);
    return [...set].sort();
  }
}
