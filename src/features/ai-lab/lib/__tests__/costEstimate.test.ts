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

  it('marks the estimate as a lower bound when a model has no price', () => {
    const estimate = estimateEvalCost({
      prompt: { system: '', user: '{{q}}' },
      cases,
      models: [{ providerConfigId: 'g', model: 'mystery' }],
      judgeModels: [],
      providers,
    });
    expect(estimate.unpricedModels).toEqual(['g:mystery']);
    expect(formatCostEstimate(estimate)).toMatch(/^≥ \$0\.0000 for 1 calls .*no price for 1 model/);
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
