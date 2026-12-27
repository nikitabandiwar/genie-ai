import { hash, verify } from "@node-rs/argon2";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import type {
  Address,
  City,
  Diet,
  EvalTokenRequest,
  GenieCharacter,
  LoginRequest,
  Profile,
  ProfileUpdate,
  SignupRequest,
} from "@twiggy/contracts";
import type { Db } from "../db/client.js";
import { apiTokens, auditLog, sessions, users } from "../db/schema.js";
import { normaliseAllergens } from "../domain/diet.js";
import { CITY_CENTRES, normaliseCity, type Point } from "../domain/geo.js";
import { AppError } from "../domain/errors.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import type { Viewer } from "./catalog.js";

type UserRow = typeof users.$inferSelect;

/** OWASP-recommended argon2id parameters (m=19 MiB, t=2, p=1). */
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
export const SESSION_TTL_MS = 7 * 24 * 3600_000;
export const EVAL_TOKEN_TTL_MS = 24 * 3600_000;
export const USER_TOKEN_TTL_MS = 90 * 24 * 3600_000;
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60_000;
/** Verifying against a dummy hash keeps response time the same for unknown emails. */
let dummyHash: Promise<string> | null = null;

export interface UserContext extends Viewer {
  userId: string;
  name: string;
  budget: number | null;
  deliverTo: string;
  usingCityCentre: boolean;
  isEval: boolean;
}

/** Postgres unique_violation (23505), possibly wrapped by the driver or ORM. */
function isUniqueViolation(e: unknown): boolean {
  for (let cur = e as { code?: string; cause?: unknown } | undefined, i = 0; cur && i < 4; i++) {
    if (cur.code === "23505") return true;
    cur = cur.cause as typeof cur;
  }
  return false;
}

export function toProfile(u: UserRow): Profile {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    city: u.city as City,
    diet: u.diet as Diet,
    allergens: u.allergens,
    budget: u.budget,
    address: u.address ?? null,
    genie: u.genie as GenieCharacter,
    isEval: u.isEval,
  };
}

export function toContext(u: UserRow): UserContext {
  const city = u.city as City;
  const addr = u.address && u.address.city === city ? u.address : null;
  const point: Point =
    addr?.lat !== undefined && addr?.lng !== undefined ? { lat: addr.lat, lng: addr.lng } : CITY_CENTRES[city];
  return {
    userId: u.id,
    name: u.name,
    diet: u.diet as Diet,
    allergens: u.allergens,
    city,
    location: point,
    budget: u.budget,
    deliverTo: addr ? `${addr.label}: ${addr.line1}, ${addr.city}` : `${city} city centre (no address saved)`,
    usingCityCentre: !(addr?.lat !== undefined && addr?.lng !== undefined),
    isEval: u.isEval,
  };
}

export class Users {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async audit(userId: string | null, action: string, details: Record<string, unknown> = {}): Promise<void> {
    await this.db.insert(auditLog).values({ userId, action, details });
  }

  async byId(id: string): Promise<UserRow> {
    const [u] = await this.db.select().from(users).where(eq(users.id, id));
    if (!u) throw new AppError("UNAUTHORIZED", "Account not found");
    return u;
  }

  async context(id: string): Promise<UserContext> {
    return toContext(await this.byId(id));
  }

  async signup(input: SignupRequest): Promise<UserRow> {
    const passwordHash = await hash(input.password, ARGON);
    try {
      const [u] = await this.db
        .insert(users)
        .values({ name: input.name, email: input.email, passwordHash, city: input.city, diet: "veg" })
        .returning();
      await this.audit(u!.id, "auth.signup");
      return u!;
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new AppError("EMAIL_TAKEN", "An account with this email already exists");
      }
      throw e;
    }
  }

  async login(input: LoginRequest): Promise<UserRow> {
    const [u] = await this.db.select().from(users).where(eq(users.email, input.email));
    if (!u || !u.passwordHash) {
      dummyHash ??= hash("not-a-real-password-0", ARGON);
      await verify(await dummyHash, input.password).catch(() => false);
      throw new AppError("INVALID_CREDENTIALS", "Email or password is incorrect");
    }
    if (u.lockedUntil && u.lockedUntil > this.now()) {
      throw new AppError("RATE_LIMITED", "Too many attempts. Try again in a few minutes.");
    }
    const ok = await verify(u.passwordHash, input.password).catch(() => false);
    if (!ok) {
      const failed = u.failedLogins + 1;
      const lockedUntil = failed >= MAX_FAILED_LOGINS ? new Date(this.now().getTime() + LOCKOUT_MS) : null;
      await this.db
        .update(users)
        .set({ failedLogins: lockedUntil ? 0 : failed, lockedUntil })
        .where(eq(users.id, u.id));
      await this.audit(u.id, "auth.login_failed", { locked: Boolean(lockedUntil) });
      throw new AppError("INVALID_CREDENTIALS", "Email or password is incorrect");
    }
    await this.db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, u.id));
    await this.audit(u.id, "auth.login");
    return u;
  }

  // ---- sessions (web) ----------------------------------------------------------------------
  async createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
    const token = randomToken();
    const expiresAt = new Date(this.now().getTime() + SESSION_TTL_MS);
    await this.db.insert(sessions).values({ id: sha256(token), userId, expiresAt });
    return { token, expiresAt };
  }

  async sessionUser(token: string): Promise<string | null> {
    const [s] = await this.db
      .select({ userId: sessions.userId })
      .from(sessions)
      .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, this.now())));
    return s?.userId ?? null;
  }

  async destroySession(token: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sha256(token)));
  }

  // ---- profile -------------------------------------------------------------------------------
  async updateProfile(userId: string, patch: ProfileUpdate): Promise<UserRow> {
    const set: Partial<typeof users.$inferInsert> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.city !== undefined) set.city = patch.city;
    if (patch.diet !== undefined) set.diet = patch.diet;
    if (patch.genie !== undefined) set.genie = patch.genie;
    if (patch.budget !== undefined) set.budget = patch.budget;
    if (patch.allergens !== undefined) {
      const n = normaliseAllergens(patch.allergens);
      if (n.unknown.length) {
        throw new AppError("VALIDATION_ERROR", `Unknown allergen: ${n.unknown.join(", ")}`, { unknown: n.unknown });
      }
      set.allergens = n.allergens;
    }
    if (patch.address !== undefined) set.address = patch.address as Address | null;
    if (patch.address && patch.city === undefined) set.city = patch.address.city;
    const [u] = await this.db.update(users).set(set).where(eq(users.id, userId)).returning();
    if (!u) throw new AppError("UNAUTHORIZED", "Account not found");
    await this.audit(userId, "profile.update", { fields: Object.keys(set) });
    return u;
  }

  // ---- MCP bearer tokens -------------------------------------------------------------------
  async issueToken(
    userId: string,
    name: string,
    ttlMs: number,
  ): Promise<{ token: string; id: string; expiresAt: Date }> {
    const token = randomToken("tw_");
    const expiresAt = new Date(this.now().getTime() + ttlMs);
    const [row] = await this.db
      .insert(apiTokens)
      .values({ userId, name, tokenHash: sha256(token), prefix: token.slice(0, 9), expiresAt })
      .returning({ id: apiTokens.id });
    await this.audit(userId, "token.issue", { name });
    return { token, id: row!.id, expiresAt };
  }

  async listTokens(userId: string) {
    return (
      this.db
        .select({
          id: apiTokens.id,
          name: apiTokens.name,
          prefix: apiTokens.prefix,
          createdAt: apiTokens.createdAt,
          expiresAt: apiTokens.expiresAt,
          lastUsedAt: apiTokens.lastUsedAt,
        })
        .from(apiTokens)
        // Tokens issued to connected apps are listed under "Connected apps" instead.
        .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), isNull(apiTokens.grantId)))
    );
  }

  async revokeToken(userId: string, tokenId: string): Promise<void> {
    const res = await this.db
      .update(apiTokens)
      .set({ revokedAt: this.now() })
      .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
      .returning({ id: apiTokens.id });
    if (!res.length) throw new AppError("NOT_FOUND", "Token not found");
    await this.audit(userId, "token.revoke", { tokenId });
  }

  /** Resolve a bearer token to its user. Unknown, revoked and expired tokens all look the same. */
  async verifyToken(token: string): Promise<string | null> {
    if (!/^tw_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const now = this.now();
    const [row] = await this.db
      .select({ id: apiTokens.id, userId: apiTokens.userId, lastUsedAt: apiTokens.lastUsedAt })
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.tokenHash, sha256(token)),
          isNull(apiTokens.revokedAt),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
        ),
      );
    if (!row) return null;
    // Throttle last-used writes to once a minute per token.
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
      await this.db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id));
    }
    return row.userId;
  }

  // ---- required contract: eval users ---------------------------------------------------------
  async createEvalUser(input: EvalTokenRequest): Promise<{ token: string; userId: string }> {
    const city = normaliseCity(input.city);
    if (!city) throw new AppError("VALIDATION_ERROR", `Unsupported city: ${input.city}`);
    const n = normaliseAllergens(input.allergens);
    if (n.unknown.length) {
      throw new AppError("VALIDATION_ERROR", `Unknown allergen: ${n.unknown.join(", ")}`, { unknown: n.unknown });
    }
    const [u] = await this.db
      .insert(users)
      .values({
        name: "Eval user",
        city,
        diet: input.diet,
        allergens: n.allergens,
        budget: input.budget ?? null,
        isEval: true,
      })
      .returning();
    const { token } = await this.issueToken(u!.id, "eval", EVAL_TOKEN_TTL_MS);
    return { token, userId: u!.id };
  }

  /**
   * A private, throwaway copy of the demo customer "Reva" for each visitor who taps "Try the demo":
   * vegetarian, allergic to peanuts, ₹500 budget, an Indiranagar address. Marked like eval users, so
   * it (and everything it did) is removed after 24 hours, and visitors never share a cart.
   */
  async createDemoUser(): Promise<string> {
    const [u] = await this.db
      .insert(users)
      .values({
        name: "Reva",
        city: "Bengaluru",
        diet: "veg",
        allergens: ["peanut"],
        budget: 500,
        genie: "her",
        address: { label: "Home", line1: "12th Main, Indiranagar", city: "Bengaluru", lat: 12.9719, lng: 77.6412 },
        isEval: true,
        createdAt: this.now(),
      })
      .returning({ id: users.id });
    await this.audit(u!.id, "demo.start");
    return u!.id;
  }

  /** Eval users are throwaway by design; remove them (and their data, by cascade) after expiry. */
  async purgeExpiredEvalUsers(): Promise<number> {
    const cutoff = new Date(this.now().getTime() - EVAL_TOKEN_TTL_MS);
    const res = await this.db
      .delete(users)
      .where(and(eq(users.isEval, true), lt(users.createdAt, cutoff)))
      .returning({ id: users.id });
    return res.length;
  }

  async purgeExpiredSessions(): Promise<void> {
    await this.db.delete(sessions).where(lt(sessions.expiresAt, this.now()));
  }
}
