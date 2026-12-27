import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAllowedRedirect } from "../src/services/oauth.js";
import { makeTestApp, ORIGIN, signedInUser, type TestApp } from "./helpers.js";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(async () => t.close());

async function register(body: Record<string, unknown> = {}) {
  return t.app.inject({
    method: "POST",
    url: "/oauth/register",
    payload: { client_name: "Claude", redirect_uris: [REDIRECT], ...body },
  });
}

/** Runs register → authorize → consent → token, the way claude.ai does. */
async function connect() {
  const client = (await register()).json() as { client_id: string };
  const user = await signedInUser(t);
  const { verifier, challenge } = pkce();
  const params = {
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    scope: "twiggy",
    resource: `${ORIGIN}/mcp`,
  };
  const authz = await t.app.inject({ method: "GET", url: `/oauth/authorize?${form(params)}` });
  const approve = await user.req("POST", "/api/oauth/authorize", { ...params, approve: true });
  const redirect = new URL(approve.json().redirect as string);
  const code = redirect.searchParams.get("code")!;
  const tok = await t.app.inject({
    method: "POST",
    url: "/oauth/token",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: form({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: client.client_id,
      code_verifier: verifier,
    }),
  });
  return { client, user, params, authz, redirect, code, verifier, tok };
}

const mcpCall = (token: string) =>
  t.app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_cart", arguments: {} } },
  });

const refresh = (clientId: string, refreshToken: string) =>
  t.app.inject({
    method: "POST",
    url: "/oauth/token",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: form({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }),
  });

describe("discovery", () => {
  it("points MCP clients from a 401 to the metadata, and the metadata to the endpoints", async () => {
    const res = await t.app.inject({ method: "POST", url: "/mcp", payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`,
    );
    const pr = (await t.app.inject({ method: "GET", url: "/.well-known/oauth-protected-resource" })).json();
    expect(pr).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    const as = await t.app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    expect(as.headers["access-control-allow-origin"]).toBe("*");
    expect(as.json()).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
  });
});

describe("registration", () => {
  it("registers public clients and issues secrets only to confidential ones", async () => {
    const pub = (await register()).json();
    expect(pub.client_id).toMatch(/^tc_/);
    expect(pub.client_secret).toBeUndefined();
    const conf = (await register({ token_endpoint_auth_method: "client_secret_post" })).json();
    expect(conf.client_secret).toMatch(/^tcs_/);
  });

  it("refuses unsafe redirect URIs", async () => {
    for (const uri of ["http://evil.example/cb", "javascript:alert(1)", "https://x.example/cb#frag", "not a url"]) {
      const res = await register({ redirect_uris: [uri] });
      expect(res.statusCode, uri).toBe(400);
      expect(res.json().error).toBe("invalid_redirect_uri");
    }
    expect(isAllowedRedirect("http://localhost:6274/oauth/callback")).toBe(true);
    expect(isAllowedRedirect("http://127.0.0.1:33418/cb")).toBe(true);
  });
});

describe("authorization code flow", () => {
  it("connects end to end: consent, code, tokens, and the token works on /mcp", async () => {
    const { authz, redirect, tok } = await connect();
    expect(authz.statusCode).toBe(302);
    expect(authz.headers.location).toMatch(/^\/connect\/authorize\?/);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
    expect(redirect.searchParams.get("state")).toBe("xyz");
    expect(redirect.searchParams.get("iss")).toBe(ORIGIN);
    expect(tok.statusCode).toBe(200);
    expect(tok.headers["cache-control"]).toBe("no-store");
    const body = tok.json();
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "twiggy" });
    expect((await mcpCall(body.access_token)).statusCode).toBe(200);
  });

  it("shows the app name and return address on the consent screen", async () => {
    const client = (await register({ client_name: "ChatGPT" })).json();
    const { challenge } = pkce();
    const info = await t.app.inject({
      method: "POST",
      url: "/api/oauth/authorize/info",
      payload: {
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: "S256",
      },
    });
    expect(info.json()).toEqual({ client: { name: "ChatGPT", redirectHost: "claude.ai" }, scope: "twiggy" });
  });

  it("never redirects to an unregistered address, and reports other errors to the client", async () => {
    const client = (await register()).json();
    const bad = await t.app.inject({
      method: "GET",
      url: `/oauth/authorize?${form({ response_type: "code", client_id: client.client_id, redirect_uri: "https://evil.example/cb" })}`,
    });
    expect(bad.headers.location).toMatch(/^\/connect\/authorize\?error=/);
    const noPkce = await t.app.inject({
      method: "GET",
      url: `/oauth/authorize?${form({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, state: "s" })}`,
    });
    const loc = new URL(noPkce.headers.location as string);
    expect(loc.origin + loc.pathname).toBe(REDIRECT);
    expect(loc.searchParams.get("error")).toBe("invalid_request");
    expect(loc.searchParams.get("state")).toBe("s");
  });

  it("sends a denial back as access_denied", async () => {
    const client = (await register()).json();
    const user = await signedInUser(t);
    const { challenge } = pkce();
    const res = await user.req("POST", "/api/oauth/authorize", {
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "q",
      approve: false,
    });
    expect(new URL(res.json().redirect).searchParams.get("error")).toBe("access_denied");
  });

  it("requires a signed-in user from this site to approve", async () => {
    const res = await t.app.inject({ method: "POST", url: "/api/oauth/authorize", payload: { approve: true } });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a wrong PKCE verifier", async () => {
    const c = await connect();
    // Fresh code, wrong verifier.
    const approve = await c.user.req("POST", "/api/oauth/authorize", { ...c.params, approve: true });
    const code = new URL(approve.json().redirect).searchParams.get("code")!;
    const res = await t.app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: form({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: c.client.client_id,
        code_verifier: pkce().verifier,
      }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_grant");
  });

  it("treats a replayed code as a leak and revokes what it produced", async () => {
    const c = await connect();
    const access = c.tok.json().access_token as string;
    const replay = await t.app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: form({
        grant_type: "authorization_code",
        code: c.code,
        redirect_uri: REDIRECT,
        client_id: c.client.client_id,
        code_verifier: c.verifier,
      }),
    });
    expect(replay.json().error).toBe("invalid_grant");
    expect((await mcpCall(access)).statusCode).toBe(401);
  });

  it("expires codes after two minutes", async () => {
    const client = (await register()).json();
    const user = await signedInUser(t);
    const { verifier, challenge } = pkce();
    const approve = await user.req("POST", "/api/oauth/authorize", {
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      approve: true,
    });
    const code = new URL(approve.json().redirect).searchParams.get("code")!;
    t.clock.advance(121_000);
    const res = await t.app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: form({ grant_type: "authorization_code", code, client_id: client.client_id, code_verifier: verifier }),
    });
    expect(res.json().error).toBe("invalid_grant");
  });
});

describe("refresh, revocation and connected apps", () => {
  it("rotates refresh tokens and revokes the grant when an old one comes back", async () => {
    const c = await connect();
    const first = c.tok.json();
    const r1 = await refresh(c.client.client_id, first.refresh_token);
    expect(r1.statusCode).toBe(200);
    const second = r1.json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await mcpCall(second.access_token)).statusCode).toBe(200);
    // The first refresh token again: someone copied it. Everything from this grant stops working.
    expect((await refresh(c.client.client_id, first.refresh_token)).json().error).toBe("invalid_grant");
    expect((await mcpCall(second.access_token)).statusCode).toBe(401);
    expect((await refresh(c.client.client_id, second.refresh_token)).json().error).toBe("invalid_grant");
  });

  it("will not refresh another client's token", async () => {
    const c = await connect();
    const other = (await register()).json();
    expect((await refresh(other.client_id, c.tok.json().refresh_token)).json().error).toBe("invalid_grant");
  });

  it("revokes through the revocation endpoint", async () => {
    const c = await connect();
    const { access_token, refresh_token } = c.tok.json();
    const res = await t.app.inject({
      method: "POST",
      url: "/oauth/revoke",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: form({ token: refresh_token, client_id: c.client.client_id }),
    });
    expect(res.statusCode).toBe(200);
    expect((await mcpCall(access_token)).statusCode).toBe(401);
  });

  it("lists connected apps for the user and lets them disconnect one", async () => {
    const c = await connect();
    const grants = (await c.user.req("GET", "/api/oauth/grants")).json().grants as { id: string; client: string }[];
    expect(grants).toHaveLength(1);
    expect(grants[0]!.client).toBe("Claude");
    // Connected-app tokens don't clutter the personal token list.
    expect((await c.user.req("GET", "/api/tokens")).json().tokens).toHaveLength(0);
    expect((await c.user.req("DELETE", `/api/oauth/grants/${grants[0]!.id}`)).statusCode).toBe(200);
    expect((await mcpCall(c.tok.json().access_token)).statusCode).toBe(401);
    expect((await c.user.req("GET", "/api/oauth/grants")).json().grants).toHaveLength(0);
  });

  it("authenticates confidential clients with their secret (Basic or form)", async () => {
    const conf = (await register({ token_endpoint_auth_method: "client_secret_basic" })).json();
    const noSecret = await t.app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: form({ grant_type: "refresh_token", refresh_token: "x", client_id: conf.client_id }),
    });
    expect(noSecret.statusCode).toBe(401);
    expect(noSecret.json().error).toBe("invalid_client");
    const basic = Buffer.from(`${conf.client_id}:${conf.client_secret}`).toString("base64");
    const withSecret = await t.app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` },
      payload: form({ grant_type: "refresh_token", refresh_token: "x" }),
    });
    expect(withSecret.json().error).toBe("invalid_grant"); // authenticated; the token itself is bad
  });
});
