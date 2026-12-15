import { describe, expect, it, vi } from 'vitest';
import { createHttpOAuthAttempts } from '../security/http-oauth-attempts';

describe('main-owned HTTP OAuth attempts', () => {
  it('rejects concurrent work without calling the second authorizer', async () => {
    const attempts = createHttpOAuthAttempts(1);
    const held = Promise.withResolvers<void>();
    const first = attempts.run(1, () => held.promise);
    const rejected = vi.fn(async () => {});
    await expect(attempts.run(1, rejected)).rejects.toThrow('already active');
    await expect(attempts.run(2, rejected)).rejects.toThrow('limit');
    expect(rejected).not.toHaveBeenCalled();
    held.resolve();
    await first;
    await expect(attempts.run(2, rejected)).resolves.toBeUndefined();
  });

  it('only cancels the targeted owner and holds its slot until teardown', async () => {
    const attempts = createHttpOAuthAttempts();
    const teardown = Promise.withResolvers<void>();
    const first = attempts.run(1, async (signal) => {
      await teardown.promise;
      expect(signal.aborted).toBe(true);
    });
    const other = attempts.run(2, async (signal) => {
      await teardown.promise;
      expect(signal.aborted).toBe(false);
    });
    await Promise.resolve();
    expect(attempts.cancel(3)).toBe(false);
    expect(attempts.cancel(1)).toBe(true);
    await expect(attempts.run(1, async () => {})).rejects.toThrow('already active');
    teardown.resolve();
    await Promise.all([first, other]);
  });

  it('cancels queued authorization before it can open a browser', async () => {
    const attempts = createHttpOAuthAttempts();
    const authorize = vi.fn(async () => {});
    const pending = attempts.run(1, authorize);
    attempts.cancelAll();
    await expect(pending).rejects.toThrow();
    expect(authorize).not.toHaveBeenCalled();
  });
});
