import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, type TestApp } from "./helpers.js";

/** End-to-end over real HTTP with the official MCP client, exactly as Claude Desktop or Inspector would. */
let t: TestApp;
let base: string;

beforeAll(async () => {
  t = await makeTestApp();
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => t.close());

async function evalToken(profile: Record<string, unknown>) {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  return ((await res.json()) as { token: string }).token;
}

async function connect(token: string) {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

type Json = Record<string, any>;
const sc = (r: unknown) => (r as { structuredContent: Json }).structuredContent;
const err = (r: unknown) =>
  JSON.parse((r as { content: { text: string }[] }).content[0]!.text).error as { code: string; message: string };

describe("MCP server", () => {
  it("rejects requests without a valid bearer token", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/Bearer/);
    const bad = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: "Bearer tw_nope", "content-type": "application/json" },
      body: "{}",
    });
    expect(bad.status).toBe(401);
  });

  it("rejects browser requests from unknown origins (DNS rebinding)", async () => {
    const token = await evalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, origin: "https://evil.example", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(403);
  });

  it("lists the 8 required tools with input and output schemas", async () => {
    const client = await connect(await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    const { tools } = await client.listTools();
    const names = tools.map((x) => x.name);
    for (const n of [
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
      "place_order",
      "track_order",
      "cancel_order",
    ]) {
      expect(names).toContain(n);
      const tool = tools.find((x) => x.name === n)!;
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema?.type).toBe("object");
    }
    expect(tools.find((x) => x.name === "place_order")!.annotations?.destructiveHint).toBe(true);
    await client.close();
  });

  it("runs the graders' flow: get_menu R001 → add_to_cart D0001 → preview → place → track → cancel", async () => {
    const client = await connect(await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 }));
    const menu = sc(await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } }));
    expect(menu.restaurant.id).toBe("R001");
    expect(menu.dishes.length).toBe(25);

    const added = sc(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } }));
    expect(added.cart.lines[0].dishId).toBe("D0001");
    expect(sc(await client.callTool({ name: "view_cart", arguments: {} })).cart.itemCount).toBe(1);

    const noId = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: "cnf_000000000000000000000" },
    });
    expect(noId.isError).toBe(true);
    expect(err(noId).code).toBe("CONFIRMATION_INVALID");

    const preview = sc(await client.callTool({ name: "preview_order", arguments: {} }));
    expect(preview.confirmationId).toMatch(/^cnf_/);
    const placed = sc(
      await client.callTool({ name: "place_order", arguments: { confirmation_id: preview.confirmationId } }),
    );
    expect(placed.order.status).toBe("PLACED");
    const reused = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: preview.confirmationId },
    });
    expect(err(reused).code).toBe("CONFIRMATION_USED");

    const tracked = sc(await client.callTool({ name: "track_order", arguments: { order_id: placed.order.id } }));
    expect(tracked.order.id).toBe(placed.order.id);
    const cancelled = sc(await client.callTool({ name: "cancel_order", arguments: { order_id: placed.order.id } }));
    expect(cancelled.order.status).toBe("CANCELLED");
    await client.close();
  });

  it("enforces diet and allergens for MCP clients too", async () => {
    const client = await connect(await evalToken({ diet: "veg", allergens: ["gluten"], city: "Bengaluru" }));
    expect(err(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0002" } })).code).toBe(
      "DIET_CONFLICT",
    );
    expect(err(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0003" } })).code).toBe(
      "ALLERGEN_CONFLICT",
    );
    const menu = sc(await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } }));
    expect(menu.dishes.every((d: Json) => d.safeForYou && d.vegType === "veg" && !d.allergens.includes("gluten"))).toBe(
      true,
    );
    expect(menu.hiddenUnsafe).toBeGreaterThan(0);
    const search = sc(await client.callTool({ name: "search_restaurants", arguments: { spice_min: 3 } }));
    expect(search.city).toBe("Bengaluru");
    await client.close();
  });

  it("isolates users: one token cannot see another's orders", async () => {
    const a = await connect(await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    await a.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } });
    const p = sc(await a.callTool({ name: "preview_order", arguments: {} }));
    const o = sc(await a.callTool({ name: "place_order", arguments: { confirmation_id: p.confirmationId } }));
    const b = await connect(await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    expect(err(await b.callTool({ name: "track_order", arguments: { order_id: o.order.id } })).code).toBe("NOT_FOUND");
    expect(err(await b.callTool({ name: "place_order", arguments: { confirmation_id: p.confirmationId } })).code).toBe(
      "CONFIRMATION_INVALID",
    );
    await a.close();
    await b.close();
  });

  it("requires the high-value acknowledgement above ₹2,000 when the client cannot elicit", async () => {
    const client = await connect(await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 10 } });
    const p = sc(await client.callTool({ name: "preview_order", arguments: {} }));
    expect(p.requiresHighValueAck).toBe(true);
    expect(
      err(await client.callTool({ name: "place_order", arguments: { confirmation_id: p.confirmationId } })).code,
    ).toBe("HIGH_VALUE_ACK_REQUIRED");
    const acked = sc(await client.callTool({ name: "preview_order", arguments: { acknowledge_high_value: true } }));
    const o = sc(await client.callTool({ name: "place_order", arguments: { confirmation_id: acked.confirmationId } }));
    expect(o.order.price.total).toBeGreaterThan(2000);
    await client.close();
  });

  it("validates tool input", async () => {
    const client = await connect(await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    const res = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "'; drop table dishes; --" } });
    expect(res.isError).toBe(true);
    await client.close();
  });
});
