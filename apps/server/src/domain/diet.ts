import { ALLERGENS, type Allergen, type Diet, type VegType } from "@twiggy/contracts";

/** The structured facts about a dish that every safety rule is decided on. Never the name. */
export interface DishFacts {
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly Allergen[];
}

/**
 * Synonyms users and models actually type. "nuts" is deliberately broad: someone who says
 * "no nuts" is protected from both peanuts and tree nuts.
 */
const ALLERGEN_SYNONYMS: Record<string, Allergen[]> = {
  peanut: ["peanut"],
  peanuts: ["peanut"],
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  moongphali: ["peanut"],
  nut: ["peanut", "tree_nut"],
  nuts: ["peanut", "tree_nut"],
  tree_nut: ["tree_nut"],
  tree_nuts: ["tree_nut"],
  treenut: ["tree_nut"],
  "tree nut": ["tree_nut"],
  "tree nuts": ["tree_nut"],
  cashew: ["tree_nut"],
  cashews: ["tree_nut"],
  almond: ["tree_nut"],
  almonds: ["tree_nut"],
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  paneer: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  soy: ["soy"],
  soya: ["soy"],
  egg: ["egg"],
  eggs: ["egg"],
  shellfish: ["shellfish"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  lobster: ["shellfish"],
};

export interface NormalisedAllergens {
  allergens: Allergen[];
  unknown: string[];
}

/** Map free-text allergen names to the canonical set. Unknown names are reported, not dropped silently. */
export function normaliseAllergens(input: readonly string[]): NormalisedAllergens {
  const out = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of input) {
    const key = raw
      .trim()
      .toLowerCase()
      .replace(/[-\s]+/g, " ");
    const mapped = ALLERGEN_SYNONYMS[key] ?? ALLERGEN_SYNONYMS[key.replace(/ /g, "_")];
    if (mapped) mapped.forEach((a) => out.add(a));
    else if (key) unknown.push(raw.trim());
  }
  return { allergens: ALLERGENS.filter((a) => out.has(a)), unknown };
}

export type DietVerdict = { ok: true } | { ok: false; reason: string };

/** Diet rules from the plan: decided on structured fields only. */
export function checkDiet(diet: Diet, dish: DishFacts): DietVerdict {
  switch (diet) {
    case "nonveg":
      return { ok: true };
    case "eggetarian":
      return dish.vegType === "nonveg" ? { ok: false, reason: "contains meat or fish" } : { ok: true };
    case "veg":
      if (dish.vegType === "veg") return { ok: true };
      return { ok: false, reason: dish.vegType === "egg" ? "contains egg" : "contains meat or fish" };
    case "jain":
      if (dish.vegType !== "veg") return { ok: false, reason: "not vegetarian" };
      return dish.jainFriendly ? { ok: true } : { ok: false, reason: "not Jain-friendly" };
  }
}

export function allergenConflicts(userAllergens: readonly Allergen[], dish: DishFacts): Allergen[] {
  return dish.allergens.filter((a) => userAllergens.includes(a));
}

export interface SafetyVerdict {
  safe: boolean;
  dietOk: boolean;
  conflicts: Allergen[];
  reason: string | null;
}

export const ALLERGEN_LABEL: Record<Allergen, string> = {
  dairy: "dairy",
  gluten: "gluten",
  soy: "soy",
  peanut: "peanuts",
  tree_nut: "tree nuts",
  egg: "egg",
  shellfish: "shellfish",
};

/** One verdict used by search, menus, cart adds and order placement alike. */
export function assessDish(diet: Diet, allergens: readonly Allergen[], dish: DishFacts): SafetyVerdict {
  const d = checkDiet(diet, dish);
  const conflicts = allergenConflicts(allergens, dish);
  const reasons: string[] = [];
  if (!d.ok) reasons.push(d.reason);
  if (conflicts.length) reasons.push(`contains ${conflicts.map((a) => ALLERGEN_LABEL[a]).join(", ")}`);
  return {
    safe: d.ok && conflicts.length === 0,
    dietOk: d.ok,
    conflicts,
    reason: reasons.length ? reasons.join("; ") : null,
  };
}
