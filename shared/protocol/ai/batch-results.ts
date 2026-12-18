// Batch API results -> CompletionResult. A batched answer is one whole JSON
// message, not a stream, so it is mapped here directly rather than through the
// SSE decoders; the rules match theirs: a tool call cut at the output cap is
// dropped (its arguments are half-written), and an unpriced model reports
// `costUnknown` instead of a $0 price. Batch calls bill at half the live rate.

import { getProviderModule } from './providers';
import { anthropicStopReason } from './providers/anthropic';
import { openAiStopReason } from './providers/openai';
import { estimateCostUSD, findModelPrice, type TokenCounts } from './providers/types';
import type { ChatToolCall, CompletionResult, Provider, Usage } from './types';

/** Both batch APIs bill every token at half the synchronous price. */
export const BATCH_PRICE_FACTOR = 0.5;

function batchUsage(
  provider: Provider,
  model: string,
  tokens: TokenCounts,
  promptTokens: number
): Usage | undefined {
  if (promptTokens <= 0 && tokens.output <= 0) return undefined;
  const price = findModelPrice(getProviderModule(provider).models, model);
  return {
    promptTokens,
    completionTokens: tokens.output,
    ...(tokens.cacheRead ? { cacheReadTokens: tokens.cacheRead } : {}),
    ...(tokens.cacheWrite ? { cacheWriteTokens: tokens.cacheWrite } : {}),
    estimatedCostUSD: estimateCostUSD(price, tokens) * BATCH_PRICE_FACTOR,
    ...(price ? {} : { costUnknown: true }),
    batched: true,
  };
}

function failed(message: string): CompletionResult {
  return { ok: false, text: '', toolCalls: [], error: { code: 'provider', message } };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** One Anthropic Messages response (a batch `succeeded` result's `message`). */
export function anthropicMessageResult(model: string, message: unknown): CompletionResult {
  if (!isRecord(message)) return failed('The batch result held no message.');
  const content = Array.isArray(message.content) ? message.content : [];
  let text = '';
  const toolCalls: ChatToolCall[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
    if (
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      toolCalls.push({ id: block.id, name: block.name, input: JSON.stringify(block.input ?? {}) });
    }
  }
  const stopReason =
    typeof message.stop_reason === 'string' ? anthropicStopReason(message.stop_reason) : undefined;
  const u = isRecord(message.usage) ? message.usage : {};
  const tokens: TokenCounts = {
    input: num(u.input_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
    output: num(u.output_tokens),
  };
  const usage = batchUsage(
    'anthropic',
    model,
    tokens,
    tokens.input + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0)
  );
  return {
    ok: true,
    text,
    toolCalls: stopReason === 'max_tokens' ? [] : toolCalls,
    ...(usage ? { usage } : {}),
    ...(stopReason ? { stopReason } : {}),
  };
}

/** One Anthropic batch results line: `{custom_id, result: {type, ...}}`. */
export function anthropicBatchLine(
  model: string,
  line: unknown
): { customId: string; result: CompletionResult } | null {
  if (!isRecord(line) || typeof line.custom_id !== 'string' || !isRecord(line.result)) return null;
  const r = line.result;
  if (r.type === 'succeeded') {
    return { customId: line.custom_id, result: anthropicMessageResult(model, r.message) };
  }
  if (r.type === 'errored') {
    const inner = isRecord(r.error) && isRecord(r.error.error) ? r.error.error : r.error;
    const message =
      isRecord(inner) && typeof inner.message === 'string' ? inner.message : 'request errored';
    return { customId: line.custom_id, result: failed(`Batch request failed: ${message}`) };
  }
  if (r.type === 'expired') {
    return {
      customId: line.custom_id,
      result: failed('The batch expired before this request ran.'),
    };
  }
  return {
    customId: line.custom_id,
    result: failed('The batch was cancelled before this request ran.'),
  };
}

/** One OpenAI Chat Completions response body. */
export function openAiCompletionResult(model: string, body: unknown): CompletionResult {
  if (!isRecord(body)) return failed('The batch result held no response body.');
  const choice = Array.isArray(body.choices) && isRecord(body.choices[0]) ? body.choices[0] : {};
  const message = isRecord(choice.message) ? choice.message : {};
  const refusal = typeof message.refusal === 'string' && message.refusal ? message.refusal : '';
  const text = typeof message.content === 'string' ? message.content : refusal;
  const toolCalls: ChatToolCall[] = [];
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    if (!isRecord(call) || typeof call.id !== 'string' || !isRecord(call.function)) continue;
    if (typeof call.function.name !== 'string') continue;
    const args = call.function.arguments;
    toolCalls.push({
      id: call.id,
      name: call.function.name,
      input: typeof args === 'string' && args ? args : '{}',
    });
  }
  const mapped =
    typeof choice.finish_reason === 'string' ? openAiStopReason(choice.finish_reason) : undefined;
  const stopReason = refusal && mapped === 'end' ? 'refusal' : mapped;
  const u = isRecord(body.usage) ? body.usage : {};
  const prompt = num(u.prompt_tokens);
  const details = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : {};
  // `prompt_tokens` INCLUDES the cached portion.
  const cached = Math.min(num(details.cached_tokens), prompt);
  const usage = batchUsage(
    'openai',
    model,
    { input: prompt - cached, cacheRead: cached, output: num(u.completion_tokens) },
    prompt
  );
  return {
    ok: true,
    text,
    toolCalls: stopReason === 'max_tokens' ? [] : toolCalls,
    ...(usage ? { usage } : {}),
    ...(stopReason ? { stopReason } : {}),
  };
}

/** One OpenAI batch output or error file line. */
export function openAiBatchLine(
  model: string,
  line: unknown
): { customId: string; result: CompletionResult } | null {
  if (!isRecord(line) || typeof line.custom_id !== 'string') return null;
  const response = isRecord(line.response) ? line.response : undefined;
  if (response && num(response.status_code) >= 200 && num(response.status_code) < 300) {
    return { customId: line.custom_id, result: openAiCompletionResult(model, response.body) };
  }
  const bodyError =
    response && isRecord(response.body) && isRecord(response.body.error)
      ? response.body.error
      : undefined;
  const lineError = isRecord(line.error) ? line.error : undefined;
  const message =
    (typeof bodyError?.message === 'string' && bodyError.message) ||
    (typeof lineError?.message === 'string' && lineError.message) ||
    (response ? `status ${num(response.status_code)}` : 'request errored');
  return { customId: line.custom_id, result: failed(`Batch request failed: ${message}`) };
}

/** Parse a JSONL body line by line; a line that is not JSON is skipped. */
export function parseJsonLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // A torn or non-JSON line carries no result; its request reads as missing.
    }
  }
  return out;
}
