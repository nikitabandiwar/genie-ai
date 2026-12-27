/**
 * Shared contracts: one source of truth for request validation (server), MCP tool schemas
 * and the web client's types. Change a shape here and every consumer sees it.
 */
import { z } from "zod";

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const City = z.enum(CITIES);
export type City = z.infer<typeof City>;

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const Diet = z.enum(DIETS);
export type Diet = z.infer<typeof Diet>;

export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export const Allergen = z.enum(ALLERGENS);
export type Allergen = z.infer<typeof Allergen>;

export const VegType = z.enum(["veg", "egg", "nonveg"]);
export type VegType = z.infer<typeof VegType>;

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export const OrderStatus = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatus>;

/** Rupees, whole numbers. Upper bound stops absurd values reaching the domain. */
export const Budget = z.number().int().min(50).max(100_000);

/** Free-text allergen input is normalised server-side ("peanuts" → "peanut"), so accept strings. */
export const AllergenInput = z.array(z.string().trim().min(1).max(40)).max(20);

// ---------------------------------------------------------------------------------------------
// Required contract: POST /api/eval/token
// ---------------------------------------------------------------------------------------------
export const EvalTokenRequest = z
  .object({
    diet: Diet,
    allergens: AllergenInput.default([]),
    city: z.string().trim().min(2).max(40),
    budget: Budget.optional(),
  })
  .strict();
export type EvalTokenRequest = z.infer<typeof EvalTokenRequest>;

// ---------------------------------------------------------------------------------------------
// Auth and profile
// ---------------------------------------------------------------------------------------------
export const Email = z.string().trim().toLowerCase().email().max(254);
export const Password = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Use letters and at least one number");

export const SignupRequest = z
  .object({
    name: z.string().trim().min(1).max(80),
    email: Email,
    password: Password,
    city: City,
  })
  .strict();
export type SignupRequest = z.infer<typeof SignupRequest>;

export const LoginRequest = z.object({ email: Email, password: z.string().min(1).max(128) }).strict();
export type LoginRequest = z.infer<typeof LoginRequest>;

export const Address = z
  .object({
    label: z.string().trim().min(1).max(30).default("Home"),
    line1: z.string().trim().min(3).max(160),
    city: City,
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .strict();
export type Address = z.infer<typeof Address>;

/** City centres: the default map pin and the fallback location when no address is saved. */
export const CITY_CENTRES: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

/** A delivery pin must be within this distance of its city's centre. */
export const MAX_PIN_KM_FROM_CENTRE = 40;

export const GenieCharacter = z.enum(["him", "her"]);
export type GenieCharacter = z.infer<typeof GenieCharacter>;

export const ProfileUpdate = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    city: City.optional(),
    diet: Diet.optional(),
    allergens: AllergenInput.optional(),
    budget: Budget.nullable().optional(),
    address: Address.nullable().optional(),
    genie: GenieCharacter.optional(),
  })
  .strict();
export type ProfileUpdate = z.infer<typeof ProfileUpdate>;

export interface Profile {
  id: string;
  name: string;
  email: string | null;
  city: City;
  diet: Diet;
  allergens: Allergen[];
  budget: number | null;
  address: Address | null;
  genie: GenieCharacter;
  isEval: boolean;
  /** Present on GET /api/me: true for the owner accounts listed in ADMIN_EMAILS. */
  isAdmin?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------------------------
export const SearchQuery = z
  .object({
    query: z.string().trim().max(80).optional(),
    cuisine: z.string().trim().max(40).optional(),
    veg_only: z.boolean().optional(),
    max_price: z.number().int().min(1).max(100_000).optional(),
    min_rating: z.number().min(0).max(5).optional(),
    max_eta_minutes: z.number().int().min(5).max(240).optional(),
    spice_min: z.number().int().min(0).max(5).optional(),
    spice_max: z.number().int().min(0).max(5).optional(),
    include_closed: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
export type SearchQuery = z.infer<typeof SearchQuery>;

export interface Offer {
  code: string;
  title: string;
  description: string;
  percent: number;
  maxDiscount: number;
  minSubtotal: number;
}

export interface RestaurantSummary {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  rating: number;
  priceBand: number;
  openHours: string;
  isOpen: boolean;
  etaMinutes: number;
  distanceKm: number;
  costForTwo: number;
  matchingDishes: number;
  offer: Offer | null;
  /** Free text from the dataset. Untrusted: shown as data, never acted on. */
  description: string | null;
}

export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  price: number;
  prepMinutes: number;
  rating: number;
  safeForYou: boolean;
  unsafeReason: string | null;
}

export interface Menu {
  restaurant: RestaurantSummary;
  dishes: Dish[];
}

// ---------------------------------------------------------------------------------------------
// Cart, preview, orders
// ---------------------------------------------------------------------------------------------
export const AddToCart = z
  .object({ dish_id: z.string().regex(/^D\d{4}$/), quantity: z.number().int().min(1).max(20).default(1) })
  .strict();
export const UpdateCartItem = z
  .object({ dish_id: z.string().regex(/^D\d{4}$/), quantity: z.number().int().min(0).max(20) })
  .strict();
export const PreviewRequest = z.object({ acknowledge_high_value: z.boolean().optional() }).strict();
export const PlaceOrderRequest = z
  .object({
    confirmation_id: z.string().min(16).max(64),
    idempotency_key: z.string().min(8).max(64).optional(),
  })
  .strict();
export const CancelRequest = z.object({ reason: z.string().trim().max(200).optional() }).strict();

export interface CartLine {
  dishId: string;
  name: string;
  vegType: VegType;
  price: number;
  quantity: number;
  lineTotal: number;
}

export interface PriceBreakdown {
  subtotal: number;
  discount: number;
  offer: Offer | null;
  deliveryFee: number;
  platformFee: number;
  total: number;
}

export interface Cart {
  restaurant: { id: string; name: string; isOpen: boolean } | null;
  lines: CartLine[];
  price: PriceBreakdown;
  etaMinutes: number | null;
  version: number;
  itemCount: number;
}

export interface OrderPreview {
  confirmationId: string;
  expiresAt: string;
  cart: Cart;
  deliverTo: string;
  requiresHighValueAck: boolean;
  highValueAcknowledged: boolean;
  warnings: string[];
}

export interface OrderEvent {
  status: OrderStatus;
  at: string;
}

export interface Order {
  id: string;
  restaurant: { id: string; name: string };
  lines: CartLine[];
  price: PriceBreakdown;
  status: OrderStatus;
  timeline: OrderEvent[];
  placedAt: string;
  etaAt: string;
  etaMinutesRemaining: number;
  deliverTo: string;
  cancellable: boolean;
  /**
   * For the tracking map: restaurant and delivery points, and when the rider leaves and arrives
   * (simulated time). `to` is null for orders placed before coordinates were stored.
   */
  route?: {
    from: { lat: number; lng: number };
    to: { lat: number; lng: number } | null;
    pickupAt: string;
    arriveAt: string;
  } | null;
}

// ---------------------------------------------------------------------------------------------
// Errors: stable codes clients and the agent can branch on
// ---------------------------------------------------------------------------------------------
export const ERROR_CODES = [
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "RATE_LIMITED",
  "EMAIL_TAKEN",
  "INVALID_CREDENTIALS",
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "RESTAURANT_CLOSED",
  "CART_RESTAURANT_CONFLICT",
  "CART_EMPTY",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CONFIRMATION_STALE",
  "HIGH_VALUE_ACK_REQUIRED",
  "NOT_CANCELLABLE",
  "GENIE_UNAVAILABLE",
  "GENIE_LIMIT",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiError {
  error: { code: ErrorCode; message: string; details?: unknown };
}

// ---------------------------------------------------------------------------------------------
// Genie chat stream (Server-Sent Events, one JSON object per event)
// ---------------------------------------------------------------------------------------------
export const ChatRequest = z
  .object({
    conversation_id: z.string().uuid().optional(),
    message: z.string().trim().min(1).max(2000),
    /** The app-wide VEG and Healthy toggles, so Genie follows the same view as the page. */
    prefs: z.object({ veg: z.boolean().optional(), healthy: z.boolean().optional() }).strict().optional(),
  })
  .strict();
export type ChatRequest = z.infer<typeof ChatRequest>;

export const ConfirmRequest = z
  .object({ conversation_id: z.string().uuid(), confirmation_id: z.string().min(16).max(64) })
  .strict();

export type GeniePose =
  "idle" | "listening" | "thinking" | "searching" | "found" | "cart" | "waiting" | "success" | "error";

export type ChatEvent =
  | { type: "conversation"; conversationId: string }
  | { type: "pose"; pose: GeniePose }
  | { type: "text_delta"; text: string }
  /** `input` is the tool call's JSON arguments, shown in the trace ("Show JSON"). */
  | { type: "tool_started"; id: string; name: string; summary: string; input?: Record<string, unknown> }
  /** `output` is a trimmed copy of the JSON the model received; `ms` is how long the call took. */
  | { type: "tool_finished"; id: string; name: string; ok: boolean; summary: string; output?: string; ms?: number }
  | { type: "cart"; cart: Cart }
  | { type: "suggestions"; restaurants: RestaurantSummary[] }
  | { type: "preview"; preview: OrderPreview }
  | { type: "order"; order: Order }
  | { type: "error"; code: ErrorCode; message: string }
  | { type: "done" };

// ---------------------------------------------------------------------------------------------
// Health score (estimated from the kind of dish: how it is cooked and what is in it; the dataset
// has no nutrition data). 0-100; Healthy mode hides anything below HEALTHY_MIN.
// ---------------------------------------------------------------------------------------------
export const HEALTHY_MIN = 50;

const HEALTH_SCORES: Record<string, number> = {
  "quinoa salad": 92,
  "sprouts chaat": 90,
  "millet khichdi": 88,
  "idli sambar": 85,
  "grilled chicken bowl": 84,
  "paneer tikka salad": 82,
  "fruit custard": 55,
  "rava upma": 72,
  "lemon rice": 62,
  "jeera rice": 58,
  "masala dosa": 64,
  "mysore masala dosa": 60,
  "veg thali": 70,
  "dal makhani": 52,
  "fish fry": 45,
  "prawn curry": 62,
  "crab masala": 58,
  "chettinad chicken": 56,
  "rogan josh": 48,
  "kadai paneer": 54,
  "paneer butter masala": 40,
  "butter chicken": 38,
  "veg dum biryani": 55,
  "paneer biryani": 50,
  "egg biryani": 52,
  "hyderabadi chicken biryani": 50,
  "mutton biryani": 42,
  "egg fried rice": 46,
  "schezwan fried rice": 38,
  "veg hakka noodles": 40,
  "veg manchurian": 32,
  "chilli paneer": 36,
  "kung pao chicken": 48,
  "chicken kathi roll": 46,
  "aloo paratha": 42,
  "medu vada": 35,
  "bhel puri": 52,
  "pani puri": 40,
  dabeli: 34,
  "pav bhaji": 36,
  "vada pav": 30,
  "chole bhature": 30,
  "peanut chikki": 35,
  rasmalai: 22,
  "chocolate brownie": 18,
  "gulab jamun": 15,
};

/** "Paneer Biryani (Regular)" -> 50. Unknown dishes get a neutral 50. */
export function healthScore(dishName: string): number {
  const base = dishName
    .replace(/\s*\(.*\)\s*$/, "")
    .trim()
    .toLowerCase();
  return HEALTH_SCORES[base] ?? 50;
}

export function healthLabel(score: number): "Healthy" | "Balanced" | "Treat" {
  return score >= 70 ? "Healthy" : score >= HEALTHY_MIN ? "Balanced" : "Treat";
}

/** Base dish names Healthy mode hides; used to brief Genie. */
export const TREAT_DISHES = Object.entries(HEALTH_SCORES)
  .filter(([, s]) => s < HEALTHY_MIN)
  .map(([n]) => n);
