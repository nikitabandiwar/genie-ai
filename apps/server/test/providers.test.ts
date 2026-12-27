import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmClient, LlmRequest, LlmTurn } from "../src/agent/llm.js";
import {
  FallbackLlm,
  OpenAiCompatLlm,
  ProviderError,
  retryAfter,
  toOpenAiMessages,
  toOpenAiTools,
} from "../src/agent/openai-compat.js";
import { estimateCostMicros } from "../src/services/usage.js";
import { makeTestApp } from "./helpers.js";

const req = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  system: [{ type: "text", text: "You are Genie." }],
  messages: [{ role: "user", content: "paneer please" }],
  tools: [{ name: "search_restaurants", description: "Find food", input_schema: { type: "object", properties: {} } }],
  ...over,
});

/** A fetch Response whose body streams the given SSE data lines. */
function sse(chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("");
  return new Response(new Blob([body]).stream(), { status: 200, headers: { "content-type": "text/event-stream" } });
}

const groq = () =>
  new OpenAiCompatLlm({
    provider: "groq",
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    maxTokens: 100,
  });

afterEach(() => vi.unstubAllGlobals());

describe("message translation", () => {
  it("maps tool calls, tool results and system text, and drops thinking blocks", () => {
    const out = toOpenAiMessages(
      [
        { type: "text", text: "A" },
        { type: "text", text: "B" },
      ],
      [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "secret", signature: "s" },
            { type: "text", text: "Looking" },
            { type: "tool_use", id: "t1", name: "get_menu", input: { restaurant_id: "R1" } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: '{"dishes":[]}' }],
        },
      ],
    );
    expect(out).toEqual([
      { role: "system", content: "A\n\nB" },
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "Looking",
        tool_calls: [
          { id: "t1", type: "function", function: { name: "get_menu", arguments: '{"restaurant_id":"R1"}' } },
        ],
      },
      { role: "tool", tool_call_id: "t1", content: '{"dishes":[]}' },
    ]);
    expect(JSON.stringify(out)).not.toContain("secret");
  });

  it("turns tool definitions into functions", () => {
    expect(toOpenAiTools(req().tools)).toEqual([
      {
        type: "function",
        function: {
          name: "search_restaurants",
          description: "Find food",
          parameters: { type: "object", properties: {} },
        },
      },
    ]);
  });
});

describe("OpenAI-compatible streaming", () => {
  it("streams text, assembles split tool-call arguments and reads usage", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      sse([
        { choices: [{ delta: { content: "Let me " } }] },
        { choices: [{ delta: { content: "look." } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: "call_1", function: { name: "search_restaurants", arguments: '{"que' } }],
              },
            },
          ],
        },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"paneer"}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 50, completion_tokens: 7 } },
        "[DONE]",
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const deltas: string[] = [];
    const turn = await groq().turn(req(), (d) => deltas.push(d));
    expect(deltas.join("")).toBe("Let me look.");
    expect(turn.stopReason).toBe("tool_use");
    expect(turn.content).toEqual([
      { type: "text", text: "Let me look.", citations: null },
      { type: "tool_use", id: "call_1", name: "search_restaurants", input: { query: "paneer" } },
    ]);
    expect(turn.usage).toEqual({ inputTokens: 50, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://example.test/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
    expect(JSON.parse(init.body as string)).toMatchObject({ model: "m", stream: true, tool_choice: "auto" });
  });

  it("passes malformed tool arguments through so the tool's schema check can reject them", async () => {
    vi.stubGlobal("fetch", async () =>
      sse([
        {
          choices: [
            { delta: { tool_calls: [{ index: 0, id: "c", function: { name: "get_menu", arguments: "{oops" } }] } },
          ],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ]),
    );
    const turn = await groq().turn(req(), () => undefined);
    expect(turn.content[0]).toMatchObject({ type: "tool_use", input: { _unparsed_arguments: "{oops" } });
  });

  it("reports HTTP errors with their status", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ error: { message: "Rate limit reached" } }), { status: 429 }),
    );
    const err = (await groq()
      .turn(req(), () => undefined)
      .catch((e: unknown) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.error.error.message).toBe("Rate limit reached");
  });

  it("meters free providers at zero cost", () => {
    const u = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(groq().model).toBe("groq:m");
    expect(estimateCostMicros("groq:m", u)).toBe(0);
    expect(estimateCostMicros("gemini:gemini-2.5-flash", u)).toBe(0);
  });
});

describe("provider fallback", () => {
  const ok = (model: string, text: string): LlmClient => ({
    model,
    turn: async (_r, onText) => {
      onText(text);
      return {
        content: [{ type: "text", text, citations: null }] as LlmTurn["content"],
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    },
  });
  const failing = (model: string, afterText?: string): LlmClient => ({
    model,
    turn: async (_r, onText) => {
      if (afterText) onText(afterText);
      throw new ProviderError("x", 429, "limited", true);
    },
  });

  it("moves to the next provider when one fails before replying, and meters the one that answered", async () => {
    const logged: unknown[] = [];
    const llm = new FallbackLlm([failing("groq:a"), ok("gemini:b", "hello")], (f) => logged.push(f));
    const turn = await llm.turn(req(), () => undefined);
    expect(turn.content[0]).toMatchObject({ text: "hello" });
    expect(llm.model).toBe("gemini:b");
    expect(logged).toEqual([{ from: "groq:a", to: "gemini:b", status: 429, detail: "limited" }]);
  });

  it("never stitches a reply from two models once text has streamed", async () => {
    const llm = new FallbackLlm([failing("groq:a", "Half a sen"), ok("gemini:b", "hello")]);
    await expect(llm.turn(req(), () => undefined)).rejects.toBeInstanceOf(ProviderError);
  });

  it("surfaces the last error when every provider fails", async () => {
    const llm = new FallbackLlm([failing("groq:a"), failing("gemini:b")]);
    await expect(llm.turn(req(), () => undefined)).rejects.toMatchObject({ status: 429 });
  });
});

describe("daily request limit (free tiers)", () => {
  it("counts model requests and pauses Genie at the per-user cap", async () => {
    const t = await makeTestApp({ env: { GENIE_DAILY_MODEL_CALLS: "2", GENIE_GRACE_MODEL_CALLS: "0" } });
    const u = (await t.services.users.createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" })).userId;
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect((await t.services.usage.check(u, false)).allowed).toBe(true);
    await t.services.usage.record(u, "groq:m", usage, 1);
    await t.services.usage.record(u, "groq:m", usage, 0);
    const spent = await t.services.usage.spentToday(u);
    expect(spent).toMatchObject({ userUsd: 0, userCalls: 2, globalCalls: 2 });
    expect(await t.services.usage.check(u, false)).toEqual({ allowed: false, reason: "user_daily" });
    await t.close();
  });

  it("gives an order in progress extra requests, and caps everyone together", async () => {
    const t = await makeTestApp({
      env: { GENIE_DAILY_MODEL_CALLS: "1", GENIE_GRACE_MODEL_CALLS: "5", GENIE_GLOBAL_DAILY_MODEL_CALLS: "3" },
    });
    const mk = async () =>
      (await t.services.users.createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" })).userId;
    const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const a = await mk();
    await t.services.usage.record(a, "groq:m", usage);
    expect(await t.services.usage.check(a, true)).toEqual({ allowed: true, usingGrace: true });
    await t.services.usage.record(a, "groq:m", usage);
    await t.services.usage.record(a, "groq:m", usage);
    // Three calls today across everyone: a brand-new user is paused too.
    const b = await mk();
    expect(await t.services.usage.check(b, false)).toEqual({ allowed: false, reason: "global_daily" });
    await t.close();
  });
});

describe("Genie availability", () => {
  it("reports Genie as on when any provider is configured, not only Claude", async () => {
    const llm: LlmClient = { model: "groq:m", turn: async () => ({}) as LlmTurn };
    const on = await makeTestApp({ llm });
    expect((await on.app.inject({ method: "GET", url: "/api/meta" })).json().genie).toBe(true);
    await on.close();
    const off = await makeTestApp();
    expect((await off.app.inject({ method: "GET", url: "/api/meta" })).json().genie).toBe(false);
    await off.close();
  });
});

describe("free-tier rate limits", () => {
  it("reads Retry-After headers and 'try again in' hints", () => {
    expect(retryAfter("2", "")).toBe(2000);
    expect(retryAfter(null, "Rate limit reached. Please try again in 1.5s.")).toBe(1500);
    expect(retryAfter(null, "Please try again in 14m24s")).toBe(864_000);
    expect(retryAfter(null, "Please try again in 120ms")).toBe(120);
    expect(retryAfter(null, "no hint")).toBeUndefined();
  });

  it("waits for the soonest model when every model is resting for only a few seconds", async () => {
    let n = 0;
    const flaky: LlmClient = {
      model: "groq:a",
      turn: async () => {
        if (++n === 1) throw new ProviderError("groq", 429, "TPM", true, 50);
        return {
          content: [{ type: "text", text: "ok", citations: null }] as LlmTurn["content"],
          stopReason: "end_turn",
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        };
      },
    };
    const turn = await new FallbackLlm([flaky]).turn(req(), () => undefined);
    expect(n).toBe(2);
    expect(turn.content[0]).toMatchObject({ text: "ok" });
  });

  it("does not wait for a long (daily) limit", async () => {
    let n = 0;
    const daily: LlmClient = {
      model: "groq:a",
      turn: async () => {
        n++;
        throw new ProviderError("groq", 429, "RPD", true, 864_000);
      },
    };
    await expect(new FallbackLlm([daily]).turn(req(), () => undefined)).rejects.toMatchObject({ status: 429 });
    expect(n).toBe(1);
  });

  it("parses the retry hint from a provider's 429 response", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ error: { message: "Please try again in 14m24s" } }), { status: 429 }),
    );
    const err = (await groq()
      .turn(req(), () => undefined)
      .catch((e: unknown) => e)) as ProviderError;
    expect(err.retryAfterMs).toBe(864_000);
  });

  it("shortens tool results from earlier turns but keeps the current turn's whole", () => {
    const big = "x".repeat(2000);
    const out = toOpenAiMessages(
      [{ type: "text", text: "S" }],
      [
        { role: "user", content: "spicy food" },
        { role: "assistant", content: [{ type: "tool_use", id: "a", name: "get_menu", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: big }] },
        { role: "assistant", content: "Here are some." },
        { role: "user", content: "add the first" },
        { role: "assistant", content: [{ type: "tool_use", id: "b", name: "get_menu", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: big }] },
      ],
      { compactHistory: true },
    );
    const tools = out.filter((m) => m.role === "tool") as { content: string }[];
    expect(tools[0]!.content.length).toBeLessThan(500);
    expect(tools[0]!.content).toMatch(/earlier result shortened/);
    expect(tools[1]!.content).toBe(big);
  });

  it("rests a rate-limited model so the next turn goes straight to one that can answer", async () => {
    let clock = 0;
    let aCalls = 0;
    const a: LlmClient = {
      model: "groq:a",
      turn: async () => {
        aCalls++;
        throw new ProviderError("groq", 429, "limited", true, 30_000);
      },
    };
    const b: LlmClient = {
      model: "groq:b",
      turn: async () => ({
        content: [{ type: "text", text: "hi", citations: null }] as LlmTurn["content"],
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
    };
    const llm = new FallbackLlm(
      [a, b],
      () => undefined,
      () => clock,
    );
    await llm.turn(req(), () => undefined);
    await llm.turn(req(), () => undefined);
    expect(aCalls).toBe(1); // second turn skipped the resting model
    clock = 31_000;
    await llm.turn(req(), () => undefined);
    expect(aCalls).toBe(2); // rested long enough: tried first again
  });

  it("reports 'busy' rather than a broken spare key when everything fails", async () => {
    const limited: LlmClient = {
      model: "groq:a",
      turn: async () => {
        throw new ProviderError("groq", 429, "limited", true);
      },
    };
    const badKey: LlmClient = {
      model: "claude",
      turn: async () => {
        throw Object.assign(new Error("invalid x-api-key"), { status: 401 });
      },
    };
    await expect(new FallbackLlm([limited, badKey]).turn(req(), () => undefined)).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe("Gemini history", () => {
  it("adds Gemini's placeholder signature to earlier tool calls, and only for Gemini", () => {
    const history = [
      { role: "user" as const, content: "hi" },
      {
        role: "assistant" as const,
        content: [{ type: "tool_use" as const, id: "t1", name: "view_cart", input: {} }],
      },
      { role: "user" as const, content: [{ type: "tool_result" as const, tool_use_id: "t1", content: "{}" }] },
    ];
    const sys = [{ type: "text" as const, text: "S" }];
    const gem = toOpenAiMessages(sys, history, { provider: "gemini" })[2] as { tool_calls: unknown[] };
    expect(gem.tool_calls[0]).toMatchObject({
      extra_content: { google: { thought_signature: "skip_thought_signature_validator" } },
    });
    const grq = toOpenAiMessages(sys, history, { provider: "groq" })[2] as { tool_calls: object[] };
    expect(grq.tool_calls[0]).not.toHaveProperty("extra_content");
  });
});
