import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiLabProviderConfig } from '@/features/ai-lab/types';

const mocks = vi.hoisted(() => ({ completeLlm: vi.fn() }));
vi.mock('@/features/ai-lab/lib/llmClient', async (orig) => ({
  ...(await orig<typeof import('@/features/ai-lab/lib/llmClient')>()),
  completeLlm: mocks.completeLlm,
}));

import { desktopToolUseModel } from '../toolUseModel';

const cfg: AiLabProviderConfig = {
  id: 'cfg',
  provider: 'anthropic',
  label: 'Anthropic',
  pricingKnown: true,
  isLocal: false,
  models: ['claude-opus-5-5'],
  createdAt: 0,
  apiKeyHandleId: '11111111-1111-4111-8111-111111111111',
};

describe('desktopToolUseModel', () => {
  beforeEach(() =>
    mocks.completeLlm.mockReset().mockResolvedValue({ ok: true, text: '', toolCalls: [] })
  );

  it('sends probe writing with the JSON schema and a larger output budget', async () => {
    const model = desktopToolUseModel(cfg, 'claude-opus-5-5');
    await model.complete({ system: 'S', prompt: 'P', responseSchema: { name: 'n', schema: {} } });
    const [spec, opts] = mocks.completeLlm.mock.calls[0] ?? [];
    expect(spec).toMatchObject({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      rawMode: false,
      apiKeyHandleId: cfg.apiKeyHandleId,
      maxOutputTokens: 8192,
      responseSchema: { name: 'n', schema: {} },
      messages: [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'P' },
      ],
    });
    expect(spec.tools).toBeUndefined();
    expect(opts).toEqual({});
  });

  it('sends scoring calls with the tools and the abort signal', async () => {
    const signal = new AbortController().signal;
    const tools = [{ name: 't', description: 'd', inputSchema: {} }];
    await desktopToolUseModel(cfg, 'm').complete({ system: 'S', prompt: 'P', tools }, signal);
    const [spec, opts] = mocks.completeLlm.mock.calls[0] ?? [];
    expect(spec).toMatchObject({ tools, maxOutputTokens: 4096 });
    expect(spec.responseSchema).toBeUndefined();
    expect(opts).toEqual({ signal });
  });
});
