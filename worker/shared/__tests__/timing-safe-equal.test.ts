import { describe, expect, it } from 'vitest';
import { timingSafeEqual } from '../timing-safe-equal';

describe('timingSafeEqual', () => {
  it('compares strings by their UTF-8 bytes', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
    expect(timingSafeEqual('é', 'é')).toBe(true);
    expect(timingSafeEqual('é', 'e')).toBe(false);
  });
});
