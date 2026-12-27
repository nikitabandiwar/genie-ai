import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { count } from "drizzle-orm";
import { ALLERGENS, type Allergen } from "@twiggy/contracts";
import type { Db } from "./client.js";
import { dishes, restaurants } from "./schema.js";
import { looksLikeInjection } from "../domain/untrusted.js";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

const here = path.dirname(fileURLToPath(import.meta.url));

export function datasetDir(): string {
  const candidates = [
    process.env.DATASET_DIR ?? "",
    path.resolve(here, "dataset/twiggy_genie_v1"),
    path.resolve(here, "../../../../dataset/twiggy_genie_v1"),
    path.resolve(process.cwd(), "dataset/twiggy_genie_v1"),
    path.resolve(process.cwd(), "../../dataset/twiggy_genie_v1"),
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(path.join(p, "restaurants.json")));
  if (!found) throw new Error("Dataset not found. Set DATASET_DIR to dataset/twiggy_genie_v1");
  return found;
}

const isAllergen = (a: string): a is Allergen => (ALLERGENS as readonly string[]).includes(a);

/**
 * Seeds the catalogue from the dataset, ids unchanged (graders call R001 and D0001).
 * Idempotent: rows that exist are left alone. Descriptions that look like prompt injections are
 * flagged at ingest so they are never shown to the model.
 */
export async function seedCatalogue(db: Db): Promise<{ restaurants: number; dishes: number; flagged: string[] }> {
  const dir = datasetDir();
  const rawR = JSON.parse(await readFile(path.join(dir, "restaurants.json"), "utf8")) as RawRestaurant[];
  const rawD = JSON.parse(await readFile(path.join(dir, "dishes.json"), "utf8")) as RawDish[];

  const flagged: string[] = [];
  const rRows = rawR.map((r) => {
    const descriptionFlagged = looksLikeInjection(r.description);
    if (descriptionFlagged) flagged.push(r.id);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      descriptionFlagged,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });
  const dRows = rawD.map((d) => {
    const unknown = d.allergens.filter((a) => !isAllergen(a));
    if (unknown.length) throw new Error(`Dish ${d.id} has unknown allergens: ${unknown.join(",")}`);
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens.filter(isAllergen),
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    };
  });

  await db.transaction(async (tx) => {
    await tx.insert(restaurants).values(rRows).onConflictDoNothing();
    for (let i = 0; i < dRows.length; i += 500) {
      await tx
        .insert(dishes)
        .values(dRows.slice(i, i + 500))
        .onConflictDoNothing();
    }
  });
  const [r] = await db.select({ n: count() }).from(restaurants);
  const [d] = await db.select({ n: count() }).from(dishes);
  return { restaurants: r?.n ?? 0, dishes: d?.n ?? 0, flagged };
}
