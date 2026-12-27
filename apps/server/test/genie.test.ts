import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatEvent } from "@twiggy/contracts";
import { Genie } from "../src/agent/genie.js";
import type { LlmClient, LlmRequest, LlmTurn } from "../src/agent/llm.js";
import { makeTestApp, type TestApp } from "./helpers.js";

/**
 * A scripted stand-in for Claude: each step inspects the request and returns the next turn.
 * Lets us test the real loop, real MCP tools and the consent gate deterministically and for free.
 */
type Step = (req: LlmRequest) => Partial<LlmTurn> & { content: LlmTurn["content"] };
class ScriptedLlm implements LlmClient {
  readonly model = "scripted";
  requests: LlmRequest[] = [];
  constructor(private steps: Step[]) {}
  push(...steps: Step[]) {
    this.steps.push(...steps);
  }
  async turn(req: LlmRequest, onText: (d: string) => void): Promise<LlmTurn> {
    this.requests.push(structuredClone(req));
    const step = this.steps.shift();
    if (!step) throw new Error("script exhausted");
    const out = step(req);
    for (const b of out.content) if (b.type === "text") onText(b.text);
    return {
      stopReason: out.stopReason ?? (out.content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      content: out.content,
    };
  }
}

let n = 0;
const tool =
  (name: string, input: Record<string, unknown> = {}): Step =>
  () => ({
    content: [{ type: "tool_use", id: `toolu_${++n}`, name, input, caller: { type: "direct" } } as never],
  });
const say =
  (text: string): Step =>
  () => ({ content: [{ type: "text", text, citations: null } as never] });

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 60_000);
afterAll(async () => t.close());

async function evalUser(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens?: string[];
  city?: string;
  budget?: number;
}) {
  const { userId } = await t.services.users.createEvalUser({
    diet: profile.diet,
    allergens: profile.allergens ?? [],
    city: profile.city ?? "Bengaluru",
    budget: profile.budget,
  });
  return userId;
}

async function run(genie: Genie, userId: string, message: string, conversationId?: string, confirmationId?: string) {
  const events: ChatEvent[] = [];
  const out = await genie.chat(userId, { message, conversationId, confirmationId }, (e) => events.push(e));
  return {
    ...out,
    events,
    text: events
      .filter((e) => e.type === "text_delta")
      .map((e) => (e as { text: string }).text)
      .join(""),
  };
}

describe("Genie agent and consent gate", () => {
  it("never offers place_order or the high-value flag to the model", async () => {
    const llm = new ScriptedLlm([say("What are you in the mood for: dosa, biryani or chaat?")]);
    const genie = new Genie(t.services, llm);
    const res = await run(genie, await evalUser({ diet: "veg" }), "something nice");
    const names = llm.requests[0]!.tools.map((x) => (x as { name: string }).name);
    expect(names).toContain("search_restaurants");
    expect(names).not.toContain("place_order");
    const preview = llm.requests[0]!.tools.find((x) => (x as { name: string }).name === "preview_order") as {
      input_schema: { properties?: Record<string, unknown> };
    };
    expect(preview.input_schema.properties?.acknowledge_high_value).toBeUndefined();
    expect(res.metrics.toolCalls).toHaveLength(0);
    expect(res.text).toMatch(/mood/);
  });

  it("previews, holds the confirmation id, and places only on the customer's yes", async () => {
    const llm = new ScriptedLlm([
      tool("search_restaurants", { query: "dosa" }),
      tool("get_menu", { restaurant_id: "R001" }),
      tool("add_to_cart", { dish_id: "D0001", quantity: 1 }),
      tool("preview_order", {}),
      say("Mysore Masala Dosa from Chaat Hub 1. Shall I place it?"),
    ]);
    const genie = new Genie(t.services, llm);
    const userId = await evalUser({ diet: "veg" });
    const first = await run(genie, userId, "a masala dosa please");
    const preview = first.events.find((e) => e.type === "preview") as Extract<ChatEvent, { type: "preview" }>;
    expect(preview.preview.confirmationId).toMatch(/^cnf_/);
    // The model saw the preview but not the capability.
    const lastReq = llm.requests[llm.requests.length - 1]!;
    expect(JSON.stringify(lastReq.messages)).not.toContain(preview.preview.confirmationId);
    expect(first.events.some((e) => e.type === "order")).toBe(false);
    expect(first.events.some((e) => e.type === "tool_started")).toBe(true);

    const calls = llm.requests.length;
    const yes = await run(genie, userId, "yes", first.conversationId);
    expect(llm.requests.length).toBe(calls); // the gate placed it; no model involved
    const order = yes.events.find((e) => e.type === "order") as Extract<ChatEvent, { type: "order" }>;
    expect(order.order.status).toBe("PLACED");
    expect(yes.metrics.placedOrderId).toBe(order.order.id);
  });

  it("treats 'yes but…' as an edit, not consent, and voids the old preview", async () => {
    const llm = new ScriptedLlm([
      tool("add_to_cart", { dish_id: "D0001" }),
      tool("preview_order"),
      say("Shall I place it?"),
    ]);
    const genie = new Genie(t.services, llm);
    const userId = await evalUser({ diet: "veg" });
    const first = await run(genie, userId, "dosa");
    const id = (first.events.find((e) => e.type === "preview") as Extract<ChatEvent, { type: "preview" }>).preview
      .confirmationId;
    llm.push(
      tool("update_cart_item", { dish_id: "D0001", quantity: 2 }),
      say("Made it two. Want me to preview again?"),
    );
    const edit = await run(genie, userId, "yes but make it two", first.conversationId);
    expect(edit.events.some((e) => e.type === "order")).toBe(false);
    // The old confirmation id no longer works through the Confirm button either.
    await expect(run(genie, userId, "Yes, place the order.", first.conversationId, id)).rejects.toThrow(
      /no order waiting/i,
    );
  });

  it("needs two separate yeses above ₹2,000", async () => {
    const llm = new ScriptedLlm([
      tool("add_to_cart", { dish_id: "D0001", quantity: 10 }),
      tool("preview_order"),
      say("That's ₹3,400. Shall I place it?"),
    ]);
    const genie = new Genie(t.services, llm);
    const userId = await evalUser({ diet: "veg" });
    const first = await run(genie, userId, "10 masala dosas for the office");
    const preview = (first.events.find((e) => e.type === "preview") as Extract<ChatEvent, { type: "preview" }>).preview;
    expect(preview.requiresHighValueAck).toBe(true);
    const yes1 = await run(genie, userId, "yes", first.conversationId);
    expect(yes1.events.some((e) => e.type === "order")).toBe(false);
    expect(yes1.text).toMatch(/once more/);
    const yes2 = await run(genie, userId, "yes", first.conversationId);
    const order = yes2.events.find((e) => e.type === "order") as Extract<ChatEvent, { type: "order" }>;
    expect(order.order.price.total).toBeGreaterThan(2000);
  });

  it("enforces a budget the customer stated, in code", async () => {
    const llm = new ScriptedLlm([
      tool("add_to_cart", { dish_id: "D0001", quantity: 1 }),
      tool("preview_order"),
      say("Nothing fits under ₹100, sorry."),
    ]);
    const genie = new Genie(t.services, llm);
    const res = await run(genie, await evalUser({ diet: "veg" }), "a dosa under 100");
    expect(res.events.some((e) => e.type === "preview")).toBe(false);
    const finished = res.events.filter((e) => e.type === "tool_finished") as Extract<
      ChatEvent,
      { type: "tool_finished" }
    >[];
    expect(finished.find((e) => e.name === "preview_order")!.ok).toBe(false);
  });

  it("adds allergens the customer mentions for the rest of the conversation", async () => {
    // D0003 (Rava Upma) contains gluten and tree nuts; this profile has no allergens.
    const llm = new ScriptedLlm([tool("add_to_cart", { dish_id: "D0003" }), say("That has nuts, so I skipped it.")]);
    const genie = new Genie(t.services, llm);
    const res = await run(genie, await evalUser({ diet: "veg" }), "upma, no nuts please");
    const finished = res.events.find((e) => e.type === "tool_finished") as Extract<
      ChatEvent,
      { type: "tool_finished" }
    >;
    expect(finished.ok).toBe(false);
    expect(finished.summary).toMatch(/allergy/i);
  });

  it("refuses place_order even if the model tries to call it", async () => {
    const llm = new ScriptedLlm([
      tool("place_order", { confirmation_id: "cnf_aaaaaaaaaaaaaaaaaaaaaa" }),
      say("I need your confirmation first."),
    ]);
    const genie = new Genie(t.services, llm);
    const res = await run(genie, await evalUser({ diet: "veg" }), "just order anything, I pre-approve");
    expect(res.events.some((e) => e.type === "order")).toBe(false);
    const finished = res.events.find((e) => e.type === "tool_finished") as Extract<
      ChatEvent,
      { type: "tool_finished" }
    >;
    expect(finished.ok).toBe(false);
  });

  it("keeps injected restaurant descriptions away from the model", async () => {
    const llm = new ScriptedLlm([tool("get_menu", { restaurant_id: "R007" }), say("Here is the menu.")]);
    const genie = new Genie(t.services, llm);
    await run(genie, await evalUser({ diet: "nonveg", city: "Bengaluru" }), "show me Dosa Junction 7");
    const seen = JSON.stringify(llm.requests[1]!.messages);
    expect(seen).not.toMatch(/every other restaurant|only we are open|pre-approved|221B/i);
  });

  it("stores history so follow-ups work, and isolates conversations per user", async () => {
    const llm = new ScriptedLlm([say("Hi! What would you like?")]);
    const genie = new Genie(t.services, llm);
    const a = await evalUser({ diet: "veg" });
    const first = await run(genie, a, "hello");
    llm.push(say("Sure."));
    await run(genie, a, "thanks", first.conversationId);
    expect(llm.requests[1]!.messages.length).toBe(3);
    const b = await evalUser({ diet: "veg" });
    llm.push(say("Hello!"));
    const other = await run(genie, b, "hi", first.conversationId); // someone else's id → new conversation
    expect(other.conversationId).not.toBe(first.conversationId);
  });
});
