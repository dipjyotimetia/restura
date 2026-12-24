import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, Response } from '@/types';
import { checkResponseContract, clearContractCache } from '../contractCheck';
import { loadContractSpec } from '../specLoader';

vi.mock('../specLoader', () => ({ loadContractSpec: vi.fn() }));
const load = vi.mocked(loadContractSpec);

const check = (response: Partial<Response> = {}) =>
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
    response: { status: 200, headers: {}, body: '{}', ...response },
  });

describe('a body that cannot be checked', () => {
  it('is reported as skipped, with the reason', async () => {
    clearContractCache();
    load.mockReset().mockResolvedValue({
      ok: true,
      spec: { openapi: '3.0.0', info: { title: 'T', version: '1' }, paths: {} },
      schemaDialect: 'draft-04',
    } as unknown as Awaited<ReturnType<typeof loadContractSpec>>);
    const download = { state: 'dismissed', requestId: 'q', pausedMs: 0 } as const;
    expect(await check({ body: '', download })).toMatchObject({
      status: 'skipped',
      reason: expect.stringContaining('saved to a file'),
    });
    expect(await check({ body: 'x'.repeat(11 * 1024 * 1024) })).toMatchObject({
      status: 'skipped',
      reason: expect.stringContaining('over 10 MB'),
    });
  });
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
