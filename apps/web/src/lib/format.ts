import type { OrderStatus } from "@twiggy/contracts";

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export const STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: "Order placed",
  ACCEPTED: "Restaurant accepted",
  PREPARING: "Being prepared",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

/** Restaurants have no photos in the dataset, so each cuisine gets a designed tile. */
export const CUISINE_STYLE: Record<string, { emoji: string; from: string; to: string }> = {
  "South Indian": { emoji: "🫓", from: "#FFE6B3", to: "#FFB86B" },
  "North Indian": { emoji: "🍛", from: "#FFD3B0", to: "#FF8A5B" },
  Chinese: { emoji: "🥡", from: "#FFD1D1", to: "#FF6B6B" },
  "Street Food": { emoji: "🌯", from: "#FFF0B3", to: "#FFC94D" },
  Healthy: { emoji: "🥗", from: "#D9F7DF", to: "#6FD08C" },
  Seafood: { emoji: "🦐", from: "#D6EEFF", to: "#6CB8FF" },
  Biryani: { emoji: "🍲", from: "#FFE1C2", to: "#E9965A" },
  Desserts: { emoji: "🍨", from: "#FFE0F0", to: "#FF8CC6" },
};
export const cuisineStyle = (c: string) => CUISINE_STYLE[c] ?? { emoji: "🍽️", from: "#FFE9D6", to: "#FFB27A" };

export const ALLERGEN_LABEL: Record<string, string> = {
  dairy: "Dairy",
  gluten: "Gluten",
  soy: "Soy",
  peanut: "Peanuts",
  tree_nut: "Tree nuts",
  egg: "Egg",
  shellfish: "Shellfish",
};

export const DIET_LABEL: Record<string, string> = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
};

export function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** An icon for a dish, from words in its name (the dataset has no dish photos). */
const DISH_ICONS: [RegExp, string][] = [
  [/prawn|shrimp|crab|lobster/i, "🦐"],
  [/fish|meen|pomfret|surmai/i, "🐟"],
  [/chicken|tikka|tandoori|kebab|kabab/i, "🍗"],
  [/mutton|lamb|keema|rogan/i, "🍖"],
  [/egg|omelette|anda/i, "🍳"],
  [/biryani|pulao/i, "🍛"],
  [/dosa|uttapam|appam/i, "🫓"],
  [/idli/i, "🍘"],
  [/vada|bonda|pakora|bhaji|samosa/i, "🧆"],
  [/noodle|chowmein|hakka|ramen/i, "🍜"],
  [/fried rice|rice|khichdi|pongal/i, "🍚"],
  [/momo|dumpling|dim sum/i, "🥟"],
  [/manchurian|chilli|szechuan|schezwan/i, "🥡"],
  [/soup|rasam|sambar/i, "🍲"],
  [/paneer|malai|kofta/i, "🧀"],
  [/dal|curry|masala|korma|makhani/i, "🍛"],
  [/roti|naan|paratha|kulcha|chapati/i, "🫓"],
  [/roll|wrap|frankie|kathi/i, "🌯"],
  [/burger|vada pav|pav/i, "🍔"],
  [/sandwich|toast/i, "🥪"],
  [/pizza/i, "🍕"],
  [/chaat|puri|pani|bhel|sev/i, "🥙"],
  [/salad|bowl|quinoa|sprout/i, "🥗"],
  [/smoothie|juice|shake|lassi/i, "🥤"],
  [/ice cream|kulfi|sundae/i, "🍨"],
  [/cake|brownie|pastry/i, "🍰"],
  [/gulab|jamun|rasgulla|halwa|kheer|payasam|jalebi|ladoo|barfi|rasmalai/i, "🍮"],
  [/tea|chai|coffee/i, "☕"],
];
export function dishIcon(name: string, cuisine: string): string {
  return DISH_ICONS.find(([re]) => re.test(name))?.[1] ?? cuisineStyle(cuisine).emoji;
}
