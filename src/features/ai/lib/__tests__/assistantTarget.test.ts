import { describe, expect, it } from 'vitest';
import type { AiChatState } from '@/features/ai/store';
import { resolveAssistantTarget } from '../assistantTarget';

const KEY = '11111111-1111-4111-8111-111111111111';
const none = { openai: null, anthropic: null, openrouter: null, 'openai-compatible': null };
type Slice = Pick<AiChatState, 'activeProvider' | 'providerConfigs' | 'sharedProvider'>;

describe('resolveAssistantTarget', () => {
  it('uses the assistant’s own active provider when no AI Lab provider is shared', () => {
    const slice: Slice = {
      activeProvider: 'anthropic',
      providerConfigs: {
        ...none,
        anthropic: {
          provider: 'anthropic',
          defaultModel: 'claude-opus-5-5',
          apiKeyRef: { kind: 'handle', id: KEY },
        },
      },
      sharedProvider: null,
    };
    expect(resolveAssistantTarget(slice)).toEqual({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      apiKeyHandleId: KEY,
      label: 'Anthropic',
      readiness: 'ready',
    });
    expect(resolveAssistantTarget({ ...slice, providerConfigs: none })).toMatchObject({
      model: '',
      readiness: 'missing-key',
    });
    expect(
      resolveAssistantTarget({
        ...slice,
        activeProvider: 'openai-compatible',
        providerConfigs: none,
      }).readiness
    ).toBe('missing-base-url');
  });

  it('uses a shared AI Lab provider of any kind, with its own readiness rules', () => {
    const shared = {
      labConfigId: 'cfg',
      label: 'Gemini',
      provider: 'gemini' as const,
      model: 'gemini-3-pro',
      apiKeyHandleId: KEY,
    };
    const slice: Slice = {
      activeProvider: 'anthropic',
      providerConfigs: none,
      sharedProvider: shared,
    };
    expect(resolveAssistantTarget(slice)).toEqual({
      provider: 'gemini',
      model: 'gemini-3-pro',
      apiKeyHandleId: KEY,
      label: 'Gemini (AI Lab)',
      readiness: 'ready',
    });
    const { apiKeyHandleId: _key, ...keyless } = shared;
    expect(resolveAssistantTarget({ ...slice, sharedProvider: keyless }).readiness).toBe(
      'missing-key'
    );
    expect(
      resolveAssistantTarget({
        ...slice,
        sharedProvider: { ...keyless, provider: 'ollama', label: 'Ollama' },
      }).readiness
    ).toBe('ready');
    expect(
      resolveAssistantTarget({
        ...slice,
        sharedProvider: { ...shared, provider: 'azure-openai' },
      }).readiness
    ).toBe('missing-base-url');
    expect(
      resolveAssistantTarget({
        ...slice,
        sharedProvider: {
          ...shared,
          provider: 'azure-openai',
          baseUrlOverride: 'https://x.openai.azure.com',
        },
      })
    ).toMatchObject({ readiness: 'ready', baseUrlOverride: 'https://x.openai.azure.com' });
  });
});
