import { afterEach, expect, test, vi } from 'vitest';
import { regressionStatus, rememberRegressionStatus } from '../storage/regression-observations';

afterEach(() => vi.useRealTimers());

test('only the owning renderer can resolve the main-generated status receipt before expiry', () => {
  vi.useFakeTimers();
  const token = rememberRegressionStatus(10, 503);
  expect(regressionStatus(10, token)).toBe(503);
  expect(regressionStatus(11, token)).toBeUndefined();
  expect(regressionStatus(10, 'made-up')).toBeUndefined();
  vi.advanceTimersByTime(5 * 60_000 + 1);
  expect(regressionStatus(10, token)).toBeUndefined();
});
