import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Address, Allergen, CartLine, PriceBreakdown } from "@twiggy/contracts";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email"),
    name: text("name").notNull(),
    passwordHash: text("password_hash"),
    city: text("city").notNull(),
    diet: text("diet").notNull().default("veg"),
    allergens: jsonb("allergens").$type<Allergen[]>().notNull().default([]),
    budget: integer("budget"),
    address: jsonb("address").$type<Address | null>(),
    genie: text("genie").notNull().default("him"),
    isEval: boolean("is_eval").notNull().default(false),
    failedLogins: integer("failed_logins").notNull().default(0),
    lockedUntil: ts("locked_until"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email)],
);

/** Web sessions. The id column holds SHA-256(cookie value), so a DB leak yields no live sessions. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** MCP bearer tokens: stored hashed, shown once, scoped, expiring, revocable. */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at"),
    lastUsedAt: ts("last_used_at"),
    revokedAt: ts("revoked_at"),
    /** Set for access tokens issued through OAuth; revoking the grant revokes them. */
    grantId: uuid("grant_id").references(() => oauthGrants.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("api_tokens_hash_uq").on(t.tokenHash), index("api_tokens_user_idx").on(t.userId)],
);

/** OAuth clients registered dynamically (RFC 7591): claude.ai, ChatGPT, MCP Inspector, ... */
export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  /** Null for public clients (PKCE only). */
  secretHash: text("secret_hash"),
  authMethod: text("auth_method").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Authorization codes: hashed, single use, short-lived, bound to client, redirect and PKCE challenge. */
export const oauthCodes = pgTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  /** The grant this code produced, so a replayed code can revoke it. */
  grantId: uuid("grant_id"),
});

/** A user's consent to a client, carrying the current refresh token (rotated on every use). */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    refreshHash: text("refresh_hash").notNull(),
    /** The refresh token this one replaced; presenting it again means it leaked. */
    previousRefreshHash: text("previous_refresh_hash"),
    refreshExpiresAt: ts("refresh_expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at"),
    revokedAt: ts("revoked_at"),
  },
  (t) => [
    uniqueIndex("oauth_grants_refresh_uq").on(t.refreshHash),
    index("oauth_grants_prev_idx").on(t.previousRefreshHash),
    index("oauth_grants_user_idx").on(t.userId),
  ],
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(),
    descriptionFlagged: boolean("description_flagged").notNull().default(false),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [index("restaurants_city_idx").on(t.city)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    vegType: text("veg_type").$type<"veg" | "egg" | "nonveg">().notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: jsonb("allergens").$type<Allergen[]>().notNull(),
    price: integer("price").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull(),
  },
  (t) => [index("dishes_restaurant_idx").on(t.restaurantId)],
);

export const carts = pgTable("carts", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  version: integer("version").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: ts("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dishId] })],
);

/**
 * A preview's confirmation id is a single-use capability to place exactly that cart. Stored
 * hashed and bound to the user, cart version, total, restaurant and address.
 */
export const confirmations = pgTable(
  "confirmations",
  {
    idHash: text("id_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartVersion: integer("cart_version").notNull(),
    restaurantId: text("restaurant_id").notNull(),
    total: integer("total").notNull(),
    deliverTo: text("deliver_to").notNull(),
    highValueAck: boolean("high_value_ack").notNull().default(false),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("confirmations_user_idx").on(t.userId)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    lines: jsonb("lines").$type<CartLine[]>().notNull(),
    price: jsonb("price").$type<PriceBreakdown>().notNull(),
    deliverTo: text("deliver_to").notNull(),
    /** Where the order goes (saved address pin, or city centre), for the tracking map. */
    deliverLat: doublePrecision("deliver_lat"),
    deliverLng: doublePrecision("deliver_lng"),
    prepMinutes: integer("prep_minutes").notNull(),
    travelMinutes: integer("travel_minutes").notNull(),
    simSpeed: integer("sim_speed").notNull(),
    idempotencyKey: text("idempotency_key"),
    placedAt: ts("placed_at").notNull().defaultNow(),
    cancelledAt: ts("cancelled_at"),
    cancelReason: text("cancel_reason"),
  },
  (t) => [
    index("orders_user_idx").on(t.userId, t.placedAt),
    uniqueIndex("orders_idem_uq").on(t.userId, t.idempotencyKey),
  ],
);

/** Genie conversation state: the Claude message history plus the pending preview, per user. */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    messages: jsonb("messages").$type<unknown[]>().notNull().default([]),
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("conversations_user_idx").on(t.userId)],
);

/** Genie token usage per user per IST day, for the daily spend guardrail. */
export const genieUsage = pgTable(
  "genie_usage",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    turns: integer("turns").notNull().default(0),
    /** Model requests made (free providers limit requests per day, not money). */
    modelCalls: integer("model_calls").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    /** Estimated cost in millionths of a US dollar. */
    costMicros: integer("cost_micros").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] }), index("genie_usage_day_idx").on(t.day)],
);

/** Append-only record of security-relevant and destructive actions. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    userId: uuid("user_id"),
    action: text("action").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    at: ts("at").notNull().defaultNow(),
  },
  (t) => [index("audit_user_idx").on(t.userId, t.at)],
);

/** Inbox notifications, written by the scheduled nudge jobs (Vercel Cron) and read in the app. */
export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** One per user per key, e.g. "lunch:2026-12-27", so a retried cron never sends twice. */
    key: text("key").notNull(),
    emoji: text("emoji").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    prompt: text("prompt").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    readAt: ts("read_at"),
  },
  (t) => [
    uniqueIndex("notifications_user_key_idx").on(t.userId, t.key),
    index("notifications_user_idx").on(t.userId, t.createdAt),
  ],
);
