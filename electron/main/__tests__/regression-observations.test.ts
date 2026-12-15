import { afterEach, expect, test, vi } from 'vitest';
import {
  consumeRegressionStatus,
  regressionStatus,
  rememberRegressionStatus,
} from '../storage/regression-observations';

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

test('preview and wrong owner leave the receipt intact; concurrent accepts can claim it once', async () => {
  const token = rememberRegressionStatus(10, 200);
  expect(regressionStatus(10, token)).toBe(200);
  expect(consumeRegressionStatus(11, token)).toBeUndefined();
  const claims = await Promise.all([
    Promise.resolve().then(() => consumeRegressionStatus(10, token)),
    Promise.resolve().then(() => consumeRegressionStatus(10, token)),
  ]);
  expect(claims).toEqual([200, undefined]);
  expect(regressionStatus(10, token)).toBeUndefined();
});
