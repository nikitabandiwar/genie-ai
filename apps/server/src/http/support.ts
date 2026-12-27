import type { FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeAny, z } from "zod";
import { AppError } from "../domain/errors.js";
import type { Services } from "../services/index.js";
import type { UserContext } from "../services/users.js";

export const SESSION_COOKIE = "tw_session";

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const fields = r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new AppError("VALIDATION_ERROR", fields[0]?.message ?? "Invalid input", { fields });
  }
  return r.data;
}

declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
  }
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cookie-authenticated, state-changing requests must come from our own origin. SameSite=Lax
 * already blocks most cross-site requests; this Origin check closes the rest (CSRF defence).
 */
export function assertSameOrigin(req: FastifyRequest, services: Services): void {
  if (!UNSAFE.has(req.method)) return;
  const origin = req.headers.origin;
  const site = req.headers["sec-fetch-site"];
  if (origin) {
    if (!services.config.allowedOrigins.includes(origin.replace(/\/$/, ""))) {
      throw new AppError("FORBIDDEN", "Cross-origin request blocked");
    }
    return;
  }
  if (site && site !== "same-origin" && site !== "none") throw new AppError("FORBIDDEN", "Cross-site request blocked");
}

export function requireUser(services: Services) {
  return async (req: FastifyRequest): Promise<void> => {
    const token = req.cookies[SESSION_COOKIE];
    const userId = token ? await services.users.sessionUser(token) : null;
    if (!userId) throw new AppError("UNAUTHORIZED", "Please sign in");
    assertSameOrigin(req, services);
    req.userId = userId;
  };
}

export async function userContext(services: Services, req: FastifyRequest): Promise<UserContext> {
  if (!req.userId) throw new AppError("UNAUTHORIZED", "Please sign in");
  return services.users.context(req.userId);
}

/** Server-Sent Events writer over a hijacked reply. */
export class SseStream {
  private closed = false;
  private heartbeat: NodeJS.Timeout;

  constructor(
    private readonly reply: FastifyReply,
    private readonly origin: string | undefined,
  ) {
    reply.hijack();
    const headers: Record<string, string> = {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    };
    if (origin) headers["Vary"] = "Origin";
    reply.raw.writeHead(200, headers);
    reply.raw.on("close", () => this.close());
    this.heartbeat = setInterval(() => this.comment("ping"), 15_000);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send(data: unknown, event?: string): void {
    if (this.closed) return;
    this.reply.raw.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
  }

  /** Tells EventSource how long to wait before reconnecting after the stream ends. */
  retry(ms: number): void {
    if (!this.closed) this.reply.raw.write(`retry: ${ms}\n\n`);
  }

  comment(text: string): void {
    if (!this.closed) this.reply.raw.write(`: ${text}\n\n`);
  }

  onClose(fn: () => void): void {
    this.reply.raw.on("close", fn);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.reply.raw.end();
  }
}
