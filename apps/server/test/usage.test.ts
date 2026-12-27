import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatEvent } from "@twiggy/contracts";
import { Genie } from "../src/agent/genie.js";
import type { LlmClient, LlmRequest, LlmTurn } from "../src/agent/llm.js";
import { estimateCostMicros, istDay } from "../src/services/usage.js";
import { makeTestApp, type TestApp } from "./helpers.js";

/** Each scripted turn reports 100 input + 20 output tokens: about $0.0016 at the fallback price. */
class Scripted implements LlmClient {
  readonly model = "scripted";
  calls = 0;
  constructor(private steps: ((r: LlmRequest) => LlmTurn["content"])[]) {}
  push(...s: ((r: LlmRequest) => LlmTurn["content"])[]) {
    this.steps.push(...s);
  }
  async turn(req: LlmRequest, onText: (d: string) => void): Promise<LlmTurn> {
    this.calls++;
    const content = this.steps.shift()!(req);
    for (const b of content) if (b.type === "text") onText(b.text);
    return {
      content,
      stopReason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  }
}
let n = 0;
const tool =
  (name: string, input: Record<string, unknown> = {}) =>
  () =>
    [{ type: "tool_use", id: `toolu_u${++n}`, name, input, caller: { type: "direct" } }] as never;
const say = (text: string) => () => [{ type: "text", text, citations: null }] as never;

async function chat(genie: Genie, userId: string, message: string, conversationId?: string) {
  const events: ChatEvent[] = [];
  const out = await genie.chat(userId, { message, conversationId }, (e) => events.push(e));
  const text = events
    .filter((e) => e.type === "text_delta")
    .map((e) => (e as { text: string }).text)
    .join("");
  return { ...out, events, text };
}

describe("cost estimates", () => {
  it("prices tokens per model and falls back to the most expensive row", () => {
    expect(
      estimateCostMicros("claude-opus-5-5", {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(4_000_000);
    expect(
      estimateCostMicros("claude-opus-5-5", {
        inputTokens: 0,
        outputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(20_000);
    expect(
      estimateCostMicros("unknown", { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    ).toBe(1600);
  });
  it("uses the IST calendar day", () => {
    expect(istDay(new Date("2026-12-26T19:00:00Z"))).toBe("2026-12-27"); // 00:30 IST
    expect(istDay(new Date("2026-12-26T18:00:00Z"))).toBe("2026-12-26"); // 23:30 IST
  });
});

describe("daily Genie budget", () => {
  let t: TestApp;
  beforeAll(async () => {
    // Budget is smaller than one turn; grace covers a full order.
    t = await makeTestApp({ env: { GENIE_DAILY_BUDGET_USD: "0.001", GENIE_GRACE_USD: "1" } });
  }, 60_000);
  afterAll(async () => t.close());

  const newUser = async () =>
    (await t.services.users.createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" })).userId;

  it("pauses new conversations once the allowance is used, without calling the model", async () => {
    const llm = new Scripted([say("What are you craving?")]);
    const genie = new Genie(t.services, llm);
    const u = await newUser();
    await chat(genie, u, "hi");
    expect(llm.calls).toBe(1);
    const blocked = await chat(genie, u, "something nice");
    expect(llm.calls).toBe(1);
    expect(blocked.text).toMatch(/today's Genie limit/);
    expect(blocked.text).toMatch(/order tracking all still work/);
  });

  it("lets a customer with an order in progress finish the whole cycle on the grace allowance", async () => {
    const llm = new Scripted([tool("add_to_cart", { dish_id: "D0001" }), say("Added a dosa. Anything else?")]);
    const genie = new Genie(t.services, llm);
    const u = await newUser();
    const first = await chat(genie, u, "a masala dosa");
    // Over the daily allowance now, but the cart has an item: Genie keeps helping.
    llm.push(tool("preview_order"), say("₹309 total. Shall I place it?"));
    const preview = await chat(genie, u, "that's all, preview it", first.conversationId);
    expect(preview.events.some((e) => e.type === "preview")).toBe(true);
    // The yes is handled by the consent gate: no model call, never limited.
    const calls = llm.calls;
    const yes = await chat(genie, u, "yes", first.conversationId);
    expect(llm.calls).toBe(calls);
    const order = yes.events.find((e) => e.type === "order") as Extract<ChatEvent, { type: "order" }>;
    expect(order.order.status).toBe("PLACED");
    // Tracking questions while the order is undelivered still get answers.
    llm.push(tool("track_order", { order_id: order.order.id }), say("It's being prepared."));
    const track = await chat(genie, u, "where is my order?", first.conversationId);
    expect(track.text).toMatch(/prepared/);
    // Delivery itself needs no model at all.
    t.clock.advance(3 * 3600_000);
    const ctx = await t.services.users.context(u);
    expect((await t.services.commerce.track(ctx, order.order.id)).status).toBe("DELIVERED");
    // Order finished and nothing in the cart: new conversations are paused again.
    const after = await chat(genie, u, "anything else?", first.conversationId);
    expect(after.text).toMatch(/today's Genie limit/);
  });

  it("stops even in-progress help once the grace allowance is also used up, but never blocks the yes", async () => {
    const tight = await makeTestApp({ env: { GENIE_DAILY_BUDGET_USD: "0.001", GENIE_GRACE_USD: "0.002" } });
    const llm = new Scripted([
      tool("add_to_cart", { dish_id: "D0001" }),
      tool("preview_order"),
      say("Shall I place it?"),
    ]);
    const genie = new Genie(tight.services, llm);
    const u = (await tight.services.users.createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" })).userId;
    const first = await chat(genie, u, "a masala dosa");
    expect(first.events.some((e) => e.type === "preview")).toBe(true);
    const yes = await chat(genie, u, "yes", first.conversationId);
    expect(yes.events.some((e) => e.type === "order")).toBe(true);
    await tight.close();
  });

  it("has an off switch that leaves ordering untouched", async () => {
    const off = await makeTestApp({ env: { GENIE_ENABLED: "false" } });
    const llm = new Scripted([]);
    const genie = new Genie(off.services, llm);
    const u = (await off.services.users.createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" })).userId;
    const res = await chat(genie, u, "hi");
    expect(llm.calls).toBe(0);
    expect(res.text).toMatch(/switched off/);
    const meta = (await off.app.inject({ method: "GET", url: "/api/meta" })).json();
    expect(meta.genie).toBe(false);
    await off.close();
  });
});

describe("provider account errors", () => {
  it("tells the customer Genie is offline and that ordering still works", async () => {
    const t = await makeTestApp();
    const failing: LlmClient = {
      model: "scripted",
      turn: async () => {
        throw Object.assign(new Error("400"), {
          status: 400,
          error: { error: { type: "invalid_request_error", message: "Your credit balance is too low" } },
        });
      },
    };
    const logged: unknown[] = [];
    const genie = new Genie(t.services, failing, (f) => logged.push(f));
    const u = (await t.services.users.createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" })).userId;
    const err = await genie.chat(u, { message: "hi" }, () => undefined).catch((e: unknown) => e as Error);
    expect((err as Error).message).toMatch(/offline for now/);
    expect(logged).toEqual([expect.objectContaining({ status: 400, type: "invalid_request_error" })]);
    await t.close();
  });
});
