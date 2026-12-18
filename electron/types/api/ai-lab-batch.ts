// AI Lab batch calls (Anthropic Message Batches, OpenAI Batch): submit an
// eval's model calls at half price and collect the answers when the provider
// ends the batch. Keys stay in main; the renderer names the provider config.
// See electron/main/handlers/ai-lab-batch-handler.ts.
import type { BatchStatus } from '../../../shared/protocol/ai/batch';
import type {
  ChatMessageWire,
  CompletionResult,
  ReasoningEffort,
} from '../../../shared/protocol/ai/types';

export interface AiLabBatchTarget {
  provider: 'anthropic' | 'openai';
  apiKeyHandleId?: string;
  baseUrlOverride?: string;
}

type Failure = { ok: false; error: string };

export interface ElectronAiLabBatchAPI {
  batchSubmit: (
    args: AiLabBatchTarget & {
      model: string;
      rawMode: boolean;
      maxOutputTokens?: number;
      tools?: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
      effort?: ReasoningEffort;
      requests: Array<{ customId: string; messages: ChatMessageWire[] }>;
    }
  ) => Promise<{ ok: true; batchId: string } | Failure>;
  batchStatus: (
    args: AiLabBatchTarget & { batchId: string }
  ) => Promise<{ ok: true; status: BatchStatus } | Failure>;
  batchResults: (
    args: AiLabBatchTarget & { batchId: string; model: string }
  ) => Promise<{ ok: true; results: Record<string, CompletionResult> } | Failure>;
  batchCancel: (args: AiLabBatchTarget & { batchId: string }) => Promise<{ ok: true } | Failure>;
}
