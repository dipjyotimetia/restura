import type {
  ChatStreamEvent,
  ChatToolCall,
  ReasoningBlock,
  StopReason,
} from '@shared/protocol/ai/types';
import type { AiLabProviderConfig } from '../types';
import type { PlaygroundCellStatus } from './cellStatus';

/** One Playground output cell: a model's streamed answer and its accounting. */
export interface CellState {
  text: string;
  /** `waiting`: queued until one of the streams ahead of it ends. */
  status: PlaygroundCellStatus;
  error?: string;
  promptTokens?: number;
  completionTokens?: number;
  cacheReadTokens?: number;
  stopReason?: StopReason;
  cost?: number | null;
  /** Tools the model called; shown, and answered by the next follow-up. */
  toolCalls?: ChatToolCall[];
  /** Signed reasoning to replay on the next turn (Anthropic). */
  reasoning?: ReasoningBlock[];
}

/**
 * Fold a non-delta stream event into a Playground cell. Returns undefined when
 * the event does not change the cell (deltas are buffered elsewhere).
 */
export function applyCellEvent(
  current: CellState | undefined,
  ev: ChatStreamEvent,
  cfg: Pick<AiLabProviderConfig, 'provider' | 'pricingKnown'>
): CellState | undefined {
  const cell: CellState = current ?? { text: '', status: 'streaming' };
  if (ev.type === 'usage') {
    // Local runtimes cost nothing; unknown pricing shows as "—", not $0.
    const cost =
      cfg.provider === 'ollama'
        ? 0
        : cfg.pricingKnown && !ev.usage.costUnknown
          ? ev.usage.estimatedCostUSD
          : null;
    return {
      ...cell,
      promptTokens: ev.usage.promptTokens,
      completionTokens: ev.usage.completionTokens,
      ...(ev.usage.cacheReadTokens ? { cacheReadTokens: ev.usage.cacheReadTokens } : {}),
      cost,
    };
  }
  if (ev.type === 'stop') return { ...cell, stopReason: ev.reason };
  if (ev.type === 'tool_call') {
    const { type: _type, ...call } = ev;
    return { ...cell, toolCalls: [...(cell.toolCalls ?? []), call] };
  }
  if (ev.type === 'reasoning') return { ...cell, reasoning: [...(cell.reasoning ?? []), ev.block] };
  if (ev.type === 'error') return { ...cell, status: 'error', error: ev.message };
  return undefined;
}
