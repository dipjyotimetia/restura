import { describe, expect, it } from 'vitest';
import type { AiLabProviderConfig } from '../../types';
import {
  ASSUMED_OUTPUT_TOKENS,
  estimateArenaCost,
  estimateEvalCost,
  formatCostEstimate,
  priceFor,
} from '../costEstimate';

const anthropic = {
  id: 'a',
  provider: 'anthropic',
  label: 'Anthropic',
  pricingKnown: true,
  isLocal: false,
  models: ['claude-haiku-5-5'],
} as AiLabProviderConfig;
const gateway = {
  id: 'g',
  provider: 'openai-compatible',
  label: 'Gateway',
  pricingKnown: false,
  isLocal: false,
  models: ['mystery'],
} as AiLabProviderConfig;
const providers = { a: anthropic, g: gateway };
const cases = [{ id: 'c1', vars: { q: 'x'.repeat(400) } }];

describe('priceFor', () => {
  it('uses the static price table and reports an unknown price as null', () => {
    expect(priceFor(anthropic, 'claude-haiku-5-5')).toEqual({ input: 0.1, output: 0.5 });
    expect(priceFor(gateway, 'mystery')).toBeNull();
  });
});

describe('estimateEvalCost', () => {
  it('counts one call per case and model plus one per judge', () => {
    const estimate = estimateEvalCost({
      prompt: { system: '', user: '{{q}}' },
      cases,
      models: [{ providerConfigId: 'a', model: 'claude-haiku-5-5' }],
      judgeModels: [{ providerConfigId: 'a', model: 'claude-haiku-5-5' }],
      providers,
    });
    expect(estimate.calls).toBe(2);
    expect(estimate.inputTokens).toBeGreaterThanOrEqual(100);
    expect(estimate.usd).toBeGreaterThan(0);
    expect(estimate.unpricedModels).toEqual([]);
  });

  it('halves batchable model calls in batch mode, but not the judges', () => {
    const args = {
      prompt: { system: '', user: '{{q}}' },
      cases,
      models: [{ providerConfigId: 'a', model: 'claude-haiku-5-5' }],
      judgeModels: [] as Array<{ providerConfigId: string; model: string }>,
      providers,
    };
    const live = estimateEvalCost(args).usd;
    expect(estimateEvalCost({ ...args, batch: true }).usd).toBeCloseTo(live / 2);
    const judged = { ...args, judgeModels: args.models };
    expect(estimateEvalCost({ ...judged, batch: true }).usd).toBeCloseTo(
      estimateEvalCost(judged).usd - live / 2
    );
  });

  it('marks the estimate as a lower bound when a model has no price', () => {
    const estimate = estimateEvalCost({
      prompt: { system: '', user: '{{q}}' },
      cases,
      models: [{ providerConfigId: 'g', model: 'mystery' }],
      judgeModels: [],
      providers,
    });
    expect(estimate.unpricedModels).toEqual(['g:mystery']);
    expect(formatCostEstimate(estimate)).toBe(
      'At least $0.0000 for 1 model call. 1 model has no known price.'
    );
  });
});

describe('estimateArenaCost', () => {
  it('counts contestants per case and both judge orders per pair', () => {
    const estimate = estimateArenaCost({
      system: '',
      cases,
      models: [
        { providerConfigId: 'a', model: 'claude-haiku-5-5' },
        { providerConfigId: 'g', model: 'mystery' },
      ],
      judge: { providerConfigId: 'a', model: 'claude-haiku-5-5' },
      providers,
    });
    expect(estimate.calls).toBe(4);
    expect(estimate.outputTokens).toBeGreaterThanOrEqual(2 * ASSUMED_OUTPUT_TOKENS);
  });
});

describe('cost estimate edge cases', () => {
  it('prices local, discovered and unknown providers', () => {
    expect(priceFor(undefined, 'm')).toBeNull();
    expect(priceFor({ ...gateway, provider: 'ollama' } as AiLabProviderConfig, 'm')).toEqual({
      input: 0,
      output: 0,
    });
    expect(priceFor({ ...gateway, costPolicy: 'local-zero' } as AiLabProviderConfig, 'm')).toEqual({
      input: 0,
      output: 0,
    });
    const discovered = {
      ...gateway,
      modelDetails: { mystery: { pricing: { promptPerMTokUSD: 1, completionPerMTokUSD: 2 } } },
    } as AiLabProviderConfig;
    expect(priceFor(discovered, 'mystery')).toEqual({ input: 1, output: 2 });
    expect(priceFor({ ...gateway, provider: 'nope' } as never, 'm')).toBeNull();
  });

  it('counts both pairwise orders for an arena judge and multi-turn cases', () => {
    const estimate = estimateArenaCost({
      system: 'sys',
      cases: [{ id: 'c1', vars: {}, turns: [{ role: 'user', content: 'hello there' }] } as never],
      models: [
        { providerConfigId: 'a', model: 'claude-haiku-5-5' },
        { providerConfigId: 'g', model: 'mystery' },
      ],
      judge: { providerConfigId: 'a', model: 'claude-haiku-5-5' },
      providers,
    });
    expect(estimate.calls).toBe(4);
    expect(estimate.unpricedModels).toEqual(['g:mystery']);
  });

  it('formats large, tiny, free and multi-unpriced estimates', () => {
    const base = { calls: 1, inputTokens: 2_000_000, outputTokens: 0, usd: 0, unpricedModels: [] };
    expect(formatCostEstimate(base)).toBe('$0 for 1 model call');
    expect(formatCostEstimate({ ...base, inputTokens: 5_000, usd: 0.001 })).toBe(
      'About $0.0010 for 1 model call'
    );
    expect(
      formatCostEstimate({ ...base, inputTokens: 10, usd: 3, unpricedModels: ['x', 'y'] })
    ).toBe('At least $3.00 for 1 model call. 2 models have no known price.');
    expect(formatCostEstimate({ ...base, usd: 1, unpricedModels: ['x'] })).toContain(
      '1 model has no known price'
    );
    expect(formatCostEstimate({ ...base, usd: 1, unpricedModels: ['x', 'y'] })).toContain(
      '2 models have no known price'
    );
  });
});
