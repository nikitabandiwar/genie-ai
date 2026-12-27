import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { OAuthError, OAUTH_SCOPE, type AuthorizeParams, type ClientInfo } from "../../services/oauth.js";
import type { Services } from "../../services/index.js";
import { parse, requireUser } from "../support.js";

/**
 * OAuth endpoints that let claude.ai, ChatGPT and other MCP clients connect with "Sign in with
 * Twiggy" instead of a pasted token. Discovery (RFC 8414, RFC 9728), registration (RFC 7591),
 * authorize (redirects to the consent screen in the web app), token and revoke.
 */

/** Where the consent screen lives in the web app (outside /oauth, which is served by the API). */
export const CONSENT_PATH = "/connect/authorize";

const AUTHORIZE_KEYS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;

function pickAuthorize(src: Record<string, unknown>): AuthorizeParams {
  const out: Record<string, string> = {};
  for (const k of AUTHORIZE_KEYS) {
    const v = src[k];
    if (typeof v === "string" && v.length <= 2048) out[k] = v;
  }
  return out;
}

function sendOAuthError(reply: FastifyReply, e: unknown) {
  if (e instanceof OAuthError) {
    if (e.status === 401) reply.header("WWW-Authenticate", 'Basic realm="twiggy"');
    return reply.code(e.status).send({ error: e.error, error_description: e.description });
  }
  throw e;
}

/** Client credentials from HTTP Basic (RFC 6749 2.3.1) or the form body. */
function clientCredentials(req: FastifyRequest, body: Record<string, string>) {
  const basic = /^Basic\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (basic) {
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0)
      return {
        id: decodeURIComponent(decoded.slice(0, i)),
        secret: decodeURIComponent(decoded.slice(i + 1)),
      };
  }
  return { id: body.client_id, secret: body.client_secret };
}

export async function oauthRoutes(app: FastifyInstance, services: Services): Promise<void> {
  const issuer = services.config.PUBLIC_ORIGIN.replace(/\/$/, "");
  const auth = requireUser(services);

  // Token and revoke requests are form-encoded (RFC 6749); parse them in this scope only.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 16 * 1024 },
    (_r, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    },
  );

  // Discovery and token endpoints are called by other sites' code without cookies, so they allow
  // any origin; they never read the session cookie, so this grants nothing to a browser page.
  const publicCors = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Headers", "authorization, content-type, mcp-protocol-version");
    reply.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    reply.header("Access-Control-Max-Age", "600");
    if (req.method === "OPTIONS") return reply.code(204).send();
  };
  const PUBLIC = [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
    "/oauth/register",
    "/oauth/token",
    "/oauth/revoke",
  ];
  for (const url of PUBLIC) app.options(url, publicCors);

  // ---- discovery ---------------------------------------------------------------------------
  const resourceMetadata = async (req: FastifyRequest, reply: FastifyReply) => {
    await publicCors(req, reply);
    return {
      resource: services.oauth.resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: [OAUTH_SCOPE],
      resource_name: "Twiggy food ordering",
      resource_documentation: `${issuer}/`,
    };
  };
  app.get("/.well-known/oauth-protected-resource", resourceMetadata);
  app.get("/.well-known/oauth-protected-resource/mcp", resourceMetadata);

  const serverMetadata = async (req: FastifyRequest, reply: FastifyReply) => {
    await publicCors(req, reply);
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: [OAUTH_SCOPE],
      authorization_response_iss_parameter_supported: true,
    };
  };
  app.get("/.well-known/oauth-authorization-server", serverMetadata);
  app.get("/.well-known/openid-configuration", serverMetadata);

  // ---- registration ------------------------------------------------------------------------
  app.post(
    "/oauth/register",
    { bodyLimit: 16 * 1024, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      await publicCors(req, reply);
      try {
        const client = await services.oauth.register(req.body);
        reply.header("Cache-Control", "no-store");
        return reply.code(201).send(client);
      } catch (e) {
        return sendOAuthError(reply, e);
      }
    },
  );

  // ---- authorize: validate, then hand over to the consent screen in the web app ------------
  app.get("/oauth/authorize", async (req, reply) => {
    const p = pickAuthorize(req.query as Record<string, unknown>);
    try {
      await services.oauth.checkAuthorize(p);
    } catch (e) {
      const err = e as OAuthError & { redirect?: boolean; redirectUri?: string; state?: string };
      if (err.redirect && err.redirectUri) {
        const u = new URL(err.redirectUri);
        u.searchParams.set("error", err.error);
        u.searchParams.set("error_description", err.description);
        if (err.state) u.searchParams.set("state", err.state);
        u.searchParams.set("iss", issuer);
        return reply.redirect(u.toString());
      }
      // Never redirect to an unverified address; show the problem in the web app instead.
      const q = new URLSearchParams({ error: err.description ?? "Invalid sign-in request" });
      return reply.redirect(`${CONSENT_PATH}?${q.toString()}`);
    }
    return reply.redirect(`${CONSENT_PATH}?${new URLSearchParams(p as Record<string, string>).toString()}`);
  });

  // ---- consent API for the web app (session + same origin) ---------------------------------
  app.post("/api/oauth/authorize/info", async (req) => {
    const p = pickAuthorize((req.body ?? {}) as Record<string, unknown>);
    try {
      const { client, redirectUri } = await services.oauth.checkAuthorize(p);
      return { client: { name: client.name, redirectHost: new URL(redirectUri).host }, scope: OAUTH_SCOPE };
    } catch (e) {
      if (e instanceof OAuthError) return { error: e.description };
      throw e;
    }
  });

  app.post("/api/oauth/authorize", { preHandler: auth }, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const p = pickAuthorize(body);
    const approve = body.approve === true;
    reply.header("Cache-Control", "no-store");
    try {
      if (approve) return { redirect: await services.oauth.approve(req.userId!, p, issuer) };
      const { redirectUri } = await services.oauth.checkAuthorize(p);
      return { redirect: services.oauth.denyRedirect(redirectUri, p.state, issuer) };
    } catch (e) {
      if (e instanceof OAuthError)
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR", message: e.description } });
      throw e;
    }
  });

  app.get("/api/oauth/grants", { preHandler: auth }, async (req) => ({
    grants: await services.oauth.listGrants(req.userId!),
  }));
  app.delete("/api/oauth/grants/:id", { preHandler: auth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const ok = await services.oauth.revokeGrant(req.userId!, id);
    if (!ok) return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Connected app not found" } });
    return { ok: true };
  });

  // ---- token and revocation ----------------------------------------------------------------
  const tokenLimit = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };
  app.post("/oauth/token", tokenLimit, async (req, reply) => {
    await publicCors(req, reply);
    reply.header("Cache-Control", "no-store");
    reply.header("Pragma", "no-cache");
    const body = (req.body ?? {}) as Record<string, string>;
    try {
      const cred = clientCredentials(req, body);
      const client: ClientInfo = await services.oauth.authenticateClient(cred.id, cred.secret);
      if (body.grant_type === "authorization_code") return await services.oauth.exchangeCode(client, body);
      if (body.grant_type === "refresh_token") return await services.oauth.refresh(client, body);
      throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
    } catch (e) {
      return sendOAuthError(reply, e);
    }
  });

  app.post("/oauth/revoke", tokenLimit, async (req, reply) => {
    await publicCors(req, reply);
    const body = (req.body ?? {}) as Record<string, string>;
    try {
      const cred = clientCredentials(req, body);
      const client = await services.oauth.authenticateClient(cred.id, cred.secret);
      await services.oauth.revoke(client, body.token);
      return reply.code(200).send({});
    } catch (e) {
      return sendOAuthError(reply, e);
    }
  });
}
