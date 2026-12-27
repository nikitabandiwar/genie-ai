import type { BetaContentBlock } from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import type { LlmClient, LlmMessage, LlmRequest, LlmTool, LlmTurn } from "./llm.js";

/**
 * A model reached through an OpenAI-compatible Chat Completions endpoint (Groq, Google Gemini's
 * compatibility endpoint). Genie keeps one internal message format (Anthropic's content blocks);
 * this adapter translates requests out and streamed replies back, so the agent loop, guardrails and
 * consent gate are identical whichever provider answers.
 */

export interface ProviderConfig {
  /** Short provider name, used in logs and as the usage-meter prefix ("groq:<model>"). */
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  timeoutMs?: number;
}

/** An error that carries the provider's HTTP status, the shape Genie's error handling reads. */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number | undefined,
    message: string,
    readonly retryable: boolean,
    /** How long the provider asked us to wait, when it said (rate limits). */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
  /** Mirrors the Anthropic SDK error layout so one log statement covers every provider. */
  get error() {
    return { error: { type: `${this.provider}_error`, message: this.message } };
  }
}

type OaToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  extra_content?: { google: { thought_signature: string } };
};

type OaMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OaToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

type OaTool = { type: "function"; function: { name: string; description?: string; parameters: unknown } };

const blockText = (c: unknown): string => {
  if (typeof c === "string") return c;
  if (Array.isArray(c))
    return c
      .map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : ""))
      .join("");
  return "";
};

/** Older tool results are cut to this many characters; the current turn's stay whole. */
const OLD_RESULT_CHARS = 400;

const isPlainUserText = (m: LlmMessage) =>
  m.role === "user" && (typeof m.content === "string" || (m.content ?? []).some((b) => b.type === "text"));

/**
 * Free tiers meter tokens per minute and have no prompt caching, so tool results from earlier
 * turns (whole menus, search lists) are shortened: the model already acted on them, and its own
 * replies in the history still say what it found. Results from the current turn stay whole.
 */
export function toOpenAiMessages(
  system: LlmRequest["system"],
  messages: LlmMessage[],
  opts: { compactHistory?: boolean; provider?: string } = {},
): OaMessage[] {
  const out: OaMessage[] = [{ role: "system", content: system.map((s) => s.text).join("\n\n") }];
  let currentTurnStart = 0;
  for (let i = messages.length - 1; i >= 0; i--)
    if (isPlainUserText(messages[i]!)) {
      currentTurnStart = i;
      break;
    }
  for (const [idx, m] of messages.entries()) {
    const old = opts.compactHistory && idx < currentTurnStart;
    if (typeof m.content === "string") {
      out.push(m.role === "user" ? { role: "user", content: m.content } : { role: "assistant", content: m.content });
      continue;
    }
    if (m.role === "user") {
      // Tool results become "tool" messages; any plain text after them becomes a user message.
      const text: string[] = [];
      for (const b of m.content ?? []) {
        if (b.type === "tool_result") {
          let content = blockText(b.content) || "(empty)";
          if (old && content.length > OLD_RESULT_CHARS)
            content = `${content.slice(0, OLD_RESULT_CHARS)}… [earlier result shortened]`;
          out.push({ role: "tool", tool_call_id: b.tool_use_id, content });
        } else if (b.type === "text") text.push(b.text);
      }
      if (text.length) out.push({ role: "user", content: text.join("\n") });
    } else {
      // Thinking blocks are provider-specific and are dropped; text and tool calls carry over.
      let text = "";
      const calls: OaToolCall[] = [];
      for (const b of m.content ?? []) {
        if (b.type === "text") text += b.text;
        else if (b.type === "tool_use")
          calls.push({
            id: b.id,
            type: "function",
            function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
            // Gemini's thinking models require a signature on earlier tool calls. Calls made by
            // another model have none, so send the placeholder Gemini documents for that case.
            ...(opts.provider === "gemini"
              ? { extra_content: { google: { thought_signature: "skip_thought_signature_validator" } } }
              : {}),
          });
      }
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    }
  }
  return out;
}

export function toOpenAiTools(tools: LlmTool[]): OaTool[] {
  const out: OaTool[] = [];
  for (const t of tools) {
    if (!("input_schema" in t)) continue; // provider-hosted tools have no equivalent
    out.push({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.input_schema },
    });
  }
  return out;
}

/** When every model is rate-limited, wait this long at most for the soonest one to clear. */
const MAX_WAIT_MS = 8000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });

/** Reads Retry-After (seconds) or a "try again in 1m2.5s" hint from the error message. */
export function retryAfter(header: string | null, message: string): number | undefined {
  if (header && /^\d+(\.\d+)?$/.test(header.trim())) return Math.ceil(Number(header) * 1000);
  const m = /try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?(?:([\d.]+)ms)?/i.exec(message);
  if (!m || !m.slice(1).some(Boolean)) return undefined;
  const [h, min, sec, ms] = m.slice(1).map((x) => Number(x ?? 0));
  return Math.ceil(((h! * 60 + min!) * 60 + sec!) * 1000 + ms!);
}

const STOP: Record<string, string> = { tool_calls: "tool_use", stop: "end_turn", length: "max_tokens" };

interface Chunk {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } };
  error?: { message?: string };
}

export class OpenAiCompatLlm implements LlmClient {
  readonly model: string;
  readonly provider: string;

  constructor(private readonly cfg: ProviderConfig) {
    this.provider = cfg.provider;
    this.model = `${cfg.provider}:${cfg.model}`;
  }

  async turn(req: LlmRequest, onText: (delta: string) => void): Promise<LlmTurn> {
    const timeout = AbortSignal.timeout(this.cfg.timeoutMs ?? 60_000);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    const tools = toOpenAiTools(req.tools);
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({
          model: this.cfg.model,
          messages: toOpenAiMessages(req.system, req.messages, { compactHistory: true, provider: this.provider }),
          ...(tools.length ? { tools, tool_choice: "auto" } : {}),
          max_tokens: this.cfg.maxTokens,
          temperature: 0.3,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal,
      });
    } catch (e) {
      if (req.signal?.aborted) throw e;
      throw new ProviderError(this.provider, undefined, `network error: ${(e as Error).message}`, true);
    }
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => "");
      let message = body.slice(0, 500);
      try {
        const j = JSON.parse(body) as { error?: { message?: string } } | { error?: { message?: string } }[];
        message = (Array.isArray(j) ? j[0]?.error?.message : j.error?.message) ?? message;
      } catch {
        /* keep the raw text */
      }
      throw new ProviderError(
        this.provider,
        res.status,
        message,
        res.status === 429 || res.status >= 500,
        retryAfter(res.headers.get("retry-after"), message),
      );
    }

    let text = "";
    let finish: string | null = null;
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

    const decoder = new TextDecoder();
    let buf = "";
    const handle = (line: string) => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return;
      let chunk: Chunk;
      try {
        chunk = JSON.parse(data) as Chunk;
      } catch {
        return;
      }
      if (chunk.error) throw new ProviderError(this.provider, undefined, chunk.error.message ?? "stream error", true);
      const u = chunk.usage ?? chunk.x_groq?.usage;
      if (u) {
        const cached = chunk.usage?.prompt_tokens_details?.cached_tokens ?? 0;
        usage = {
          inputTokens: (u.prompt_tokens ?? 0) - cached,
          outputTokens: u.completion_tokens ?? 0,
          cacheReadTokens: cached,
          cacheWriteTokens: 0,
        };
      }
      for (const c of chunk.choices ?? []) {
        const d = c.delta;
        if (d?.content) {
          text += d.content;
          onText(d.content);
        }
        for (const tc of d?.tool_calls ?? []) {
          const cur = calls.get(tc.index) ?? { id: "", name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(tc.index, cur);
        }
        if (c.finish_reason) finish = c.finish_reason;
      }
    };
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(part, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        handle(buf.slice(0, nl).trim());
        buf = buf.slice(nl + 1);
      }
    }
    if (buf.trim()) handle(buf.trim());

    const content: BetaContentBlock[] = [];
    if (text) content.push({ type: "text", text, citations: null } as BetaContentBlock);
    let i = 0;
    for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      if (!c.name) continue;
      let input: unknown;
      try {
        input = c.args.trim() ? JSON.parse(c.args) : {};
      } catch {
        // Malformed arguments: pass them through so the tool's schema check returns a clear error
        // the model can correct on its next turn.
        input = { _unparsed_arguments: c.args.slice(0, 2000) };
      }
      content.push({
        type: "tool_use",
        id: c.id || `call_${Date.now()}_${i++}`,
        name: c.name,
        input,
      } as BetaContentBlock);
    }
    const hasCalls = content.some((b) => b.type === "tool_use");
    const stopReason = hasCalls ? "tool_use" : finish ? (STOP[finish] ?? finish) : "end_turn";
    return { content, stopReason, usage };
  }
}

/**
 * Tries each model in order. A model that fails is skipped as long as it has not streamed any text
 * yet; once text has reached the customer the error is surfaced instead, so a reply is never
 * stitched together from two models. A rate-limited model is rested until its limit resets, so
 * later turns go straight to one that can answer.
 */
export class FallbackLlm implements LlmClient {
  private lastModel: string;
  private readonly restUntil = new Map<LlmClient, number>();

  constructor(
    private readonly clients: LlmClient[],
    private readonly log: (fields: Record<string, unknown>, msg: string) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {
    if (!clients.length) throw new Error("FallbackLlm needs at least one client");
    this.lastModel = clients[0]!.model;
  }

  /** The model that served the most recent turn, so usage is metered against the right one. */
  get model(): string {
    return this.lastModel;
  }

  async turn(req: LlmRequest, onText: (delta: string) => void): Promise<LlmTurn> {
    try {
      return await this.pass(req, onText);
    } catch (e) {
      // Every model failed. If they are only resting for a few seconds (per-minute token limits),
      // wait for the soonest one rather than give up.
      const soonest = Math.min(...this.clients.map((c) => this.restUntil.get(c) ?? Infinity)) - this.now();
      const busy = (e as { status?: number }).status === 429;
      if (!busy || !Number.isFinite(soonest) || soonest > MAX_WAIT_MS || req.signal?.aborted) throw e;
      await sleep(Math.max(soonest, 0) + 150, req.signal);
      return this.pass(req, onText);
    }
  }

  private async pass(req: LlmRequest, onText: (delta: string) => void): Promise<LlmTurn> {
    const t = this.now();
    // Rested models go last, not nowhere: if everything is resting, still try them in order.
    const order = [
      ...this.clients.filter((c) => (this.restUntil.get(c) ?? 0) <= t),
      ...this.clients.filter((c) => (this.restUntil.get(c) ?? 0) > t),
    ];
    const errors: unknown[] = [];
    for (const [i, client] of order.entries()) {
      let streamed = false;
      try {
        const turn = await client.turn(req, (d) => {
          streamed = true;
          onText(d);
        });
        this.restUntil.delete(client);
        this.lastModel = client.model;
        return turn;
      } catch (e) {
        if (req.signal?.aborted) throw e;
        errors.push(e);
        const err = e as { status?: number; retryAfterMs?: number; message?: string };
        if (err.status === 429) this.restUntil.set(client, this.now() + Math.min(err.retryAfterMs ?? 60_000, 3600_000));
        // A rejected key or account won't fix itself in a moment: rest that model for an hour.
        else if (err.status === 401 || err.status === 403) this.restUntil.set(client, this.now() + 3600_000);
        const next = order[i + 1];
        // Any failure before text reached the customer (rate limit, outage, a bad key, a request
        // this provider rejects) moves on to the next model: availability over purity.
        if (streamed) throw e;
        if (!next) break;
        this.log(
          { from: client.model, to: next.model, status: err.status, detail: String(err.message ?? "").slice(0, 200) },
          "genie model fallback",
        );
      }
    }
    // Report the most useful failure: "busy" (rate limit, outage) beats a misconfigured spare key.
    const busy = errors.find((e) => {
      const st = (e as { status?: number }).status;
      return st === 429 || st === undefined || st >= 500;
    });
    throw busy ?? errors[errors.length - 1];
  }
}
