import type { ChatStreamEvent, StopReason } from '@shared/protocol/ai/types';
import {
  estimateCostUSD,
  findModelPrice,
  type ModelInfo,
  type ProviderModule,
  type StreamDecoder,
  truncatedStreamError,
} from './types';

// Pricing snapshot from developers.openai.com/api/docs/pricing (checked
// 2026-09-30, short-context ≤272K tier). Prompt caching is automatic; cached
// input is billed at the cache-read rate.
const MODELS: ModelInfo[] = [
  {
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    contextWindow: 1_050_000,
    inputUSDPerMTok: 2.0,
    outputUSDPerMTok: 10.0,
    cacheReadUSDPerMTok: 0.1,
  },
  {
    id: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    contextWindow: 1_050_000,
    inputUSDPerMTok: 10.0,
    outputUSDPerMTok: 50.0,
    cacheReadUSDPerMTok: 1.0,
  },
  {
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    contextWindow: 1_050_000,
    inputUSDPerMTok: 0.1,
    outputUSDPerMTok: 0.5,
    cacheReadUSDPerMTok: 0.01,
  },
  {
    id: 'gpt-5.4-mini',
    label: 'GPT-5.4 mini',
    contextWindow: 400_000,
    inputUSDPerMTok: 0.75,
    outputUSDPerMTok: 4.5,
    cacheReadUSDPerMTok: 0.075,
  },
  {
    id: 'gpt-5.4-nano',
    label: 'GPT-5.4 nano',
    contextWindow: 400_000,
    inputUSDPerMTok: 0.2,
    outputUSDPerMTok: 1.25,
    cacheReadUSDPerMTok: 0.02,
  },
];

/**
 * OpenAI chunked Chat Completions format:
 *   data: {"choices":[{"delta":{"content":"…"}, "finish_reason":null}], "usage":{…}?}
 *   …
 *   data: [DONE]
 *
 * `models` is supplied by the owning provider so cost is estimated against the
 * right price table. OpenRouter reuses this decoder verbatim (same wire format)
 * but passes its OWN model list — otherwise OpenRouter's slash-namespaced ids
 * (`anthropic/claude-…`) would never match and cost would always read $0.
 */
class OpenAIDecoder implements StreamDecoder {
  private buffered: ChatStreamEvent[] = [];
  private pendingUsage: { promptTokens: number; completionTokens: number; cached: number } | null =
    null;
  private finished = false;
  // Tool calls stream as delta.tool_calls[]; id/name arrive first, arguments
  // accumulate across chunks. Keyed by `index`; emitted on flush().
  private toolCalls = new Map<number, { id: string; name: string; args: string }>();
  // Fallback key for gateways that omit `index` on tool-call deltas: advance on
  // each new `id` so parallel calls don't collapse onto one bucket.
  private autoToolIdx = -1;
  private stopReason: StopReason | undefined;
  private refused = false;
  private errored = false;

  private readonly model: string;
  private readonly models: ModelInfo[];

  constructor(model: string, models: ModelInfo[]) {
    this.model = model;
    this.models = models;
  }

  feed(rawData: string): ChatStreamEvent[] {
    if (rawData === '[DONE]') {
      this.finished = true;
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      this.buffered.push({ type: 'error', code: 'parse', message: 'Malformed JSON in SSE event' });
      return this.drain();
    }
    if (!parsed || typeof parsed !== 'object') return [];
    const p = parsed as {
      choices?: Array<{
        delta?: {
          content?: string;
          // Structured refusal (content stays null); finish_reason is still `stop`.
          refusal?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        // `prompt_tokens` INCLUDES the cached portion reported here.
        prompt_tokens_details?: { cached_tokens?: number };
      };
      error?: { message?: string };
    };
    if (p.error?.message) {
      this.buffered.push({ type: 'error', code: 'provider', message: p.error.message });
      this.finished = true;
      this.errored = true;
    }
    const delta = p.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      this.buffered.push({ type: 'delta', text: delta });
    }
    const refusal = p.choices?.[0]?.delta?.refusal;
    if (typeof refusal === 'string' && refusal.length > 0) {
      this.refused = true;
      this.buffered.push({ type: 'delta', text: refusal });
    }
    const toolDeltas = p.choices?.[0]?.delta?.tool_calls;
    if (toolDeltas) {
      for (const td of toolDeltas) {
        let idx: number;
        if (td.index != null) {
          idx = td.index;
        } else {
          // No index: a delta carrying a new `id` starts the next call; arg-only
          // continuation deltas (no id) append to the current one.
          if (td.id) this.autoToolIdx += 1;
          idx = Math.max(this.autoToolIdx, 0);
        }
        const existing = this.toolCalls.get(idx) ?? { id: '', name: '', args: '' };
        if (td.id) existing.id = td.id;
        if (td.function?.name) existing.name = td.function.name;
        if (td.function?.arguments) existing.args += td.function.arguments;
        this.toolCalls.set(idx, existing);
      }
    }
    // A non-null finish_reason terminates the completion. Mark finished so a
    // stream that closes without a trailing `[DONE]` (some proxies / self-hosted
    // gateways omit it) still emits a `done` event in flush().
    const finishReason = p.choices?.[0]?.finish_reason;
    if (finishReason != null) {
      this.finished = true;
      const mapped = openAiStopReason(finishReason);
      this.stopReason = this.refused && mapped === 'end' ? 'refusal' : mapped;
    }
    if (p.usage?.prompt_tokens != null && p.usage.completion_tokens != null) {
      this.pendingUsage = {
        promptTokens: p.usage.prompt_tokens,
        completionTokens: p.usage.completion_tokens,
        cached: Math.min(p.usage.prompt_tokens_details?.cached_tokens ?? 0, p.usage.prompt_tokens),
      };
    }
    return this.drain();
  }

  flush(): ChatStreamEvent[] {
    // Emit completed tool calls before usage/done, in index order. A stream cut
    // before finish_reason/[DONE] may hold half-streamed arguments: drop them.
    // Calls cut at the output cap carry half-written arguments: drop them too.
    if (!this.finished || this.errored || this.stopReason === 'max_tokens') this.toolCalls.clear();
    if (this.toolCalls.size > 0) {
      for (const [, tc] of [...this.toolCalls.entries()].sort((a, b) => a[0] - b[0])) {
        if (tc.id && tc.name) {
          this.buffered.push({
            type: 'tool_call',
            id: tc.id,
            name: tc.name,
            input: tc.args || '{}',
          });
        }
      }
      this.toolCalls.clear();
    }
    if (this.pendingUsage) {
      this.buffered.push({
        type: 'usage',
        usage: {
          promptTokens: this.pendingUsage.promptTokens,
          completionTokens: this.pendingUsage.completionTokens,
          ...(this.pendingUsage.cached > 0 ? { cacheReadTokens: this.pendingUsage.cached } : {}),
          ...(findModelPrice(this.models, this.model) ? {} : { costUnknown: true }),
          estimatedCostUSD: estimateCostUSD(findModelPrice(this.models, this.model), {
            input: this.pendingUsage.promptTokens - this.pendingUsage.cached,
            cacheRead: this.pendingUsage.cached,
            output: this.pendingUsage.completionTokens,
          }),
        },
      });
      this.pendingUsage = null;
    }
    if (!this.finished) this.buffered.push(truncatedStreamError());
    else if (this.stopReason) this.buffered.push({ type: 'stop', reason: this.stopReason });
    this.buffered.push({ type: 'done' });
    return this.drain();
  }

  private drain(): ChatStreamEvent[] {
    const out = this.buffered;
    this.buffered = [];
    return out;
  }
}

/**
 * Build an OpenAI-wire-format decoder that estimates cost against `models`.
 * Shared with OpenRouter (which passes its own price table).
 */
export function createOpenAiStyleDecoder(model: string, models: ModelInfo[]): StreamDecoder {
  return new OpenAIDecoder(model, models);
}

export const openaiModule: ProviderModule = {
  provider: 'openai',
  models: MODELS,
  createDecoder: (model) => createOpenAiStyleDecoder(model, MODELS),
};

/** OpenAI-format `finish_reason` → the normalised {@link StopReason}. */
export function openAiStopReason(reason: string): StopReason {
  switch (reason) {
    case 'stop':
      return 'end';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'other';
  }
}
