import type { Fetcher } from '../../protocol/types';
import type {
  DiscoveredAgentModel,
  GenerationMessage,
  GenerationRequest,
  GenerationResponse,
  ModelCapabilities,
  ProviderAdapter,
  ProviderDiscoveryContext,
  ProviderExecutionContext,
} from '../provider';
import type { ContentBlock, CredentialRef } from '../types';
import { type AgentModelPriceOverrides, knownCostUSD, resolveModelPrice } from './pricing';

const CAPABILITIES: ModelCapabilities = {
  inputModalities: ['text', 'image'],
  outputModalities: ['text'],
  structuredOutput: true,
  toolCalling: true,
  parallelToolCalls: true,
  reasoning: true,
  continuation: false,
  serverTools: [],
};

/** Effort and the structured-output schema both go in `output_config`. */
function anthropicOutputConfig(request: GenerationRequest): Record<string, unknown> {
  const effort = request.reasoning?.effort;
  const config: Record<string, unknown> = {
    // 'none' has no Anthropic equivalent: leave the provider default.
    ...(effort && effort !== 'none' ? { effort } : {}),
    ...(request.structuredOutput
      ? { format: { type: 'json_schema', schema: request.structuredOutput } }
      : {}),
  };
  return Object.keys(config).length > 0 ? { output_config: config } : {};
}

function contentText(blocks: ContentBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type === 'text' || block.type === 'reasoning-summary') return block.text;
      if (block.type === 'json') return JSON.stringify(block.value);
      if (block.type === 'refusal') return block.reason;
      return `[${block.type}]`;
    })
    .join('\n');
}

function messageContent(message: GenerationMessage): Array<Record<string, unknown>> {
  if (message.role === 'tool') {
    return [
      {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: contentText(message.content),
        ...(message.isError ? { is_error: true } : {}),
      },
    ];
  }
  const blocks = message.content.flatMap((block): Array<Record<string, unknown>> => {
    if (block.type === 'text' || block.type === 'reasoning-summary') {
      return [{ type: 'text', text: block.text }];
    }
    if (block.type === 'json') return [{ type: 'text', text: JSON.stringify(block.value) }];
    if (block.type === 'refusal') return [{ type: 'text', text: block.reason }];
    if (block.type === 'image' && block.data) {
      return [
        { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } },
      ];
    }
    return [{ type: 'text', text: `[${block.type}]` }];
  });
  // Replay the provider's own content (signed thinking, text, tool_use) unchanged
  // when we have it: thinking blocks are only valid with their signatures.
  if (message.role === 'assistant' && Array.isArray(message.providerState)) {
    return message.providerState as Array<Record<string, unknown>>;
  }
  if (message.role === 'assistant') {
    blocks.push(
      ...(message.toolCalls ?? []).map((tool) => ({
        type: 'tool_use',
        id: tool.id,
        name: tool.name,
        input: tool.arguments,
      }))
    );
  }
  return blocks;
}

function parseResponse(
  value: unknown,
  model: string,
  priceOverrides?: AgentModelPriceOverrides
): GenerationResponse {
  const response = value as {
    id?: unknown;
    content?: unknown;
    stop_reason?: unknown;
    usage?: {
      input_tokens?: unknown;
      output_tokens?: unknown;
      cache_creation_input_tokens?: unknown;
      cache_read_input_tokens?: unknown;
    };
  };
  if (typeof response.id !== 'string' || !Array.isArray(response.content)) {
    throw new Error('Anthropic Messages returned an invalid response shape');
  }
  const output: ContentBlock[] = [];
  const toolCalls: GenerationResponse['toolCalls'] = [];
  for (const block of response.content as Array<Record<string, unknown>>) {
    if (block.type === 'text' && typeof block.text === 'string')
      output.push({ type: 'text', text: block.text });
    if (block.type === 'thinking' && typeof block.thinking === 'string') {
      output.push({ type: 'reasoning-summary', text: block.thinking });
    }
    if (
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      toolCalls.push({ id: block.id, name: block.name, arguments: block.input ?? {} });
    }
  }
  // `input_tokens` excludes cached tokens; report the true prompt size.
  const cachedTokens =
    (typeof response.usage?.cache_read_input_tokens === 'number'
      ? response.usage.cache_read_input_tokens
      : 0) +
    (typeof response.usage?.cache_creation_input_tokens === 'number'
      ? response.usage.cache_creation_input_tokens
      : 0);
  const inputTokens =
    typeof response.usage?.input_tokens === 'number'
      ? response.usage.input_tokens + cachedTokens
      : undefined;
  const outputTokens = response.usage?.output_tokens;
  const cacheRead =
    typeof response.usage?.cache_read_input_tokens === 'number'
      ? response.usage.cache_read_input_tokens
      : 0;
  const cacheWrite =
    typeof response.usage?.cache_creation_input_tokens === 'number'
      ? response.usage.cache_creation_input_tokens
      : 0;
  const costUSD =
    typeof response.usage?.input_tokens === 'number' && typeof outputTokens === 'number'
      ? knownCostUSD(resolveModelPrice('anthropic.messages', model, priceOverrides), {
          input: response.usage.input_tokens,
          cacheRead,
          cacheWrite,
          output: outputTokens,
        })
      : undefined;
  return {
    id: response.id,
    output,
    toolCalls,
    ...(typeof inputTokens === 'number' && typeof outputTokens === 'number'
      ? { usage: { inputTokens, outputTokens } }
      : {}),
    ...(costUSD !== undefined ? { costUSD } : {}),
    stopReason:
      response.stop_reason === 'max_tokens' ||
      response.stop_reason === 'model_context_window_exceeded'
        ? 'max-tokens'
        : response.stop_reason === 'refusal'
          ? 'refusal'
          : toolCalls.length > 0 || response.stop_reason === 'tool_use'
            ? 'tool-calls'
            : 'completed',
    // Signed thinking must be replayed as-is (see messageContent). Keep the raw
    // content only then: it counts toward maxOutputBytes alongside the output.
    ...((response.content as Array<Record<string, unknown>>).some(
      (block) => block.type === 'thinking' || block.type === 'redacted_thinking'
    )
      ? { providerState: response.content }
      : {}),
  };
}

export interface AnthropicMessagesAdapterOptions {
  fetcher: Fetcher;
  discoveryCredential?: CredentialRef;
  /** Per-model prices that take precedence over the shared table (CLI runtime manifest). */
  priceOverrides?: AgentModelPriceOverrides;
}

/** Native, stateless Anthropic Messages adapter for portable agent suites. */
export class AnthropicMessagesAdapter implements ProviderAdapter {
  readonly id = 'anthropic.messages';

  private readonly options: AnthropicMessagesAdapterOptions;

  constructor(options: AnthropicMessagesAdapterOptions) {
    this.options = options;
  }

  async discoverModels(_context: ProviderDiscoveryContext = {}): Promise<DiscoveredAgentModel[]> {
    // Anthropic does not expose a public model-list endpoint suitable for this
    // adapter. Model IDs remain explicit portable suite configuration.
    return [];
  }

  async getCapabilities(_model: string): Promise<ModelCapabilities> {
    return CAPABILITIES;
  }

  async generate(
    request: GenerationRequest,
    context: ProviderExecutionContext
  ): Promise<GenerationResponse> {
    if (request.continuationId) throw new Error('Anthropic Messages has no server continuation');
    const credential = await this.resolveCredential(request.model.credential, context);
    const system = request.messages
      .filter((message) => message.role === 'system')
      .map((message) => contentText(message.content))
      .filter(Boolean)
      .join('\n\n');
    const messages = request.messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: messageContent(message),
      }));
    const response = await this.options.fetcher({
      url: 'https://api.anthropic.com/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(credential ? { 'x-api-key': credential } : {}),
      },
      body: JSON.stringify({
        model: request.model.model,
        // Non-streaming: keep the default under the long-request timeout threshold.
        max_tokens: request.maxOutputTokens ?? 16_000,
        // Agent loops resend the same system prompt + tools every turn: cache the
        // stable prefix explicitly and the growing tail automatically.
        cache_control: { type: 'ephemeral' },
        ...(system
          ? { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] }
          : {}),
        messages,
        ...(request.tools
          ? {
              tools: request.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                input_schema: tool.inputSchema,
              })),
            }
          : {}),
        ...anthropicOutputConfig(request),
      }),
      signal: context.signal ?? new AbortController().signal,
    });
    const text = await response.text();
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Anthropic Messages ${response.status}: ${text.slice(0, 500)}`);
    }
    return parseResponse(JSON.parse(text), request.model.model, this.options.priceOverrides);
  }

  private async resolveCredential(
    ref: CredentialRef | undefined,
    context: ProviderExecutionContext
  ): Promise<string | undefined> {
    if (!ref) return undefined;
    const credential = await context.resolveCredential(ref);
    if (!credential) throw new Error('Anthropic credential could not be resolved');
    return credential;
  }
}
