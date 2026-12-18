// `restura eval run` batch transport: the eval file's Anthropic and OpenAI
// models answer through their batch APIs, dialled through the same guarded
// fetcher as live calls and checked by the same secret guard.
import type { BatchTransport } from '@shared/ai-lab/batchRun';
import {
  buildBatchBodies,
  cancelBatch,
  getBatchResults,
  getBatchStatus,
  submitBatch,
  supportsBatch,
} from '@shared/protocol/ai/batch';
import type { AiToolDef, CompletionResult, ReasoningEffort } from '@shared/protocol/ai/types';
import type { Fetcher } from '@shared/protocol/types';
import { guardedUndiciFetcher } from '../runner/undiciFetcher.js';
import type { ResolvedEvalEndpoint } from './eval.js';

const CANCEL_TIMEOUT_MS = 30_000;

export function cliBatchTransport(
  resolved: ResolvedEvalEndpoint | undefined,
  model: string,
  options: { tools?: AiToolDef[]; effort?: ReasoningEffort },
  fetcher: Fetcher | undefined,
  /** Counts each answer's cost toward the run's spend. */
  onAnswer: (result: CompletionResult) => void
): BatchTransport | undefined {
  if (!resolved) return undefined;
  const provider = resolved.endpoint.provider;
  if (!supportsBatch(provider) || !resolved.apiKey) return undefined;
  const { endpoint, apiKey, rawMode, allowLocal } = resolved;
  const conn = (signal: AbortSignal) => ({
    fetcher: fetcher ?? guardedUndiciFetcher(allowLocal, allowLocal),
    apiKey,
    signal,
    ...(endpoint.baseUrl ? { baseUrlOverride: endpoint.baseUrl } : {}),
  });
  return {
    submit: (items, signal) =>
      submitBatch(
        conn(signal),
        provider,
        buildBatchBodies(
          {
            provider,
            model,
            apiKeyHandleId: '',
            rawMode,
            ...(endpoint.baseUrl ? { baseUrlOverride: endpoint.baseUrl } : {}),
            ...(options.tools ? { tools: options.tools } : {}),
            ...(options.effort ? { effort: options.effort } : {}),
          },
          items
        )
      ),
    status: (batchId, signal) => getBatchStatus(conn(signal), provider, batchId),
    async results(batchId, signal) {
      const results = await getBatchResults(conn(signal), provider, model, batchId);
      for (const result of Object.values(results)) if (result.ok) onAnswer(result);
      return results;
    },
    cancel: (batchId) =>
      cancelBatch(conn(AbortSignal.timeout(CANCEL_TIMEOUT_MS)), provider, batchId),
  };
}
