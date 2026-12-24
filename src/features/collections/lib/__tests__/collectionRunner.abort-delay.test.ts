import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunContext } from '@/features/registry/types';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Response as ApiResponse, Collection, HttpRequest } from '@/types';
import type { RunnableRequest } from '../flattenRunnables';

let onCall: (index: number) => void = () => {};
let callIndex = 0;

const runRequestMock = vi.fn(async (_req: unknown, _ctx: RunContext): Promise<ApiResponse> => {
  onCall(callIndex++);
  return {
    id: 'r',
    requestId: 'req',
    status: 200,
    statusText: 'OK',
    headers: {},
    body: '',
    size: 0,
    time: 1,
    timestamp: Date.now(),
  };
});

vi.mock('@/features/registry/registry', () => ({
  protocolRegistry: {
    get: (id: string) =>
      id === 'http'
        ? { id: 'http', runRequest: runRequestMock, injectVariables: (r: unknown) => r }
        : undefined,
  },
}));

import { runCollection } from '../collectionRunner';

function runnable(id: string): RunnableRequest {
  const request: HttpRequest = {
    id,
    name: id,
    type: 'http',
    method: 'GET',
    url: 'https://example.test',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
  return { itemId: id, name: id, request };
}

const collection: Collection = { id: 'c', name: 'C', items: [] };

beforeEach(() => {
  callIndex = 0;
  onCall = () => {};
  runRequestMock.mockClear();
  useCollectionStore.setState({ collections: [collection], activeCollectionId: null });
});

const base = (delayMs: number) => ({
  collection,
  scopeName: 'C',
  runnables: [runnable('1'), runnable('2')],
  baseVars: {},
  iterations: 1,
  dataRows: [],
  delayMs,
  stopOnFailure: false,
});

describe('runCollection abort + delay edge cases', () => {
  it('marks a request that Stop cancelled as stopped, not failed, even as the last one', async () => {
    const ac = new AbortController();
    onCall = (i) => {
      if (i !== 1) return;
      ac.abort();
      throw new DOMException('Request aborted', 'AbortError');
    };
    const progress = vi.fn();
    const result = await runCollection({ ...base(0), stopOnFailure: true }, progress, ac.signal);
    expect(result.outcome).toBe('aborted');
    expect(result.summary).toMatchObject({ passed: 1, failed: 0, skipped: 1 });
    expect(result.requests[1]).toMatchObject({
      status: 'skipped',
      skippedReason: 'Stopped before it finished',
    });
    expect(result.requests[1]?.error).toBeUndefined();
    expect(progress.mock.lastCall?.[0]).toMatchObject({ done: true, outcome: 'aborted' });
  });

  it('times a request by its response, leaving its scripts out', async () => {
    runRequestMock.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        id: 'r',
        requestId: 'q',
        status: 200,
        headers: {},
        body: '',
        time: 7,
      } as ApiResponse;
    });
    const result = await runCollection(base(0), () => {}, new AbortController().signal);
    expect(result.requests[0]?.durationMs).toBe(7);
  });

  it('is completed, not aborted, when Stop is pressed during the final request', async () => {
    const ac = new AbortController();
    onCall = (i) => {
      if (i === 1) ac.abort();
    };
    const result = await runCollection(base(0), () => {}, ac.signal);
    expect(result.requests).toHaveLength(2);
    expect(result.outcome).toBe('completed');
  });

  it('is aborted when Stop prevented requests from running', async () => {
    const ac = new AbortController();
    onCall = (i) => {
      if (i === 0) ac.abort();
    };
    const result = await runCollection(base(0), () => {}, ac.signal);
    expect(result.requests).toHaveLength(1);
    expect(result.outcome).toBe('aborted');
  });

  it('does not wait after the final request of the final iteration', async () => {
    const started = Date.now();
    await runCollection(base(400), () => {}, new AbortController().signal);
    const elapsed = Date.now() - started;
    // One inter-request delay (400ms) only, not two.
    expect(elapsed).toBeGreaterThanOrEqual(350);
    expect(elapsed).toBeLessThan(700);
  });
});

describe('runCollection results of unusual requests', () => {
  const run = (runnables: RunnableRequest[], signal = new AbortController().signal) =>
    runCollection({ ...base(0), runnables }, () => {}, signal);

  it('skips a request whose protocol is unknown, with the reason', async () => {
    const odd = runnable('1');
    odd.request = { ...odd.request, type: 'telepathy' } as never;
    const { requests, outcome } = await run([odd]);
    expect(requests).toMatchObject([
      { status: 'skipped', skippedReason: 'Unknown protocol: telepathy' },
    ]);
    expect(outcome).toBe('completed');
  });

  it('times a response that carries no time by the clock', async () => {
    runRequestMock.mockImplementationOnce(
      async () => ({ status: 200, statusText: 'OK', headers: {}, body: '', size: 0 }) as never
    );
    const { requests } = await run([runnable('1')]);
    expect(requests[0]?.status).toBe('success');
    expect(requests[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('shows what a request threw even when it was not an Error', async () => {
    runRequestMock.mockRejectedValueOnce('socket gone');
    const { requests } = await run([runnable('1')]);
    expect(requests).toMatchObject([{ status: 'failed', error: 'socket gone' }]);
  });
});
