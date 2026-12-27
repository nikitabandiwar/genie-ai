import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "../../mcp/server.js";
import { sha256 } from "../../lib/crypto.js";
import type { Services } from "../../services/index.js";

function jsonRpcError(reply: FastifyReply, status: number, message: string, headers: Record<string, string> = {}) {
  for (const [k, v] of Object.entries(headers)) reply.header(k, v);
  return reply.code(status).send({ jsonrpc: "2.0", error: { code: -32001, message }, id: null });
}

/**
 * Remote MCP endpoint (Streamable HTTP, stateless). Each request is authenticated with the
 * user's bearer token and served by a fresh server bound to that user, so there is no shared
 * session state to leak between users and any instance can serve any request.
 */
export async function mcpRoutes(app: FastifyInstance, services: Services): Promise<void> {
  const authenticate = async (req: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    // DNS-rebinding defence from the MCP spec: browsers send Origin; native clients do not.
    const origin = req.headers.origin;
    if (origin && !services.config.allowedOrigins.includes(origin.replace(/\/$/, ""))) {
      await jsonRpcError(reply, 403, "Origin not allowed");
      return null;
    }
    const header = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(header);
    const userId = m ? await services.users.verifyToken(m[1]!) : null;
    if (!userId) {
      // Points OAuth-capable clients (claude.ai, ChatGPT) at the discovery document (RFC 9728).
      const metadata = `${services.config.PUBLIC_ORIGIN.replace(/\/$/, "")}/.well-known/oauth-protected-resource`;
      await jsonRpcError(reply, 401, "Missing or invalid bearer token", {
        "WWW-Authenticate": `Bearer realm="twiggy", resource_metadata="${metadata}"${m ? ', error="invalid_token"' : ""}`,
      });
      return null;
    }
    return userId;
  };

  app.post(
    "/mcp",
    {
      bodyLimit: 256 * 1024,
      config: {
        rateLimit: {
          max: 240,
          timeWindow: "1 minute",
          keyGenerator: (req: FastifyRequest) => sha256(req.headers.authorization ?? req.ip).slice(0, 32),
        },
      },
    },
    async (req, reply) => {
      const userId = await authenticate(req, reply);
      if (!userId) return reply;
      const server = createMcpServer(services, userId);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: false });
      reply.raw.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      reply.hijack();
      await transport.handleRequest(req.raw, reply.raw, req.body);
    },
  );

  // Stateless server: no standalone server-to-client stream and no sessions to delete.
  const notAllowed = async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = await authenticate(req, reply);
    if (!userId) return reply;
    reply.header("Allow", "POST");
    return jsonRpcError(reply, 405, "Method not allowed. This server is stateless; use POST.");
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
