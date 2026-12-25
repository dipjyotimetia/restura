import { describe, expect, it, vi } from 'vitest';
import { MAX_SECRETS_PER_CALL } from '../../../../electron/shared/secret-batch';
import { createSecretBatcher, refusedSecretsMessage } from '../secretBatch';

const secret = (n: number) => ({ value: `v${n}`, label: `l${n}` });

describe('createSecretBatcher', () => {
  it('stores a large import in a few calls and hands every caller its own handle', async () => {
    const storeMany = vi.fn(async (secrets: Array<{ value: string }>) => ({
      ok: true as const,
      ids: secrets.map(({ value }) => `id-${value}`),
    }));
    const batcher = createSecretBatcher(storeMany);
    const count = MAX_SECRETS_PER_CALL * 2 + 1;
    const results = await Promise.all(
      Array.from({ length: count }, (_, n) => batcher.store(secret(n)))
    );
    expect(storeMany).toHaveBeenCalledTimes(3);
    expect(results.every((result, n) => result.ok && result.id === `id-v${n}`)).toBe(true);
    expect(batcher.refused()).toBe(0);
  });

  it('counts what was refused, one by one or as a whole', async () => {
    const storeMany = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, ids: ['a', null] })
      .mockResolvedValueOnce({ ok: false, error: 'locked' })
      .mockRejectedValueOnce(new Error('Rate limit exceeded'))
      .mockRejectedValueOnce('gone');
    const batcher = createSecretBatcher(storeMany);
    expect(await Promise.all([batcher.store(secret(1)), batcher.store(secret(2))])).toEqual([
      { ok: true, id: 'a' },
      { ok: false, error: 'The secret was refused' },
    ]);
    expect(await batcher.store(secret(3))).toEqual({ ok: false, error: 'locked' });
    expect(await batcher.store(secret(4))).toEqual({ ok: false, error: 'Rate limit exceeded' });
    expect(await batcher.store(secret(5))).toEqual({ ok: false, error: 'gone' });
    expect(batcher.refused()).toBe(4);
    expect(refusedSecretsMessage(1)).toMatch(/^1 secret could/);
    expect(refusedSecretsMessage(4)).toMatch(/^4 secrets could/);
  });
});
