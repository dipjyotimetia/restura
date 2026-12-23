import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection } from '@/types';
import { checkResponseContract, clearContractCache } from '../contractCheck';
import { loadContractSpec } from '../specLoader';

vi.mock('../specLoader', () => ({ loadContractSpec: vi.fn() }));
const load = vi.mocked(loadContractSpec);

const check = () =>
  checkResponseContract({
    collection: {
      id: 'c',
      name: 'C',
      items: [],
      contractSpec: { kind: 'openapi', url: 'https://a.test/spec.json' },
    } as unknown as Collection,
    itemId: undefined,
    request: { method: 'GET', url: 'https://a.test/x' },
    sentUrl: 'https://a.test/x',
    response: { status: 200, headers: {}, body: '{}' },
  });

describe('contract spec cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearContractCache();
    load.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('tries a spec that failed to load again soon, and keeps one that loaded', async () => {
    load.mockResolvedValueOnce({ ok: false, stage: 'load', error: 'offline' });
    expect((await check())?.reason).toContain('offline');
    await check();
    expect(load).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(11_000);
    load.mockResolvedValueOnce({
      ok: true,
      spec: { openapi: '3.0.0', info: { title: 'T', version: '1' }, paths: {} },
      schemaDialect: 'draft-04',
    } as unknown as Awaited<ReturnType<typeof loadContractSpec>>);
    expect((await check())?.reason ?? '').not.toContain('could not be loaded');
    vi.advanceTimersByTime(60_000);
    await check();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
