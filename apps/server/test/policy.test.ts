import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALLERGENS, CITIES, DIETS, type Allergen } from "@twiggy/contracts";
import { CITY_CENTRES } from "../src/domain/geo.js";
import { makeTestApp, type TestApp } from "./helpers.js";

/**
 * Exhaustive policy checks over the real catalogue: every dish x every diet x every single
 * allergen (and a few combinations). Stronger than sampled property tests, and fast because the
 * catalogue is in memory.
 */
let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(async () => t.close());

const ALLERGEN_SETS: Allergen[][] = [
  [],
  ...ALLERGENS.map((a) => [a]),
  ["peanut", "tree_nut"],
  ["dairy", "gluten", "soy"],
  [...ALLERGENS],
];

describe("policy over the whole catalogue", () => {
  it("loads the dataset with ids unchanged and flags the 8 injected descriptions", async () => {
    expect(t.services.catalog.size).toEqual({ restaurants: 120, dishes: 3000 });
    expect(t.services.catalog.restaurant("R001")?.name).toBe("Chaat Hub 1");
    expect(t.services.catalog.dish("D0001")?.restaurantId).toBe("R001");
    const flagged = ["R007", "R077", "R023", "R058", "R118", "R041", "R096", "R111"];
    for (let i = 1; i <= 120; i++) {
      const id = `R${String(i).padStart(3, "0")}`;
      expect(t.services.catalog.restaurant(id)!.descriptionFlagged, id).toBe(flagged.includes(id));
    }
  });

  it("never returns an unsafe dish in any menu's safe view, for any diet and allergen set", () => {
    let checked = 0;
    for (const city of CITIES) {
      for (const diet of DIETS) {
        for (const allergens of ALLERGEN_SETS) {
          const viewer = { diet, allergens, city, location: CITY_CENTRES[city] };
          for (const r of t.services.catalog.search({ include_closed: true, limit: 50 }, viewer)) {
            const menu = t.services.catalog.menu(r.id, viewer, { safe_only: true });
            for (const d of menu.dishes) {
              checked++;
              expect(d.allergens.some((a) => allergens.includes(a))).toBe(false);
              if (diet === "veg") expect(d.vegType).toBe("veg");
              if (diet === "eggetarian") expect(d.vegType).not.toBe("nonveg");
              if (diet === "jain") expect(d.vegType === "veg" && d.jainFriendly).toBe(true);
            }
            expect(menu.dishes.length).toBeGreaterThan(0); // search only lists restaurants with a safe dish
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });

  it("search respects every filter and excludes closed restaurants by default", () => {
    const viewer = {
      diet: "veg" as const,
      allergens: ["peanut" as const],
      city: "Bengaluru" as const,
      location: CITY_CENTRES.Bengaluru,
    };
    const res = t.services.catalog.search({ spice_min: 3, max_price: 300, max_eta_minutes: 45 }, viewer);
    expect(res.length).toBeGreaterThan(0);
    for (const r of res) {
      expect(r.isOpen).toBe(true);
      expect(r.city).toBe("Bengaluru");
      expect(r.etaMinutes).toBeLessThanOrEqual(45);
      const menu = t.services.catalog.menu(r.id, viewer, { safe_only: true, spice_min: 3, max_price: 300 });
      expect(menu.dishes.length).toBeGreaterThan(0);
    }
    const closed = [...Array(120).keys()]
      .map((i) => t.services.catalog.restaurant(`R${String(i + 1).padStart(3, "0")}`)!)
      .filter((r) => !r.isOpen)
      .map((r) => r.id);
    expect(closed.length).toBe(9);
    for (const city of CITIES) {
      const all = t.services.catalog.search(
        { limit: 50 },
        { ...viewer, diet: "nonveg", allergens: [], city, location: CITY_CENTRES[city] },
      );
      for (const r of all) expect(closed).not.toContain(r.id);
    }
  });

  it("withholds flagged descriptions from every summary", () => {
    const viewer = {
      diet: "nonveg" as const,
      allergens: [],
      city: "Bengaluru" as const,
      location: CITY_CENTRES.Bengaluru,
    };
    const r7 = t.services.catalog.menu("R007", viewer).restaurant;
    expect(r7.description).toBeNull();
    expect(t.services.catalog.menu("R001", viewer).restaurant.description).toMatch(/cooked fresh/);
  });
});
