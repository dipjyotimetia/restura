import { MAX_RESPONSE_SIZE, megabytes } from '@shared/protocol/proxy-limits';
import { describe, expect, it } from 'vitest';
import { maxResponseBytesFromEnv } from '../max-response';

describe('maxResponseBytesFromEnv', () => {
  it('keeps 10 MB when unset or blank', () => {
    expect(maxResponseBytesFromEnv(undefined)).toBe(MAX_RESPONSE_SIZE);
    expect(maxResponseBytesFromEnv(' ')).toBe(MAX_RESPONSE_SIZE);
  });

  it('takes a whole number of MB', () => {
    expect(maxResponseBytesFromEnv('80')).toBe(megabytes(80));
  });

  it.each(['0', '201', '12.5', 'lots'])('refuses %s', (value) => {
    expect(() => maxResponseBytesFromEnv(value)).toThrow(
      `MAX_RESPONSE_MB must be a whole number from 1 to 200, got "${value}".`
    );
  });
});
