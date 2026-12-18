/**
 * AI Lab batch calls (Electron-only): submit an eval's model calls through the
 * provider's batch API (Anthropic Message Batches, OpenAI Batch) and collect
 * the answers later. The renderer names a provider config by handle; the key is
 * resolved here and never crosses IPC. Every call goes through the same pinned,
 * SSRF-guarded fetcher as `complete`, and every request through the same secret
 * check (shared/protocol/ai/batch.ts).
 */
import {
  type BatchConnection,
  type BatchProvider,
  buildBatchBodies,
  cancelBatch,
  getBatchResults,
  getBatchStatus,
  submitBatch,
} from '@shared/protocol/ai/batch';
import { effectiveRawMode, scrubSecretText } from '@shared/protocol/ai/redaction';
import { createLogger } from '@shared/runtime/logger';
import { ipcMain } from 'electron';
import type { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createKeyedRateLimiter } from '../ipc/ipc-rate-limiter';
import {
  AiLabBatchCancelSchema,
  AiLabBatchResultsSchema,
  AiLabBatchStatusSchema,
  AiLabBatchSubmitSchema,
  createValidatedEventHandler,
} from '../ipc/ipc-validators';
import { buildSafeFetcher, resolveSecretFn } from './ai-lab-handler';

const log = createLogger('ai-lab-batch');

// Status polls run every 30 s per batch; submits and result reads are rare.
const batchRateLimiter = createKeyedRateLimiter(120, 60_000);
const CALL_TIMEOUT_MS = 120_000;
// Submit uploads every request (OpenAI: a file, then the batch); results can
// run to tens of megabytes. Both get a slow uplink's worth of time.
const RESULTS_TIMEOUT_MS = 10 * 60_000;
const SUBMIT_TIMEOUT_MS = 10 * 60_000;

type Target = { provider: BatchProvider; apiKeyHandleId: string; baseUrlOverride?: string };

async function connect(
  target: Target,
  timeoutMs: number
): Promise<{ conn: BatchConnection; resolvedAddress: string }> {
  const apiKey = await resolveSecretFn(target.apiKeyHandleId);
  if (!apiKey) throw new Error('API key not found for handle.');
  const { fetcher, resolvedAddress } = await buildSafeFetcher(
    target.provider,
    target.baseUrlOverride
  );
  return {
    conn: {
      fetcher,
      apiKey,
      signal: AbortSignal.timeout(timeoutMs),
      ...(target.baseUrlOverride ? { baseUrlOverride: target.baseUrlOverride } : {}),
    },
    resolvedAddress,
  };
}

function handle<T extends Target, R>(
  channel: string,
  schema: z.ZodType<T>,
  timeoutMs: number,
  run: (data: T, conn: BatchConnection, resolvedAddress: string) => Promise<R>
): void {
  ipcMain.handle(
    channel,
    createValidatedEventHandler(channel, schema, async (data, event) => {
      if (!batchRateLimiter.check(event.sender.id)) {
        return { ok: false as const, error: 'Rate limited: too many batch calls. Slow down.' };
      }
      let apiKey = '';
      try {
        const { conn, resolvedAddress } = await connect(data, timeoutMs);
        apiKey = conn.apiKey;
        return { ok: true as const, ...(await run(data, conn, resolvedAddress)) };
      } catch (e) {
        const msg = scrubSecretText(e instanceof Error ? e.message : String(e), apiKey);
        log.warn('batch call failed', { channel, provider: data.provider, error: msg });
        return { ok: false as const, error: msg };
      }
    })
  );
}

export function registerAiLabBatchHandlers(): void {
  handle(
    IPC.aiLab.batchSubmit,
    AiLabBatchSubmitSchema,
    SUBMIT_TIMEOUT_MS,
    async (data, conn, addr) => {
      const bodies = buildBatchBodies(
        {
          provider: data.provider,
          model: data.model,
          apiKeyHandleId: data.apiKeyHandleId,
          // Locality from the pinned address, never a renderer flag.
          rawMode: effectiveRawMode(data.rawMode, data.provider, addr),
          ...(data.baseUrlOverride ? { baseUrlOverride: data.baseUrlOverride } : {}),
          ...(data.maxOutputTokens ? { maxOutputTokens: data.maxOutputTokens } : {}),
          ...(data.tools ? { tools: data.tools } : {}),
          ...(data.effort ? { effort: data.effort } : {}),
        },
        data.requests
      );
      return { batchId: await submitBatch(conn, data.provider, bodies) };
    }
  );
  handle(IPC.aiLab.batchStatus, AiLabBatchStatusSchema, CALL_TIMEOUT_MS, async (data, conn) => ({
    status: await getBatchStatus(conn, data.provider, data.batchId),
  }));
  handle(
    IPC.aiLab.batchResults,
    AiLabBatchResultsSchema,
    RESULTS_TIMEOUT_MS,
    async (data, conn) => ({
      results: await getBatchResults(conn, data.provider, data.model, data.batchId),
    })
  );
  handle(IPC.aiLab.batchCancel, AiLabBatchCancelSchema, CALL_TIMEOUT_MS, async (data, conn) => {
    await cancelBatch(conn, data.provider, data.batchId);
    return {};
  });
}

export function unregisterAiLabBatchHandlers(): void {
  ipcMain.removeHandler(IPC.aiLab.batchSubmit);
  ipcMain.removeHandler(IPC.aiLab.batchStatus);
  ipcMain.removeHandler(IPC.aiLab.batchResults);
  ipcMain.removeHandler(IPC.aiLab.batchCancel);
}
