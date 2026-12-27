import type { FastifyInstance, FastifyReply } from "fastify";
import { and, desc, eq } from "drizzle-orm";
import { ChatRequest, ConfirmRequest, type ChatEvent } from "@twiggy/contracts";
import type { Genie } from "../../agent/genie.js";
import { conversations } from "../../db/schema.js";
import { AppError, isAppError } from "../../domain/errors.js";
import type { Services } from "../../services/index.js";
import { parse, requireUser, SseStream } from "../support.js";

/**
 * Genie chat over Server-Sent Events. One user turn per request; the stream carries text deltas,
 * the readable tool trace, cart updates, the order preview and the placed order.
 * One turn at a time per user, so two tabs cannot race the consent gate.
 */
export async function genieRoutes(app: FastifyInstance, services: Services, genie: Genie | null): Promise<void> {
  const auth = requireUser(services);
  const busy = new Set<string>();

  const run = async (
    userId: string,
    origin: string | undefined,
    reply: FastifyReply,
    input: { conversationId?: string; message: string; confirmationId?: string; prefs?: ChatRequest["prefs"] },
  ) => {
    if (!genie)
      throw new AppError("GENIE_UNAVAILABLE", "Genie is not configured on this server (no model API key is set).");
    if (busy.has(userId)) throw new AppError("RATE_LIMITED", "Genie is still answering your last message.");
    busy.add(userId);
    const sse = new SseStream(reply, origin);
    const abort = new AbortController();
    sse.onClose(() => abort.abort());
    const emit = (e: ChatEvent) => sse.send(e);
    try {
      const out = await genie.chat(userId, input, emit, abort.signal);
      app.log.info(
        {
          userId,
          tools: out.metrics.toolCalls.length,
          llmCalls: out.metrics.llmCalls,
          tokensIn: out.metrics.inputTokens,
          tokensOut: out.metrics.outputTokens,
          cacheRead: out.metrics.cacheReadTokens,
        },
        "genie turn",
      );
    } catch (e) {
      if (!abort.signal.aborted) {
        const err = isAppError(e) ? e : new AppError("INTERNAL", "Something went wrong. Please try again.");
        if (!isAppError(e)) app.log.error({ err: e }, "genie failure");
        emit({ type: "pose", pose: "error" });
        emit({ type: "error", code: err.code, message: err.message });
        emit({ type: "done" });
      }
    } finally {
      busy.delete(userId);
      sse.close();
    }
  };

  const limit = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  app.post("/api/genie/chat", { preHandler: auth, config: limit }, async (req, reply) => {
    const body = parse(ChatRequest, req.body);
    await run(req.userId!, req.headers.origin, reply, {
      conversationId: body.conversation_id,
      message: body.message,
      prefs: body.prefs,
    });
  });

  /** The Confirm button: places exactly the pending preview, nothing else. */
  app.post("/api/genie/confirm", { preHandler: auth, config: limit }, async (req, reply) => {
    const body = parse(ConfirmRequest, req.body);
    await run(req.userId!, req.headers.origin, reply, {
      conversationId: body.conversation_id,
      message: "Yes, place the order.",
      confirmationId: body.confirmation_id,
    });
  });

  /** The latest conversation, rendered as plain text turns for the chat UI. */
  app.get("/api/genie/conversation", { preHandler: auth }, async (req) => {
    const [c] = await services.db
      .select()
      .from(conversations)
      .where(and(eq(conversations.userId, req.userId!)))
      .orderBy(desc(conversations.updatedAt))
      .limit(1);
    if (!c) return { conversationId: null, turns: [] };
    const turns: { role: "user" | "assistant"; text: string }[] = [];
    for (const m of c.messages as { role: "user" | "assistant"; content: unknown }[]) {
      if (typeof m.content === "string") turns.push({ role: m.role, text: m.content });
      else if (Array.isArray(m.content) && m.role === "assistant") {
        const text = (m.content as { type: string; text?: string }[])
          .filter((b) => b.type === "text")
          .map((b) => b.text ?? "")
          .join("");
        if (text.trim()) turns.push({ role: "assistant", text });
      }
    }
    return { conversationId: c.id, turns: turns.slice(-30) };
  });
}
