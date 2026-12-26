import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaToolUnion,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

export type LlmMessage = BetaMessageParam;
export type LlmTool = BetaToolUnion;

export interface LlmTurn {
  content: BetaContentBlock[];
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
}

export interface LlmRequest {
  system: BetaTextBlockParam[];
  messages: LlmMessage[];
  tools: LlmTool[];
  signal?: AbortSignal;
}

/** The only thing the agent needs from a model. Tests use a scripted implementation. */
export interface LlmClient {
  readonly model: string;
  turn(req: LlmRequest, onText: (delta: string) => void): Promise<LlmTurn>;
}

/**
 * Claude via the Messages API, streaming. Adaptive thinking with a low effort level keeps replies
 * fast for a chat; the system prompt and tools are cached; server-side fallback retries on a
 * substitute model if the primary model declines a request for policy reasons.
 */
export class AnthropicLlm implements LlmClient {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly opts: { effort: "low" | "medium" | "high"; maxTokens: number },
  ) {
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 90_000 });
  }

  async turn(req: LlmRequest, onText: (delta: string) => void): Promise<LlmTurn> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: this.opts.maxTokens,
        system: req.system,
        messages: req.messages,
        tools: req.tools,
        tool_choice: { type: "auto" },
        thinking: { type: "adaptive" },
        output_config: { effort: this.opts.effort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal: req.signal },
    );
    stream.on("text", (delta) => onText(delta));
    const msg = await stream.finalMessage();
    const u = msg.usage;
    return {
      content: msg.content,
      stopReason: msg.stop_reason,
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      },
    };
  }
}
