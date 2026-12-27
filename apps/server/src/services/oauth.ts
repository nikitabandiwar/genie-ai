import { createHash } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { apiTokens, oauthClients, oauthCodes, oauthGrants } from "../db/schema.js";
import { randomId, randomToken, safeEqual, sha256 } from "../lib/crypto.js";
import type { Users } from "./users.js";

/**
 * OAuth 2.1 authorization server for the MCP endpoint, as the MCP authorization spec describes:
 * dynamic client registration (RFC 7591), authorization code with PKCE S256 only (RFC 7636),
 * refresh token rotation with reuse detection, and revocation (RFC 7009). Access tokens are
 * ordinary Twiggy bearer tokens (hashed in api_tokens), so the MCP server verifies them exactly as
 * it verifies tokens made on the account page.
 */

export const OAUTH_SCOPE = "twiggy";
export const ACCESS_TTL_MS = 3600_000;
export const REFRESH_TTL_MS = 30 * 24 * 3600_000;
export const CODE_TTL_MS = 120_000;

/** RFC 6749 error, rendered as `{ error, error_description }` by the OAuth routes. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
    this.name = "OAuthError";
  }
}

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic";
const AUTH_METHODS: AuthMethod[] = ["none", "client_secret_post", "client_secret_basic"];

export interface ClientInfo {
  id: string;
  name: string;
  redirectUris: string[];
  authMethod: AuthMethod;
}

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  scope?: string;
  resource?: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https anywhere, or plain http only on this machine (desktop and CLI clients). No fragments. */
export function isAllowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && LOOPBACK.has(u.hostname);
}

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export class OAuth {
  constructor(
    private readonly db: Db,
    private readonly users: Users,
    /** The MCP endpoint these tokens are for, e.g. https://twiggy.vercel.app/mcp. */
    readonly resource: string,
    private readonly now: () => Date,
  ) {}

  // ---- registration ------------------------------------------------------------------------
  async register(body: unknown): Promise<Record<string, unknown>> {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string"))
      throw new OAuthError("invalid_redirect_uri", "redirect_uris must list 1 to 10 URLs");
    const bad = (uris as string[]).find((u) => u.length > 2000 || !isAllowedRedirect(u));
    if (bad) throw new OAuthError("invalid_redirect_uri", "Redirect URIs must be https (or http on localhost)");
    const method = (b.token_endpoint_auth_method ?? "none") as AuthMethod;
    if (!AUTH_METHODS.includes(method))
      throw new OAuthError("invalid_client_metadata", "Unsupported token_endpoint_auth_method");
    const grants = (b.grant_types ?? ["authorization_code", "refresh_token"]) as unknown;
    if (
      !Array.isArray(grants) ||
      !grants.every((g) => g === "authorization_code" || g === "refresh_token") ||
      !grants.includes("authorization_code")
    )
      throw new OAuthError("invalid_client_metadata", "Only authorization_code and refresh_token are supported");
    // The name is shown on the consent screen: keep it short and printable.
    const rawName = typeof b.client_name === "string" ? b.client_name : "";
    const name =
      rawName
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, 80) || "Unnamed app";

    const id = randomId("tc_");
    const secret = method === "none" ? null : randomToken("tcs_");
    await this.db.insert(oauthClients).values({
      id,
      name,
      redirectUris: uris as string[],
      secretHash: secret ? sha256(secret) : null,
      authMethod: method,
    });
    return {
      client_id: id,
      client_id_issued_at: Math.floor(this.now().getTime() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: OAUTH_SCOPE,
    };
  }

  async client(id: string | undefined): Promise<ClientInfo | null> {
    if (!id || id.length > 100) return null;
    const [c] = await this.db.select().from(oauthClients).where(eq(oauthClients.id, id));
    return c ? { id: c.id, name: c.name, redirectUris: c.redirectUris, authMethod: c.authMethod as AuthMethod } : null;
  }

  /** Confidential clients prove themselves with their secret; public ones only name themselves. */
  async authenticateClient(clientId: string | undefined, secret: string | undefined): Promise<ClientInfo> {
    const [c] = clientId ? await this.db.select().from(oauthClients).where(eq(oauthClients.id, clientId)) : [];
    if (!c) throw new OAuthError("invalid_client", "Unknown client", 401);
    if (c.secretHash && !(secret && safeEqual(sha256(secret), c.secretHash)))
      throw new OAuthError("invalid_client", "Client authentication failed", 401);
    return { id: c.id, name: c.name, redirectUris: c.redirectUris, authMethod: c.authMethod as AuthMethod };
  }

  // ---- authorization -------------------------------------------------------------------------
  /**
   * Check an authorization request. A bad client or redirect URI must never redirect (that would
   * make us an open redirector), so those throw with `redirect: false`; everything else can be
   * reported back to the client's redirect URI.
   */
  async checkAuthorize(p: AuthorizeParams): Promise<{ client: ClientInfo; redirectUri: string; scope: string }> {
    const client = await this.client(p.client_id);
    if (!client) throw Object.assign(new OAuthError("invalid_client", "Unknown app"), { redirect: false });
    const redirectUri = p.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : "");
    if (!client.redirectUris.includes(redirectUri))
      throw Object.assign(new OAuthError("invalid_request", "This sign-in link has an unregistered return address"), {
        redirect: false,
      });
    const fail = (error: string, description: string) =>
      Object.assign(new OAuthError(error, description), { redirect: true, redirectUri, state: p.state });
    if (p.response_type !== "code") throw fail("unsupported_response_type", "Only response_type=code is supported");
    if (!p.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge))
      throw fail("invalid_request", "PKCE code_challenge is required");
    if ((p.code_challenge_method ?? "plain") !== "S256")
      throw fail("invalid_request", "code_challenge_method must be S256");
    if (p.resource && p.resource.replace(/\/$/, "") !== this.resource)
      throw fail("invalid_target", "This server only issues tokens for its MCP endpoint");
    const scopes = (p.scope ?? OAUTH_SCOPE).split(" ").filter(Boolean);
    if (scopes.some((s) => s !== OAUTH_SCOPE)) throw fail("invalid_scope", `Supported scope: ${OAUTH_SCOPE}`);
    return { client, redirectUri, scope: OAUTH_SCOPE };
  }

  /** The signed-in user approved: issue a single-use code and build the redirect back. */
  async approve(userId: string, p: AuthorizeParams, issuer: string): Promise<string> {
    const { client, redirectUri, scope } = await this.checkAuthorize(p);
    const code = randomToken("toc_");
    await this.db.insert(oauthCodes).values({
      codeHash: sha256(code),
      clientId: client.id,
      userId,
      redirectUri,
      codeChallenge: p.code_challenge!,
      scope,
      expiresAt: new Date(this.now().getTime() + CODE_TTL_MS),
    });
    await this.users.audit(userId, "oauth.approve", { clientId: client.id, client: client.name });
    return withParams(redirectUri, { code, state: p.state, iss: issuer });
  }

  denyRedirect(redirectUri: string, state: string | undefined, issuer: string): string {
    return withParams(redirectUri, {
      error: "access_denied",
      error_description: "The user declined",
      state,
      iss: issuer,
    });
  }

  // ---- tokens --------------------------------------------------------------------------------
  async exchangeCode(
    client: ClientInfo,
    f: { code?: string; redirect_uri?: string; code_verifier?: string },
  ): Promise<TokenResponse> {
    if (!f.code || !f.code_verifier) throw new OAuthError("invalid_request", "code and code_verifier are required");
    const now = this.now();
    const hash = sha256(f.code);
    // Claim the code atomically: of two concurrent redemptions, exactly one wins.
    const [row] = await this.db
      .update(oauthCodes)
      .set({ usedAt: now })
      .where(and(eq(oauthCodes.codeHash, hash), isNull(oauthCodes.usedAt)))
      .returning();
    if (!row) {
      // A replayed code means it leaked: revoke whatever it produced.
      const [used] = await this.db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, hash));
      if (used?.grantId) await this.revokeGrantById(used.grantId);
      throw new OAuthError("invalid_grant", "Invalid or already used authorization code");
    }
    if (row.expiresAt < now) throw new OAuthError("invalid_grant", "Authorization code expired");
    if (row.clientId !== client.id) throw new OAuthError("invalid_grant", "Code was issued to another client");
    if ((f.redirect_uri ?? row.redirectUri) !== row.redirectUri)
      throw new OAuthError("invalid_grant", "redirect_uri does not match the authorization request");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(f.code_verifier) || !safeEqual(s256(f.code_verifier), row.codeChallenge))
      throw new OAuthError("invalid_grant", "PKCE verification failed");

    const refresh = randomToken("tor_");
    const [grant] = await this.db
      .insert(oauthGrants)
      .values({
        clientId: client.id,
        userId: row.userId,
        scope: row.scope,
        refreshHash: sha256(refresh),
        refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
        lastUsedAt: now,
      })
      .returning({ id: oauthGrants.id });
    await this.db.update(oauthCodes).set({ grantId: grant!.id }).where(eq(oauthCodes.codeHash, hash));
    return this.issueAccess(row.userId, grant!.id, client.name, refresh, row.scope);
  }

  async refresh(client: ClientInfo, f: { refresh_token?: string }): Promise<TokenResponse> {
    if (!f.refresh_token) throw new OAuthError("invalid_request", "refresh_token is required");
    const now = this.now();
    const hash = sha256(f.refresh_token);
    const next = randomToken("tor_");
    // Rotate atomically; the old token is remembered so a second use can be detected.
    const [grant] = await this.db
      .update(oauthGrants)
      .set({ refreshHash: sha256(next), previousRefreshHash: hash, lastUsedAt: now })
      .where(and(eq(oauthGrants.refreshHash, hash), isNull(oauthGrants.revokedAt)))
      .returning();
    if (!grant) {
      const [reused] = await this.db.select().from(oauthGrants).where(eq(oauthGrants.previousRefreshHash, hash));
      if (reused) await this.revokeGrantById(reused.id);
      throw new OAuthError("invalid_grant", "Invalid refresh token");
    }
    if (grant.clientId !== client.id) {
      await this.revokeGrantById(grant.id);
      throw new OAuthError("invalid_grant", "Refresh token was issued to another client");
    }
    if (grant.refreshExpiresAt < now) throw new OAuthError("invalid_grant", "Refresh token expired");
    return this.issueAccess(grant.userId, grant.id, client.name, next, grant.scope);
  }

  private async issueAccess(
    userId: string,
    grantId: string,
    clientName: string,
    refresh: string,
    scope: string,
  ): Promise<TokenResponse> {
    const { token, id } = await this.users.issueToken(userId, `${clientName} (connected app)`, ACCESS_TTL_MS);
    await this.db.update(apiTokens).set({ grantId }).where(eq(apiTokens.id, id));
    return {
      access_token: token,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refresh,
      scope,
    };
  }

  /** RFC 7009: revoking either token ends the whole grant. Unknown tokens are not an error. */
  async revoke(client: ClientInfo, token: string | undefined): Promise<void> {
    if (!token) return;
    const hash = sha256(token);
    const [g] = await this.db
      .select({ id: oauthGrants.id, clientId: oauthGrants.clientId })
      .from(oauthGrants)
      .where(eq(oauthGrants.refreshHash, hash));
    if (g && g.clientId === client.id) return this.revokeGrantById(g.id);
    const [t] = await this.db
      .select({ grantId: apiTokens.grantId })
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hash));
    if (t?.grantId) {
      const [owner] = await this.db
        .select({ clientId: oauthGrants.clientId })
        .from(oauthGrants)
        .where(eq(oauthGrants.id, t.grantId));
      if (owner?.clientId === client.id) await this.revokeGrantById(t.grantId);
    }
  }

  private async revokeGrantById(grantId: string): Promise<void> {
    const now = this.now();
    await this.db.update(oauthGrants).set({ revokedAt: now }).where(eq(oauthGrants.id, grantId));
    await this.db
      .update(apiTokens)
      .set({ revokedAt: now })
      .where(and(eq(apiTokens.grantId, grantId), isNull(apiTokens.revokedAt)));
  }

  // ---- connected apps (account page) ---------------------------------------------------------
  async listGrants(userId: string) {
    return this.db
      .select({
        id: oauthGrants.id,
        client: oauthClients.name,
        createdAt: oauthGrants.createdAt,
        lastUsedAt: oauthGrants.lastUsedAt,
      })
      .from(oauthGrants)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .where(and(eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
  }

  async revokeGrant(userId: string, grantId: string): Promise<boolean> {
    const [g] = await this.db
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
    if (!g) return false;
    await this.revokeGrantById(g.id);
    await this.users.audit(userId, "oauth.revoke", { grantId });
    return true;
  }

  /** Housekeeping: expired codes and long-dead grants. */
  async purgeExpired(): Promise<void> {
    const now = this.now();
    await this.db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, new Date(now.getTime() - 3600_000)));
    await this.db
      .delete(oauthGrants)
      .where(
        or(
          lt(oauthGrants.refreshExpiresAt, now),
          lt(oauthGrants.revokedAt, new Date(now.getTime() - 7 * 24 * 3600_000)),
        ),
      );
  }
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

function withParams(uri: string, params: Record<string, string | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}
