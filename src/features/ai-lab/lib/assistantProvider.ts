// One provider setup: the assistant can use any AI Lab provider. It keeps a
// copy of the chosen config's connection (the assistant loads without the AI
// Lab), which AI Lab keeps in step whenever its providers change.
import { type SharedProviderRef, useAiChatStore } from '@/features/ai/store';
import type { AiLabProviderConfig } from '../types';

export function assistantRefFor(cfg: AiLabProviderConfig, model: string): SharedProviderRef {
  return {
    labConfigId: cfg.id,
    label: cfg.label,
    provider: cfg.provider,
    model,
    ...(cfg.apiKeyHandleId ? { apiKeyHandleId: cfg.apiKeyHandleId } : {}),
    ...(cfg.baseUrl ? { baseUrlOverride: cfg.baseUrl } : {}),
  };
}

const sameRef = (a: SharedProviderRef, b: SharedProviderRef) =>
  a.labConfigId === b.labConfigId &&
  a.label === b.label &&
  a.provider === b.provider &&
  a.model === b.model &&
  a.apiKeyHandleId === b.apiKeyHandleId &&
  a.baseUrlOverride === b.baseUrlOverride;

/**
 * Refresh the assistant's copy after AI Lab providers change: a replaced key
 * or edited URL carries over; a removed provider hands the assistant back to
 * its own settings. Returns what happened, for a toast.
 */
export function syncAssistantProvider(
  providers: Record<string, AiLabProviderConfig>
): 'unchanged' | 'updated' | 'cleared' {
  const { sharedProvider, setSharedProvider } = useAiChatStore.getState();
  if (!sharedProvider) return 'unchanged';
  const cfg = providers[sharedProvider.labConfigId];
  if (!cfg) {
    setSharedProvider(null);
    return 'cleared';
  }
  const next = assistantRefFor(cfg, sharedProvider.model);
  if (sameRef(next, sharedProvider)) return 'unchanged';
  setSharedProvider(next);
  return 'updated';
}
