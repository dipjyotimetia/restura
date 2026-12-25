import { afterEach, describe, expect, it, vi } from 'vitest';
import { retryAfterSeconds } from '../retry-after';

describe('retryAfterSeconds', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns undefined without headers or without the header', () => {
    expect(retryAfterSeconds(undefined)).toBeUndefined();
    expect(retryAfterSeconds({ other: '1' })).toBeUndefined();
  });

  it('reads delta-seconds case-insensitively', () => {
    expect(retryAfterSeconds({ 'RETRY-AFTER': ' 12 ' })).toBe(12);
    expect(retryAfterSeconds(new Headers({ 'Retry-After': '3' }))).toBe(3);
    expect(retryAfterSeconds({ 'retry-after': ['4', '9'] })).toBe(4);
  });

  it('reads an HTTP date relative to now and clamps past dates to zero', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    expect(retryAfterSeconds({ 'retry-after': 'Tue, 01 Jan 2030 00:00:30 GMT' })).toBe(30);
    expect(retryAfterSeconds({ 'retry-after': 'Mon, 31 Dec 2029 00:00:00 GMT' })).toBe(0);
  });

  it('returns undefined for an unparseable value', () => {
    expect(retryAfterSeconds({ 'retry-after': 'soon' })).toBeUndefined();
  });
});
