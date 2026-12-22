// The desktop batch transport: provider batch calls over IPC to Electron main,
// which holds the key. Only Anthropic and OpenAI configs have one.
import type { BatchTransport } from '@shared/ai-lab/batchRun';
import { supportsBatch } from '@shared/protocol/ai/batch';
import type { AiToolDef, ReasoningEffort } from '@shared/protocol/ai/types';
import { getElectronAPI } from '@/lib/shared/platform';
import type { AiLabProviderConfig } from '../types';

function unwrap<T extends { ok: true }>(res: T | { ok: false; error: string }): T {
  if (!res.ok) throw new Error(res.error);
  return res;
}

export function desktopBatchTransport(
  cfg: AiLabProviderConfig,
  model: string,
  options: { tools?: AiToolDef[]; effort?: ReasoningEffort; sendUnredactedToCloud?: boolean }
): BatchTransport | undefined {
  const api = getElectronAPI()?.aiLab;
  const provider = cfg.provider;
  if (!api || !supportsBatch(provider) || !cfg.apiKeyHandleId) return undefined;
  const target = {
    provider,
    apiKeyHandleId: cfg.apiKeyHandleId,
    ...(cfg.baseUrl ? { baseUrlOverride: cfg.baseUrl } : {}),
  };
  return {
    async submit(items) {
      const res = unwrap(
        await api.batchSubmit({
          ...target,
          model,
          rawMode: options.sendUnredactedToCloud === true,
          ...(options.tools ? { tools: options.tools } : {}),
          ...(options.effort ? { effort: options.effort } : {}),
          requests: items,
        })
      );
      return res.batchId;
    },
    async status(batchId) {
      const res = unwrap(await api.batchStatus({ ...target, batchId }));
      return res.status;
    },
    async results(batchId) {
      const res = unwrap(await api.batchResults({ ...target, batchId, model }));
      return res.results;
    },
    async cancel(batchId) {
      unwrap(await api.batchCancel({ ...target, batchId }));
    },
  };
}
