/**
 * The connection the assistant sends to: an AI Lab provider when the user
 * picked one (any of AI Lab's nine kinds, one shared setup), else the
 * assistant's own active provider. Single source for the chat composer, the
 * setup card and inline AI actions.
 */
import { isLocalProvider, type Provider } from '@shared/protocol/ai/types';
import { useShallow } from 'zustand/react/shallow';
import { type AiChatState, useAiChatStore } from '@/features/ai/store';
import { AI_PROVIDER_LABELS, type ProviderReadiness, providerReadiness } from './providerReadiness';

export interface AssistantTarget {
  provider: Provider;
  model: string;
  apiKeyHandleId?: string;
  baseUrlOverride?: string;
  /** Shown in the setup card and settings. */
  label: string;
  readiness: ProviderReadiness;
}

/** Providers with no default endpoint: the user's URL is required. */
const NEEDS_BASE_URL = new Set<Provider>(['openai-compatible', 'azure-openai']);

export function resolveAssistantTarget(
  state: Pick<AiChatState, 'activeProvider' | 'providerConfigs' | 'sharedProvider'>
): AssistantTarget {
  const shared = state.sharedProvider;
  if (shared) {
    const readiness: ProviderReadiness =
      NEEDS_BASE_URL.has(shared.provider) && !shared.baseUrlOverride
        ? 'missing-base-url'
        : !isLocalProvider(shared.provider) && !shared.apiKeyHandleId
          ? 'missing-key'
          : 'ready';
    return {
      provider: shared.provider,
      model: shared.model,
      ...(shared.apiKeyHandleId ? { apiKeyHandleId: shared.apiKeyHandleId } : {}),
      ...(shared.baseUrlOverride ? { baseUrlOverride: shared.baseUrlOverride } : {}),
      label: `${shared.label} (AI Lab)`,
      readiness,
    };
  }
  const provider = state.activeProvider;
  const cfg = state.providerConfigs[provider];
  return {
    provider,
    model: cfg?.defaultModel ?? '',
    ...(cfg?.apiKeyRef?.id ? { apiKeyHandleId: cfg.apiKeyRef.id } : {}),
    ...(cfg?.baseUrlOverride ? { baseUrlOverride: cfg.baseUrlOverride } : {}),
    label: AI_PROVIDER_LABELS[provider],
    // No saved config at all is not ready even for a keyless local provider.
    readiness: cfg ? providerReadiness(provider, cfg) : providerReadiness(provider, null),
  };
}

export function useAssistantTarget(): AssistantTarget {
  const slice = useAiChatStore(
    useShallow((s) => ({
      activeProvider: s.activeProvider,
      providerConfigs: s.providerConfigs,
      sharedProvider: s.sharedProvider,
    }))
  );
  return resolveAssistantTarget(slice);
}
