import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/features/ai/store';
import { contextDigest, conversationCost, replayablePriorTurns } from '../priorTurns';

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

describe('per-turn context digest', () => {
  it('names the request and status with query values masked', () => {
    const digest = contextDigest({
      contextRef: { kind: 'response', tabId: 't', capturedAt: 0 },
      request: {
        method: 'GET',
        url: 'https://api.example.com/users?token=abc123',
        headers: { Authorization: 'Bearer x' },
        body: 'secret body',
      },
      response: { status: 401, headers: {}, body: 'nope' },
    });
    expect(digest).toMatch(/^GET https:\/\/api\.example\.com\/users\?token=.+ → 401$/);
    expect(digest).not.toContain('abc123');
    expect(digest).not.toContain('Bearer');
    expect(digest).not.toContain('secret body');
  });

  it('names a non-HTTP protocol, an unsent request, and caps a long line', () => {
    const digest = contextDigest({
      contextRef: { kind: 'request', tabId: 't', capturedAt: 0 },
      request: {
        method: 'GRPC',
        url: `grpc://host/${'users/'.repeat(200)}`,
        headers: {},
        body: '',
        protocol: 'grpc',
      },
    });
    expect(digest).toMatch(/^grpc GRPC /);
    expect(digest?.endsWith('…')).toBe(true);
    const unsent = contextDigest({
      contextRef: { kind: 'request', tabId: 't', capturedAt: 0 },
      request: { method: 'GET', url: 'not a url', headers: {}, body: '' },
    });
    expect(unsent).toContain('(not sent)');
  });

  it('has no digest without an active request', () => {
    expect(contextDigest({ contextRef: { kind: 'none', capturedAt: 0 } })).toBeUndefined();
  });

  it('replays a user turn with its digest', () => {
    const turns = replayablePriorTurns([
      {
        id: 'u',
        role: 'user',
        text: 'why 401?',
        status: 'done',
        createdAt: 0,
        contextDigest: 'GET https://api/users → 401',
      },
    ]);
    expect(turns[0]?.content).toBe(
      'why 401?\n\n[Context at the time: GET https://api/users → 401]'
    );
  });
});
