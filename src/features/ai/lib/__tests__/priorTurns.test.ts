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

describe('replayablePriorTurns limits', () => {
  it('drops whitespace-only turns and keeps only the most recent `limit` turns', () => {
    const many = Array.from({ length: 30 }, (_, i) => msg({ id: String(i), text: `t${i}` }));
    const turns = replayablePriorTurns([msg({ text: '  \n' }), ...many]);
    expect(turns).toHaveLength(20);
    expect(turns[0]?.content).toBe('t10');
    expect(turns.at(-1)?.content).toBe('t29');
    expect(replayablePriorTurns(many, 2).map((t) => t.content)).toEqual(['t28', 't29']);
  });

  it('returns nothing for an empty conversation', () => {
    expect(replayablePriorTurns([])).toEqual([]);
  });
});

describe('conversationCost totals', () => {
  it('is zero and known for an empty conversation or messages without usage', () => {
    expect(conversationCost([])).toEqual({ total: 0, unknown: false });
    expect(conversationCost([msg({})])).toEqual({ total: 0, unknown: false });
  });

  it('sums priced messages', () => {
    const u = (c: number) => ({ promptTokens: 1, completionTokens: 1, estimatedCostUSD: c });
    expect(conversationCost([msg({ usage: u(0.25) }), msg({ usage: u(0.5) })])).toEqual({
      total: 0.75,
      unknown: false,
    });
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
