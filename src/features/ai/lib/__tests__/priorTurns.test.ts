import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/features/ai/store';
import { conversationCost, replayablePriorTurns } from '../priorTurns';

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: 'x',
  role: 'assistant',
  text: 'hi',
  status: 'done',
  createdAt: 0,
  ...over,
});

describe('replayablePriorTurns', () => {
  it('drops empty, errored and streaming turns', () => {
    const turns = replayablePriorTurns([
      msg({ role: 'user', text: 'q' }),
      msg({ text: '' }),
      msg({ text: 'partial', status: 'error' }),
      msg({ text: 'part', status: 'streaming' }),
      msg({ text: 'ok' }),
    ]);
    expect(turns).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'ok' },
    ]);
  });
});

describe('conversationCost', () => {
  it('flags unknown when any message cost is unknown', () => {
    const r = conversationCost([
      msg({ usage: { promptTokens: 1, completionTokens: 1, estimatedCostUSD: 0.01 } }),
      msg({
        usage: { promptTokens: 1, completionTokens: 1, estimatedCostUSD: 0, costUnknown: true },
      }),
    ]);
    expect(r).toEqual({ total: 0.01, unknown: true });
  });
});
