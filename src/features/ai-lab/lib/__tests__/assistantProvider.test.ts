import { beforeEach, describe, expect, it } from 'vitest';
import { useAiChatStore } from '@/features/ai/store';
import type { AiLabProviderConfig } from '../../types';
import { assistantRefFor, syncAssistantProvider } from '../assistantProvider';

const cfg: AiLabProviderConfig = {
  id: 'cfg',
  provider: 'bedrock',
  label: 'Bedrock',
  pricingKnown: true,
  isLocal: false,
  models: ['claude'],
  createdAt: 0,
  apiKeyHandleId: '11111111-1111-4111-8111-111111111111',
  baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
};

describe('assistant provider sharing', () => {
  beforeEach(() => useAiChatStore.setState({ sharedProvider: null }));

  it('copies the config connection with the chosen model', () => {
    expect(assistantRefFor(cfg, 'claude')).toEqual({
      labConfigId: 'cfg',
      label: 'Bedrock',
      provider: 'bedrock',
      model: 'claude',
      apiKeyHandleId: cfg.apiKeyHandleId,
      baseUrlOverride: cfg.baseUrl,
    });
    const { apiKeyHandleId: _k, baseUrl: _b, ...bare } = cfg;
    expect(assistantRefFor(bare, 'm')).not.toHaveProperty('apiKeyHandleId');
  });

  it('does nothing when the assistant uses its own settings', () => {
    expect(syncAssistantProvider({})).toBe('unchanged');
  });

  it('carries a replaced key over and clears a removed provider', () => {
    useAiChatStore.getState().setSharedProvider(assistantRefFor(cfg, 'claude'));
    expect(syncAssistantProvider({ cfg })).toBe('unchanged');
    const rekeyed = { ...cfg, apiKeyHandleId: '22222222-2222-4222-8222-222222222222' };
    expect(syncAssistantProvider({ cfg: rekeyed })).toBe('updated');
    expect(useAiChatStore.getState().sharedProvider?.apiKeyHandleId).toBe(rekeyed.apiKeyHandleId);
    expect(useAiChatStore.getState().sharedProvider?.model).toBe('claude');
    expect(syncAssistantProvider({})).toBe('cleared');
    expect(useAiChatStore.getState().sharedProvider).toBeNull();
  });
});
