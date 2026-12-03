import { describe, expect, it } from 'vitest';
import { calculateJsonDepth, validateGrpcMessage } from '../grpcValidation';

describe('G-15a/b: depth without spreading, sane cap', () => {
  it('computes depth of a huge array without a stack/argument overflow', () => {
    const big = Array.from({ length: 500_000 }, (_, i) => ({ i }));
    expect(calculateJsonDepth(big)).toBe(2);
  });

  it('accepts a legitimately recursive message deeper than 20 levels', () => {
    let payload: unknown = { leaf: 1 };
    for (let i = 0; i < 40; i++) payload = { child: payload };
    expect(validateGrpcMessage(JSON.stringify(payload)).valid).toBe(true);
  });

  it('still refuses pathological nesting', () => {
    let payload: unknown = { leaf: 1 };
    for (let i = 0; i < 150; i++) payload = { child: payload };
    expect(validateGrpcMessage(JSON.stringify(payload)).valid).toBe(false);
  });
});
