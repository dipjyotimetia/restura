import { describe, expect, it } from 'vitest';
import { PROVIDER_ROUTES } from '../provider-routes';
import { getProviderModule } from '../providers';
import { anthropicModule, anthropicStopReason } from '../providers/anthropic';
import { bedrockStopReason } from '../providers/bedrock';
import { geminiStopReason } from '../providers/gemini';
import { openAiStopReason, openaiModule } from '../providers/openai';
import { type ChatStreamEvent, isIncompleteStop, stopReasonLabel } from '../types';

function feedAnthropic(events: Array<Record<string, unknown>>): ChatStreamEvent[] {
  const decoder = anthropicModule.createDecoder('claude-opus-5-5');
  const out: ChatStreamEvent[] = [];
  for (const event of events) out.push(...decoder.feed(JSON.stringify(event)));
  out.push(...decoder.flush());
  return out;
}

function feedOpenAi(chunks: unknown[]): ChatStreamEvent[] {
  const decoder = openaiModule.createDecoder('gpt-6.1-sol');
  const out: ChatStreamEvent[] = [];
  for (const chunk of chunks) out.push(...decoder.feed(JSON.stringify(chunk)));
  out.push(...decoder.flush());
  return out;
}

const toolUseStart = {
  type: 'content_block_start',
  index: 1,
  content_block: { type: 'tool_use', id: 'tu_1', name: 'send' },
};
const toolUseDelta = {
  type: 'content_block_delta',
  index: 1,
  delta: { type: 'input_json_delta', partial_json: '{"url":"https://exa' },
};

describe('Anthropic stop reasons', () => {
  it('reports a reply cut at max_tokens and drops its half-written tool call', () => {
    const events = feedAnthropic([
      { type: 'message_start', message: { usage: { input_tokens: 5 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sure' } },
      toolUseStart,
      toolUseDelta,
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ]);
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
    expect(events).toContainEqual({ type: 'stop', reason: 'max_tokens' });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('keeps a complete tool call when the turn stopped for tool use', () => {
    const events = feedAnthropic([
      toolUseStart,
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '{"a":1}' },
      },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ]);
    expect(events).toContainEqual({
      type: 'tool_call',
      id: 'tu_1',
      name: 'send',
      input: '{"a":1}',
    });
    expect(events).toContainEqual({ type: 'stop', reason: 'tool_use' });
  });

  it('reports a refusal', () => {
    const events = feedAnthropic([
      { type: 'message_delta', delta: { stop_reason: 'refusal' } },
      { type: 'message_stop' },
    ]);
    expect(events).toContainEqual({ type: 'stop', reason: 'refusal' });
  });

  it('emits signed thinking blocks for replay, and skips unsigned ones', () => {
    const events = feedAnthropic([
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'plan' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'sig' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'opaque' },
      },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ]);
    expect(events.filter((e) => e.type === 'reasoning')).toEqual([
      { type: 'reasoning', block: { type: 'thinking', thinking: 'plan', signature: 'sig' } },
      { type: 'reasoning', block: { type: 'redacted_thinking', data: 'opaque' } },
    ]);
  });

  it('maps every documented stop_reason', () => {
    expect(anthropicStopReason('end_turn')).toBe('end');
    expect(anthropicStopReason('stop_sequence')).toBe('end');
    expect(anthropicStopReason('model_context_window_exceeded')).toBe('max_tokens');
    expect(anthropicStopReason('pause_turn')).toBe('other');
  });
});

describe('OpenAI-format stop reasons', () => {
  it('surfaces a structured refusal as text and a refusal stop', () => {
    const events = feedOpenAi([
      { choices: [{ delta: { content: null, refusal: 'I can not help with that.' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]);
    expect(events).toContainEqual({ type: 'delta', text: 'I can not help with that.' });
    expect(events).toContainEqual({ type: 'stop', reason: 'refusal' });
  });

  it('reports length and drops tool calls cut by it', () => {
    const events = feedOpenAi([
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{"a"' } }],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: 'length' }] },
    ]);
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
    expect(events).toContainEqual({ type: 'stop', reason: 'max_tokens' });
  });

  it('maps content_filter and tool_calls', () => {
    expect(openAiStopReason('content_filter')).toBe('content_filter');
    expect(openAiStopReason('tool_calls')).toBe('tool_use');
    expect(openAiStopReason('stop')).toBe('end');
  });
});

describe('Gemini and Bedrock stop reasons', () => {
  it('maps finish reasons', () => {
    expect(geminiStopReason('MAX_TOKENS')).toBe('max_tokens');
    expect(geminiStopReason('SAFETY')).toBe('content_filter');
    expect(bedrockStopReason('guardrail_intervened')).toBe('content_filter');
    expect(bedrockStopReason('max_tokens')).toBe('max_tokens');
    expect(bedrockStopReason('end_turn')).toBe('end');
    expect(bedrockStopReason('stop_sequence')).toBe('end');
    expect(bedrockStopReason('model_context_window_exceeded')).toBe('max_tokens');
    expect(bedrockStopReason('tool_use')).toBe('tool_use');
    expect(bedrockStopReason('content_filtered')).toBe('content_filter');
    expect(bedrockStopReason('weird')).toBe('other');
  });

  it('decodes a Bedrock Converse reply: text, tools, cache usage and stop', () => {
    const decode = (body: unknown) => {
      const decoder = getProviderModule('bedrock').createDecoder('m');
      return [...decoder.feed(JSON.stringify(body)), ...decoder.flush()];
    };
    const content = [{ text: 'hi' }, { text: '' }, { toolUse: { toolUseId: 't1', name: 'send' } }];
    const events = decode({
      output: { message: { content } },
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        cacheReadInputTokens: 5,
        cacheWriteInputTokens: 3,
      },
      stopReason: 'tool_use',
    });
    expect(events).toContainEqual({ type: 'delta', text: 'hi' });
    expect(events).toContainEqual({ type: 'tool_call', id: 't1', name: 'send', input: '{}' });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'usage',
        usage: expect.objectContaining({
          promptTokens: 18,
          cacheReadTokens: 5,
          cacheWriteTokens: 3,
        }),
      })
    );
    expect(events).toContainEqual({ type: 'stop', reason: 'tool_use' });

    const cut = decode({ output: { message: { content } }, stopReason: 'max_tokens' });
    expect(cut.some((e) => e.type === 'tool_call')).toBe(false);
    const bare = decode({ output: { message: {} }, usage: { inputTokens: 1, outputTokens: 1 } });
    expect(bare.some((e) => e.type === 'stop')).toBe(false);
    expect(decode({ message: 'denied' })).toContainEqual(
      expect.objectContaining({ type: 'error', message: 'denied' })
    );
    expect(decode({})).toContainEqual(
      expect.objectContaining({ type: 'error', message: 'Converse response has no output message' })
    );
    const malformed = getProviderModule('bedrock').createDecoder('m').feed('{nope');
    expect(malformed).toContainEqual(expect.objectContaining({ code: 'parse' }));
  });
});

describe('stop reason helpers', () => {
  it('flags only incomplete stops', () => {
    expect(isIncompleteStop('max_tokens')).toBe(true);
    expect(isIncompleteStop('refusal')).toBe(true);
    expect(isIncompleteStop('end')).toBe(false);
    expect(isIncompleteStop(undefined)).toBe(false);
    expect(stopReasonLabel('content_filter')).toMatch(/content filter/);
    expect(stopReasonLabel('end')).toBeUndefined();
  });
});

describe('thinking replay', () => {
  const reasoning = [{ type: 'thinking' as const, thinking: 'plan', signature: 'sig' }];

  it('Anthropic route sends thinking blocks first in the assistant turn', () => {
    const body = JSON.parse(
      PROVIDER_ROUTES.anthropic.buildRequest(
        {
          provider: 'anthropic',
          model: 'claude-opus-5-5',
          apiKeyHandleId: '',
          rawMode: true,
          messages: [
            { role: 'user', content: 'go' },
            {
              role: 'assistant',
              content: '',
              reasoning,
              toolCalls: [{ id: 't1', name: 'f', input: '{}' }],
            },
            { role: 'tool', toolCallId: 't1', content: 'ok' },
          ],
        },
        'key'
      ).body
    );
    expect(body.messages[1].content[0]).toEqual({
      type: 'thinking',
      thinking: 'plan',
      signature: 'sig',
    });
    expect(body.messages[1].content[1]).toMatchObject({ type: 'tool_use', id: 't1' });
  });
});
