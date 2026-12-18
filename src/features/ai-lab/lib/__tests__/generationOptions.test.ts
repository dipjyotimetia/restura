import { describe, expect, it } from 'vitest';
import { isEffortChoice, parseResponseSchema } from '../generationOptions';

describe('parseResponseSchema', () => {
  it('treats empty text as no schema', () => {
    expect(parseResponseSchema('  ')).toEqual({ error: null });
  });

  it('wraps a JSON object schema', () => {
    expect(parseResponseSchema('{"type":"object"}')).toEqual({
      schema: { name: 'response', schema: { type: 'object' } },
      error: null,
    });
  });

  it('rejects invalid JSON and non-object schemas', () => {
    expect(parseResponseSchema('{').error).toBeTruthy();
    expect(parseResponseSchema('[1]').error).toMatch(/JSON object/);
  });
});

describe('isEffortChoice', () => {
  it('accepts the provider default and known levels only', () => {
    expect(isEffortChoice('')).toBe(true);
    expect(isEffortChoice('xhigh')).toBe(true);
    expect(isEffortChoice('extreme')).toBe(false);
  });
});

describe('parseResponseSchema edge cases', () => {
  it('reports a non-Error parse failure and an oversized schema', () => {
    const big = JSON.stringify({ type: 'object', description: 'x'.repeat(64_001) });
    expect(parseResponseSchema(big).error).toContain('too large');
    expect(parseResponseSchema('[1]').error).toContain('JSON object');
    expect(parseResponseSchema('null').error).toContain('JSON object');
  });
});
