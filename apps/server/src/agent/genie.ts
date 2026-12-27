import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { and, eq } from "drizzle-orm";
import type { Allergen, Cart, ChatEvent, Diet, Order, OrderPreview, RestaurantSummary } from "@twiggy/contracts";
import { conversations } from "../db/schema.js";
import { AppError } from "../domain/errors.js";
import { HIGH_VALUE_THRESHOLD } from "../domain/pricing.js";
import { createMcpServer, stricterDiet } from "../mcp/server.js";
import type { Services } from "../services/index.js";
import { isAffirmative, statedAllergens, statedDiet, statedMaxTotal } from "./intent.js";
import type { LlmClient, LlmMessage, LlmTool, LlmTurn } from "./llm.js";
import { customerContext, GENIE_SYSTEM } from "./prompt.js";
import { toolFinishedSummary, toolStartedSummary } from "./summaries.js";

/** Tools the model may call. place_order is deliberately absent: only the consent gate calls it. */
const HIDDEN_FROM_MODEL = new Set(["place_order"]);
/** Keep stored history bounded; older turns are dropped from the front in whole exchanges. */
const MAX_STORED_MESSAGES = 60;

const LIMIT_MESSAGES = {
  disabled: "Genie is switched off right now. You can still browse, order and track your orders as usual.",
  user_daily:
    "You've reached today's Genie limit. Browsing, your cart, checkout and order tracking all still work, and I'll be back tomorrow.",
  global_daily:
    "Genie is taking a short break because it's very busy today. You can still browse and order as usual, and tracking keeps working.",
} as const;

export interface ConversationState {
  pending?: {
    confirmationId: string;
    total: number;
    requiresHighValueAck: boolean;
    /** Set after the first yes on a high-value order; the second yes then places it. */
    firstYesAt?: string;
  };
  extraAllergens?: Allergen[];
  diet?: Diet;
  maxTotal?: number;
}

export interface TurnMetrics {
  toolCalls: { name: string; ok: boolean; ms: number }[];
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  placedOrderId?: string;
}

type Emit = (e: ChatEvent) => void;

/** Tool arguments for the visible JSON trace; confirmation ids are masked (they are capabilities). */
function traceInput(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) out[k] = k === "confirmation_id" && typeof v === "string" ? "cnf_•••" : v;
  return out;
}

/** What the model received from the tool, trimmed for the trace. */
function traceOutput(content: string): string {
  const masked = content.replace(/cnf_[A-Za-z0-9_-]+/g, "cnf_•••");
  return masked.length > 1500 ? `${masked.slice(0, 1500)}…` : masked;
}

function resultJson(r: CallToolResult): { ok: boolean; data: Record<string, unknown>; text: string } {
  const text = r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  if (r.isError) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: { code: "INTERNAL", message: text } };
    }
    return { ok: false, data, text };
  }
  return { ok: true, data: (r.structuredContent ?? {}) as Record<string, unknown>, text };
}

/**
 * Genie: Claude with Twiggy's MCP tools, plus a consent gate in code.
 *
 * The model plans and talks; the code decides. The model never sees place_order, cannot set
 * acknowledge_high_value, and every tool goes through the same MCP server external clients use,
 * with the same policy checks. An order is placed only when the customer's own next message is a
 * clear yes (or they press Confirm) for the exact preview that is pending.
 */
export class Genie {
  constructor(
    private readonly services: Services,
    private readonly llm: LlmClient,
    private readonly log: (fields: Record<string, unknown>, msg: string) => void = () => {},
  ) {}

  private async loadConversation(userId: string, conversationId?: string) {
    if (conversationId) {
      const [c] = await this.services.db
        .select()
        .from(conversations)
        .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
      if (c) return c;
    }
    const [c] = await this.services.db.insert(conversations).values({ userId }).returning();
    return c!;
  }

  private async save(id: string, messages: LlmMessage[], state: ConversationState) {
    let trimmed = messages;
    if (trimmed.length > MAX_STORED_MESSAGES) {
      // Cut at a plain user text message so tool_use / tool_result pairs are never split.
      let start = trimmed.length - MAX_STORED_MESSAGES;
      while (
        start < trimmed.length &&
        !(trimmed[start]!.role === "user" && typeof trimmed[start]!.content === "string")
      )
        start++;
      trimmed = trimmed.slice(start);
    }
    await this.services.db
      .update(conversations)
      .set({ messages: trimmed, state: state as Record<string, unknown>, updatedAt: this.services.now() })
      .where(eq(conversations.id, id));
  }

  private async connect(userId: string, state: ConversationState) {
    const server = createMcpServer(this.services, userId, { extraAllergens: state.extraAllergens, diet: state.diet });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    const client = new Client({ name: "genie", version: "1.0.0" });
    await client.connect(clientT);
    const close = async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    };
    return { client, close };
  }

  private async modelTools(client: Client): Promise<LlmTool[]> {
    const { tools } = await client.listTools();
    const out: LlmTool[] = tools
      .filter((t) => !HIDDEN_FROM_MODEL.has(t.name))
      .map((t) => {
        const schema = structuredClone(t.inputSchema) as { properties?: Record<string, unknown>; required?: string[] };
        // The high-value acknowledgement belongs to the customer, not the model.
        if (t.name === "preview_order" && schema.properties) delete schema.properties.acknowledge_high_value;
        return {
          name: t.name,
          description: t.description ?? t.name,
          input_schema: schema as { type: "object"; properties?: Record<string, unknown> },
        };
      });
    const last = out[out.length - 1];
    if (last && "input_schema" in last) (last as { cache_control?: unknown }).cache_control = { type: "ephemeral" };
    return out;
  }

  /** Items in the cart, or an order not yet delivered: the customer is mid-way through ordering. */
  private async orderInProgress(ctx: Awaited<ReturnType<Services["users"]["context"]>>): Promise<boolean> {
    const cart = await this.services.commerce.getCart(ctx);
    if (cart.itemCount > 0) return true;
    const recent = await this.services.commerce.listOrders(ctx, 3);
    return recent.some((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED");
  }

  /** Called by the consent gate only. */
  private async placeConfirmed(
    client: Client,
    state: ConversationState,
    emit: Emit,
    metrics: TurnMetrics,
  ): Promise<{ text: string; order?: Order }> {
    const pending = state.pending!;
    let confirmationId = pending.confirmationId;
    if (pending.requiresHighValueAck) {
      // Second, separate yes received: re-preview with the acknowledgement, then place.
      const t0 = Date.now();
      const re = resultJson(
        (await client.callTool({
          name: "preview_order",
          arguments: { acknowledge_high_value: true },
        })) as CallToolResult,
      );
      metrics.toolCalls.push({ name: "preview_order", ok: re.ok, ms: Date.now() - t0 });
      if (!re.ok) {
        state.pending = undefined;
        return {
          text: `I couldn't confirm that: ${(re.data.error as { message?: string })?.message ?? "please try again"}.`,
        };
      }
      const preview = re.data as unknown as OrderPreview;
      if (preview.cart.price.total !== pending.total) {
        state.pending = undefined;
        return { text: "The total changed since you confirmed, so I haven't placed it. Want me to preview it again?" };
      }
      confirmationId = preview.confirmationId;
    }
    emit({
      type: "tool_started",
      id: "consent",
      name: "place_order",
      summary: "Placing your confirmed order",
      input: traceInput({ confirmation_id: confirmationId }),
    });
    const t0 = Date.now();
    const placed = resultJson(
      (await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: confirmationId },
      })) as CallToolResult,
    );
    metrics.toolCalls.push({ name: "place_order", ok: placed.ok, ms: Date.now() - t0 });
    state.pending = undefined;
    if (!placed.ok) {
      const err = placed.data.error as { code?: string; message?: string } | undefined;
      emit({
        type: "tool_finished",
        id: "consent",
        name: "place_order",
        ok: false,
        summary: err?.message ?? "Could not place the order",
      });
      return { text: `I couldn't place it: ${err?.message ?? "something went wrong"}` };
    }
    const order = (placed.data as { order: Order }).order;
    metrics.placedOrderId = order.id;
    emit({
      type: "tool_finished",
      id: "consent",
      name: "place_order",
      ok: true,
      summary: `Order ${order.id} placed`,
      output: traceOutput(JSON.stringify({ order: { id: order.id, status: order.status, total: order.price.total } })),
      ms: Date.now() - t0,
    });
    emit({ type: "order", order });
    const cart = resultJson((await client.callTool({ name: "view_cart", arguments: {} })) as CallToolResult);
    if (cart.ok) emit({ type: "cart", cart: (cart.data as { cart: Cart }).cart });
    return {
      text: `Done! Your order from ${order.restaurant.name} is placed: ₹${order.price.total}, arriving in about ${order.etaMinutesRemaining} minutes. I'll keep you posted here.`,
      order,
    };
  }

  async chat(
    userId: string,
    input: {
      conversationId?: string;
      message: string;
      confirmationId?: string;
      /** App-wide toggles for this turn only: VEG tightens the diet guard, Healthy steers picks. */
      prefs?: { veg?: boolean; healthy?: boolean };
    },
    emit: Emit,
    signal?: AbortSignal,
  ): Promise<{ conversationId: string; metrics: TurnMetrics; reply: string }> {
    const convo = await this.loadConversation(userId, input.conversationId);
    emit({ type: "conversation", conversationId: convo.id });
    const messages = [...(convo.messages as LlmMessage[])];
    const state = { ...(convo.state as ConversationState) };
    const metrics: TurnMetrics = {
      toolCalls: [],
      llmCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    const hadPending = Boolean(state.pending);
    // Tighten (never loosen) limits from the customer's own words.
    const allergens = statedAllergens(input.message);
    if (allergens.length) state.extraAllergens = [...new Set([...(state.extraAllergens ?? []), ...allergens])];
    const diet = statedDiet(input.message);
    if (diet) state.diet = stricterDiet(state.diet ?? "nonveg", diet);
    const maxTotal = statedMaxTotal(input.message);
    if (maxTotal) state.maxTotal = maxTotal;

    // The VEG toggle tightens the diet for this turn (enforced by the same guard); it is not saved,
    // so switching it off later works.
    const turnState = input.prefs?.veg ? { ...state, diet: stricterDiet(state.diet ?? "nonveg", "veg") } : state;
    const { client, close } = await this.connect(userId, turnState);
    try {
      // ---- consent gate --------------------------------------------------------------------------
      if (state.pending) {
        const pending = state.pending;
        const buttonOk = input.confirmationId !== undefined && input.confirmationId === pending.confirmationId;
        const textOk = input.confirmationId === undefined && isAffirmative(input.message);
        if (buttonOk || textOk) {
          if (pending.requiresHighValueAck && !pending.firstYesAt) {
            pending.firstYesAt = this.services.now().toISOString();
            const text = `Just to be sure: this order is ₹${pending.total}, above ₹${HIGH_VALUE_THRESHOLD}. Reply "yes" once more to place it, or tell me what to change.`;
            emit({ type: "pose", pose: "waiting" });
            emit({ type: "text_delta", text });
            messages.push({ role: "user", content: input.message }, { role: "assistant", content: text });
            await this.save(convo.id, messages, state);
            emit({ type: "done" });
            return { conversationId: convo.id, metrics, reply: text };
          }
          emit({ type: "pose", pose: "thinking" });
          const result = await this.placeConfirmed(client, state, emit, metrics);
          emit({ type: "pose", pose: result.order ? "success" : "error" });
          emit({ type: "text_delta", text: result.text });
          messages.push({ role: "user", content: input.message }, { role: "assistant", content: result.text });
          await this.save(convo.id, messages, state);
          emit({ type: "done" });
          return { conversationId: convo.id, metrics, reply: result.text };
        }
        if (input.confirmationId !== undefined) {
          throw new AppError("CONFIRMATION_INVALID", "That preview is no longer current. Ask Genie to preview again.");
        }
        // Anything other than a clear yes goes back to editing; the old preview is void.
        state.pending = undefined;
      } else if (input.confirmationId !== undefined) {
        throw new AppError("CONFIRMATION_INVALID", "There is no order waiting for confirmation.");
      }

      // ---- spend guardrail -----------------------------------------------------------------------
      // Placing a confirmed order (above) and tracking never use the model, so they are never
      // limited. An order in progress unlocks a grace allowance so Genie can finish it.
      const ctx = await this.services.users.context(userId);
      const decision = await this.services.usage.check(userId, hadPending || (await this.orderInProgress(ctx)));
      if (!decision.allowed) {
        const text = LIMIT_MESSAGES[decision.reason];
        emit({ type: "pose", pose: "idle" });
        emit({ type: "text_delta", text });
        messages.push({ role: "user", content: input.message }, { role: "assistant", content: text });
        await this.save(convo.id, messages, state);
        emit({ type: "done" });
        return { conversationId: convo.id, metrics, reply: text };
      }

      // ---- model loop ----------------------------------------------------------------------------
      const tools = await this.modelTools(client);
      const system = [
        { type: "text" as const, text: GENIE_SYSTEM, cache_control: { type: "ephemeral" as const } },
        {
          type: "text" as const,
          text: customerContext({
            name: ctx.name,
            city: ctx.city,
            diet: stricterDiet(ctx.diet, turnState.diet),
            allergens: [...new Set([...ctx.allergens, ...(state.extraAllergens ?? [])])],
            budget: ctx.budget,
            deliverTo: ctx.deliverTo,
            maxTotal: state.maxTotal,
            now: this.services.now(),
            healthy: input.prefs?.healthy,
          }),
        },
      ];
      messages.push({ role: "user", content: input.message });
      emit({ type: "pose", pose: "thinking" });

      let reply = "";
      let toolCalls = 0;
      const maxCalls = this.services.config.GENIE_MAX_TOOL_CALLS;
      for (let round = 0; round < maxCalls + 2; round++) {
        let turn: LlmTurn;
        let streamed = "";
        try {
          turn = await this.llm.turn({ system, messages, tools, signal }, (d) => {
            streamed += d;
            emit({ type: "text_delta", text: d });
          });
        } catch (e) {
          if (signal?.aborted) throw e;
          // Log what the provider said (status, type, message); never request headers or keys.
          const err = e as {
            status?: number;
            error?: { error?: { type?: string; message?: string } };
            message?: string;
          };
          this.log(
            {
              status: err.status,
              type: err.error?.error?.type,
              detail: String(err.error?.error?.message ?? err.message ?? "").replace(
                /sk-ant-[\w-]+|gsk_[\w-]+|AIza[\w-]+/g,
                "[REDACTED]",
              ),
            },
            "genie model call failed",
          );
          // Account problems (billing, key, permissions) won't fix themselves in a moment.
          const offline =
            err.status === 401 || err.status === 403 || /credit balance|billing/i.test(err.error?.error?.message ?? "");
          throw new AppError(
            "GENIE_UNAVAILABLE",
            offline
              ? "Genie is offline for now. You can still browse restaurants and order as usual; your offers apply automatically."
              : "Genie is having trouble right now. Please try again in a moment.",
          );
        }
        metrics.llmCalls++;
        await this.services.usage.record(userId, this.llm.model, turn.usage, round === 0 ? 1 : 0);
        metrics.inputTokens += turn.usage.inputTokens;
        metrics.outputTokens += turn.usage.outputTokens;
        metrics.cacheReadTokens += turn.usage.cacheReadTokens;
        metrics.cacheWriteTokens += turn.usage.cacheWriteTokens;
        reply += streamed;

        if (turn.stopReason === "refusal") {
          const text = "Sorry, I can't help with that. I can help you find and order food, though.";
          emit({ type: "text_delta", text });
          messages.push({ role: "assistant", content: text });
          reply = text;
          break;
        }
        const uses = turn.content.filter((b) => b.type === "tool_use");
        if (turn.stopReason !== "tool_use" && uses.length) {
          // Truncated mid tool call (max_tokens): drop the unfinished call so history stays valid.
          const kept = turn.content.filter((b) => b.type !== "tool_use");
          messages.push({
            role: "assistant",
            content: (kept.length ? kept : [{ type: "text", text: streamed || "…" }]) as Exclude<
              LlmMessage["content"],
              undefined
            >,
          });
          break;
        }
        // Keep the model's content unchanged (thinking blocks included) so history stays valid.
        messages.push({ role: "assistant", content: turn.content as Exclude<LlmMessage["content"], undefined> });
        if (turn.stopReason !== "tool_use" || !uses.length) break;
        if (streamed) emit({ type: "text_delta", text: "\n\n" });

        const results: { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }[] = [];
        for (const use of uses) {
          if (use.type !== "tool_use") continue;
          toolCalls++;
          if (toolCalls > maxCalls) {
            results.push({
              type: "tool_result",
              tool_use_id: use.id,
              is_error: true,
              content: "Tool budget for this turn is used up. Reply to the customer now with what you have.",
            });
            continue;
          }
          const args = (use.input ?? {}) as Record<string, unknown>;
          if (use.name === "preview_order") delete args.acknowledge_high_value;
          emit({
            type: "pose",
            pose:
              use.name === "search_restaurants" || use.name === "get_menu"
                ? "searching"
                : use.name.includes("cart") || use.name === "preview_order"
                  ? "cart"
                  : "thinking",
          });
          emit({
            type: "tool_started",
            id: use.id,
            name: use.name,
            summary: toolStartedSummary(use.name, args),
            input: traceInput(args),
          });
          const t0 = Date.now();
          let res: ReturnType<typeof resultJson>;
          if (HIDDEN_FROM_MODEL.has(use.name)) {
            res = {
              ok: false,
              data: {},
              text: JSON.stringify({
                error: {
                  code: "FORBIDDEN",
                  message: "Orders are placed by the app after the customer confirms. Ask: 'Shall I place it?'",
                },
              }),
            };
          } else {
            res = resultJson((await client.callTool({ name: use.name, arguments: args })) as CallToolResult);
          }
          let content = res.text;
          metrics.toolCalls.push({ name: use.name, ok: res.ok, ms: Date.now() - t0 });

          if (res.ok && "cart" in res.data && use.name !== "preview_order")
            emit({ type: "cart", cart: res.data.cart as Cart });
          if (res.ok && use.name === "search_restaurants") {
            emit({ type: "suggestions", restaurants: (res.data.restaurants as RestaurantSummary[]).slice(0, 6) });
          }
          if (res.ok && use.name === "preview_order") {
            const preview = res.data as unknown as OrderPreview;
            emit({ type: "cart", cart: preview.cart });
            if (state.maxTotal && preview.cart.price.total > state.maxTotal) {
              // Code-enforced budget: this preview cannot be confirmed.
              content = JSON.stringify({
                error: {
                  code: "OVER_CUSTOMER_LIMIT",
                  message: `Total ₹${preview.cart.price.total} is above the customer's limit of ₹${state.maxTotal}. Do not offer this. Adjust the cart (cheaper dish or fewer items) and preview again, or tell the customer nothing fits.`,
                },
              });
              res = { ...res, ok: false };
            } else {
              state.pending = {
                confirmationId: preview.confirmationId,
                total: preview.cart.price.total,
                requiresHighValueAck: preview.requiresHighValueAck,
              };
              emit({ type: "preview", preview });
              // The model sees the preview but not the capability to use it.
              content = JSON.stringify({ ...preview, confirmationId: "(held by the app until the customer confirms)" });
            }
          }
          emit({
            type: "tool_finished",
            id: use.id,
            name: use.name,
            ok: res.ok,
            summary: toolFinishedSummary(use.name, res.ok, res.data),
            output: traceOutput(content),
            ms: Date.now() - t0,
          });
          results.push({ type: "tool_result", tool_use_id: use.id, content, ...(res.ok ? {} : { is_error: true }) });
        }
        messages.push({ role: "user", content: results });
      }

      emit({ type: "pose", pose: state.pending ? "waiting" : "idle" });
      await this.save(convo.id, messages, state);
      emit({ type: "done" });
      return { conversationId: convo.id, metrics, reply };
    } finally {
      await close();
    }
  }
}
