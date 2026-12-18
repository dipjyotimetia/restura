import { describe, expect, it } from 'vitest';
import { applyCellEvent } from '../playgroundCell';

const priced = { provider: 'openai', pricingKnown: true } as const;

describe('applyCellEvent', () => {
  it('records usage, cache reads and a priced cost', () => {
    const cell = applyCellEvent(
      { text: 'hi', status: 'streaming' },
      {
        type: 'usage',
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          estimatedCostUSD: 0.01,
          cacheReadTokens: 4,
        },
      },
      priced
    );
    expect(cell).toMatchObject({
      promptTokens: 10,
      completionTokens: 5,
      cacheReadTokens: 4,
      cost: 0.01,
    });
  });

  it('shows unknown pricing as null and local runtimes as free', () => {
    const usage = {
      type: 'usage',
      usage: { promptTokens: 1, completionTokens: 1, estimatedCostUSD: 0 },
    } as const;
    expect(
      applyCellEvent(undefined, usage, { provider: 'openai', pricingKnown: false })?.cost
    ).toBeNull();
    expect(
      applyCellEvent(undefined, usage, { provider: 'ollama', pricingKnown: false })?.cost
    ).toBe(0);
  });

  it('keeps the stop reason and errors, and ignores deltas', () => {
    expect(
      applyCellEvent(undefined, { type: 'stop', reason: 'max_tokens' }, priced)?.stopReason
    ).toBe('max_tokens');
    expect(
      applyCellEvent(undefined, { type: 'error', code: 'provider', message: 'boom' }, priced)
    ).toMatchObject({
      status: 'error',
      error: 'boom',
    });
    expect(applyCellEvent(undefined, { type: 'delta', text: 'x' }, priced)).toBeUndefined();
  });
});
