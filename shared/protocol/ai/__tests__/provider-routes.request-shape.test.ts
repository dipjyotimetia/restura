import { describe, expect, it } from 'vitest';
import { PROVIDER_ROUTES } from '../provider-routes';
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
