import { describe, expect, it, vi } from 'vitest';
import { runScorer, type ScorerContext } from '../scorers';
import type { ScorerConfig } from '../types';

const ctx = (over: Partial<ScorerContext> = {}): ScorerContext => ({
  output: 'x',
  testCase: { id: 'c', vars: {}, reference: 'r' },
  latencyMs: 1,
  cost: null,
  ...over,
});

describe('tool-call arguments', () => {
  const scorer: ScorerConfig = { id: 's', kind: 'tool-call', expectedArgsFrom: 'expected' };

  it.each([
    ['1', '"1"', false],
    ['null', '{}', false],
    ['{"a":null}', '{"a":{}}', false],
    ['{"a":[1,2],"b":{"c":1}}', '{"b":{"c":1},"a":[1,2]}', true],
    ['', '{}', true],
  ])('compares %s with the expected %s', async (input, expected, passed) => {
    const result = await runScorer(
      scorer,
      ctx({ testCase: { id: 'c', vars: {}, expected }, toolCalls: [{ id: '1', name: 't', input }] })
    );
    expect(result.passed).toBe(passed);
  });
});

describe('schemas a scorer cannot use', () => {
  const nested = (depth: number): object =>
    depth === 0 ? { type: 'number' } : { anyOf: [nested(depth - 1), nested(depth - 1)] };

  it.each([
    ['5', 'scorer schema must be a JSON object or boolean'],
    ['null', 'scorer schema must be a JSON object or boolean'],
    [JSON.stringify(nested(16)), 'schema validation error'],
  ])('fails the case instead of passing it (%#)', async (schema, detail) => {
    const result = await runScorer(
      { id: 's', kind: 'json-schema', schema },
      ctx({ output: '"text"' })
    );
    expect(result).toMatchObject({ passed: false, detail: expect.stringContaining(detail) });
  });
});

describe('a pairwise judge that fails', () => {
  const scorer: ScorerConfig = {
    id: 's',
    kind: 'pairwise',
    judgeModel: { providerConfigId: 'p', model: 'm' },
    baseline: 'reference',
    passThreshold: 0.5,
  };

  it.each([[new Error('rate limited')], ['rate limited']])('says why (%s)', async (thrown) => {
    const result = await runScorer(scorer, ctx({ pairwise: vi.fn().mockRejectedValue(thrown) }));
    expect(result).toMatchObject({ passed: false, detail: 'pairwise failed: rate limited' });
  });

  it('lets a cancelled run through as cancelled', async () => {
    const pairwise = vi.fn().mockRejectedValue(new DOMException('stop', 'AbortError'));
    await expect(runScorer(scorer, ctx({ pairwise }))).rejects.toThrow('stop');
  });
});
