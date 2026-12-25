import { describe, expect, it } from 'vitest';
import { PROVIDER_ROUTES, resolveBaseUrl } from '../provider-routes';
import type { ChatRequestSpec } from '../types';

function spec(provider: ChatRequestSpec['provider'], extra?: Partial<ChatRequestSpec>) {
  return {
    provider,
    model: 'model',
    apiKeyHandleId: '',
    rawMode: true,
    messages: [
      { role: 'system', content: 'You are terse.' },
      { role: 'user', content: 'hi' },
    ],
    ...extra,
  } satisfies ChatRequestSpec;
}

const body = (provider: ChatRequestSpec['provider'], extra?: Partial<ChatRequestSpec>) =>
  JSON.parse(PROVIDER_ROUTES[provider].buildRequest(spec(provider, extra), 'key').body);

describe('empty assistant turns', () => {
  const messages = [
    { role: 'user', content: 'a' },
    { role: 'assistant', content: '' },
    { role: 'user', content: 'b' },
  ] satisfies ChatRequestSpec['messages'];

  it('Anthropic skips them', () => {
    const b = body('anthropic', { messages });
    expect(b.messages.some((m: { role: string }) => m.role === 'assistant')).toBe(false);
  });
  it('Gemini skips them', () => {
    const b = body('gemini', { messages });
    expect(b.contents.some((m: { role: string }) => m.role === 'model')).toBe(false);
  });
  it('Bedrock skips them', () => {
    const b = body('bedrock', { messages });
    expect(b.messages.some((m: { role: string }) => m.role === 'assistant')).toBe(false);
  });
});

describe('provider request shape', () => {
  it('Anthropic caches the stable system prefix and the growing tail', () => {
    const b = body('anthropic');
    expect(b.cache_control).toEqual({ type: 'ephemeral' });
    expect(b.system).toEqual([
      { type: 'text', text: 'You are terse.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(b.max_tokens).toBe(32_000);
  });

  it('Anthropic omits system entirely when there is none', () => {
    const b = body('anthropic', { messages: [{ role: 'user', content: 'hi' }] });
    expect(b.system).toBeUndefined();
  });

  it('OpenAI uses max_completion_tokens (GPT-5+/6 reject max_tokens)', () => {
    const b = body('openai');
    expect(b.max_completion_tokens).toBe(32_768);
    expect(b.max_tokens).toBeUndefined();
    expect(body('openai', { maxOutputTokens: 500 }).max_completion_tokens).toBe(500);
  });

  it('OpenAI-compatible providers keep max_tokens', () => {
    for (const p of ['openrouter', 'ollama', 'openai-compatible'] as const) {
      expect(body(p).max_tokens).toBe(8192);
    }
  });
});

describe('reasoning effort and response schema', () => {
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
  const responseSchema = { name: 'response', schema };

  it('sends Anthropic effort and format under output_config', () => {
    const b = body('anthropic', { effort: 'xhigh', responseSchema });
    expect(b.output_config).toEqual({ effort: 'xhigh', format: { type: 'json_schema', schema } });
  });

  it('sends nothing extra when neither is set', () => {
    expect(body('anthropic').output_config).toBeUndefined();
    expect(body('openai').reasoning_effort).toBeUndefined();
    expect(body('openai').response_format).toBeUndefined();
  });

  it('maps OpenAI effort to its scale and uses a strict json_schema format', () => {
    const b = body('openai', { effort: 'max', responseSchema });
    expect(b.reasoning_effort).toBe('high');
    expect(b.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'response', strict: true, schema },
    });
    expect(body('azure-openai', { effort: 'low' }).reasoning_effort).toBe('low');
  });

  it('sends OpenRouter effort as reasoning.effort', () => {
    expect(body('openrouter', { effort: 'medium' }).reasoning).toEqual({ effort: 'medium' });
  });

  it('asks Gemini for JSON matching the schema', () => {
    const b = body('gemini', { responseSchema });
    expect(b.generationConfig.responseMimeType).toBe('application/json');
    expect(b.generationConfig.responseJsonSchema).toEqual(schema);
  });
});

describe('Anthropic thinking replay', () => {
  const thinking = { type: 'thinking' as const, thinking: 't', signature: 's' };
  const redacted = { type: 'redacted_thinking' as const, data: 'd' };

  it('puts thinking first on tool-call and plain assistant turns', () => {
    const b = body('anthropic', {
      messages: [
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: '',
          reasoning: [thinking],
          toolCalls: [{ id: 'c1', name: 'send', input: '{}' }],
        },
        { role: 'tool', toolCallId: 'c1', content: 'boom', isError: true },
        { role: 'assistant', content: 'done', reasoning: [redacted] },
        { role: 'assistant', content: '', reasoning: [thinking] },
        { role: 'user', content: 'again' },
      ],
    });
    expect(b.messages[1].content[0]).toEqual({ type: 'thinking', thinking: 't', signature: 's' });
    expect(b.messages[1].content[1]).toMatchObject({ type: 'tool_use', id: 'c1' });
    expect(b.messages[2].content[0]).toMatchObject({ type: 'tool_result', is_error: true });
    expect(b.messages[3].content).toEqual([
      { type: 'redacted_thinking', data: 'd' },
      { type: 'text', text: 'done' },
    ]);
  });

  it.each([
    ['openai-compatible', 'http://127.0.0.1:1234/v1/', 'http://127.0.0.1:1234'],
    ['openai-compatible', 'https://api.groq.com/openai/v1', 'https://api.groq.com/openai'],
    ['openai-compatible', 'http://h/v10', 'http://h/v10'],
    ['ollama', 'http://localhost:11434/v1', 'http://localhost:11434'],
    ['anthropic', 'https://api.anthropic.com/v1', 'https://api.anthropic.com'],
    ['azure-openai', 'https://r.openai.azure.com/openai/v1', 'https://r.openai.azure.com'],
    ['gemini', 'https://g.test/v1beta', 'https://g.test'],
    ['bedrock', 'https://b.test/v1', 'https://b.test/v1'],
    ['openai', undefined, 'https://api.openai.com'],
  ] as const)('%s: a base URL of %s means %s', (provider, given, expected) => {
    expect(resolveBaseUrl(provider, given)).toBe(expected);
  });

  it('sends to one /v1 when the base URL already ends in it', () => {
    const built = PROVIDER_ROUTES['openai-compatible'].buildRequest(
      {
        provider: 'openai-compatible',
        model: 'm',
        messages: [{ role: 'user', content: 'x' }],
        apiKeyHandleId: '',
        rawMode: false,
        baseUrlOverride: 'http://127.0.0.1:1234/v1',
      },
      ''
    );
    expect(built.url).toBe('http://127.0.0.1:1234/v1/chat/completions');
  });
});
