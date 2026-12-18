import { describe, expect, it, vi } from 'vitest';
import type { BatchStatus } from '../../protocol/ai/batch';
import { type BatchTransport, runBatch } from '../batchRun';

const noSleep = async () => undefined;

function transport(over: Partial<BatchTransport> = {}): BatchTransport {
  return {
    submit: vi.fn(async () => 'batch-9'),
    status: vi.fn(
      async (): Promise<BatchStatus> => ({ state: 'ended', total: 1, done: 1, failed: 0 })
    ),
    results: vi.fn(async () => ({})),
    cancel: vi.fn(async () => undefined),
    ...over,
  };
}

describe('runBatch edges', () => {
  it('stops at once when the run is stopped before the next wait', async () => {
    const controller = new AbortController();
    const t = transport({
      status: vi.fn(
        async (): Promise<BatchStatus> => ({ state: 'running', total: 1, done: 0, failed: 0 })
      ),
    });
    let checks = 0;
    const run = runBatch(t, [], {
      signal: controller.signal,
      pollMs: 1,
      onStatus: () => {
        checks += 1;
        // The first report comes before any wait; stop after the first poll.
        if (checks === 2) controller.abort(new Error('user stopped'));
      },
    });
    await expect(run).rejects.toThrow('user stopped');
    expect(t.status).toHaveBeenCalledTimes(1);
    expect(t.cancel).toHaveBeenCalledWith('batch-9');
  });

  it('does not retry a status check that failed because the run stopped', async () => {
    const controller = new AbortController();
    const t = transport({
      status: vi.fn(async () => {
        controller.abort();
        throw new Error('fetch aborted');
      }),
    });
    await expect(runBatch(t, [], { signal: controller.signal, sleep: noSleep })).rejects.toThrow(
      'fetch aborted'
    );
    expect(t.status).toHaveBeenCalledTimes(1);
    expect(t.cancel).toHaveBeenCalled();
  });

  it('names the batch when a non-Error failure ends the run', async () => {
    const t = transport({
      status: vi.fn(async () => Promise.reject('offline')),
    });
    await expect(
      runBatch(t, [], { signal: new AbortController().signal, sleep: noSleep })
    ).rejects.toThrow('offline (provider batch batch-9)');
  });
});
