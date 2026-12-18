import { describe, expect, it, vi } from 'vitest';
import type { BatchStatus } from '../../protocol/ai/batch';
import type { CompletionResult } from '../../protocol/ai/types';
import { type BatchTransport, runBatch } from '../batchRun';
import { batchBlocker, type EvalCoreInput, type EvalModelPort, runEvalCore } from '../evalCore';
import type { ModelRef, ScorerConfig } from '../types';

const batched: ModelRef = { providerConfigId: 'anthropic', model: 'claude' };
const live: ModelRef = { providerConfigId: 'ollama', model: 'llama' };
const exact: ScorerConfig = { id: 's1', kind: 'exact-match', expectedFrom: 'expected' };
const ok = (text: string): CompletionResult => ({ ok: true, text, toolCalls: [] });
const noSleep = async () => undefined;

function transport(over: Partial<BatchTransport> = {}): BatchTransport {
  let polls = 0;
  return {
    submit: vi.fn(async () => 'batch-1'),
    status: vi.fn(
      async (): Promise<BatchStatus> =>
        polls++ === 0
          ? { state: 'running', total: 2, done: 1, failed: 0 }
          : { state: 'ended', total: 2, done: 2, failed: 0 }
    ),
    results: vi.fn(async () => ({ 'case-0': ok('yes'), 'case-1': ok('no') })),
    cancel: vi.fn(async () => undefined),
    ...over,
  };
}

function input(t: BatchTransport, over: Partial<EvalCoreInput> = {}): EvalCoreInput {
  const port: EvalModelPort = {
    has: () => true,
    complete: vi.fn(async () => ok('yes')),
    cost: () => 0,
    batch: (model) => (model.providerConfigId === 'anthropic' ? t : undefined),
    batchPollMs: 0,
  };
  return {
    prompt: { system: '', user: '{{q}}' },
    dataset: {
      cases: [
        { id: 'same', vars: { q: 'a' }, expected: 'yes' },
        { id: 'same', vars: { q: 'b' }, expected: 'yes' },
      ],
    },
    models: [batched, live],
    scorers: [exact],
    concurrency: 2,
    port,
    batch: true,
    ...over,
  };
}

describe('runBatch', () => {
  it('polls until the batch ends, then returns its results', async () => {
    const t = transport();
    const statuses: BatchStatus[] = [];
    const results = await runBatch(t, [], {
      signal: new AbortController().signal,
      sleep: noSleep,
      onStatus: (s) => statuses.push(s),
    });
    expect(results['case-0']?.text).toBe('yes');
    expect(statuses.map((s) => s.done)).toEqual([0, 1, 2]);
  });

  it('collects what a cancelled or expired batch answered', async () => {
    const t = transport({
      status: async () => ({ state: 'expired', total: 2, done: 1, failed: 1 }),
    });
    await runBatch(t, [], { signal: new AbortController().signal, sleep: noSleep });
    expect(t.results).toHaveBeenCalledOnce();
  });

  it('fails with the provider reason when the batch fails', async () => {
    const t = transport({
      status: async () => ({ state: 'failed', total: 1, done: 0, failed: 0, detail: 'bad model' }),
    });
    await expect(
      runBatch(t, [], { signal: new AbortController().signal, sleep: noSleep })
    ).rejects.toThrow('The provider rejected the batch: bad model (provider batch batch-1)');
    expect(t.cancel).not.toHaveBeenCalled();
    const plain = transport({
      status: async () => ({ state: 'failed', total: 1, done: 0, failed: 0 }),
    });
    await expect(
      runBatch(plain, [], { signal: new AbortController().signal, sleep: noSleep })
    ).rejects.toThrow('The provider rejected the batch.');
  });

  it('rides out a few failed status checks but not five in a row', async () => {
    let n = 0;
    const flaky = transport({
      status: async () => {
        n += 1;
        if (n < 3) throw new Error('blip');
        return { state: 'ended', total: 1, done: 1, failed: 0 };
      },
    });
    await runBatch(flaky, [], { signal: new AbortController().signal, sleep: noSleep });
    const down = transport({
      status: async () => {
        throw new Error('down');
      },
    });
    await expect(
      runBatch(down, [], { signal: new AbortController().signal, sleep: noSleep })
    ).rejects.toThrow('down (provider batch batch-1)');
    // Still running at the provider: stop it billing.
    expect(down.cancel).toHaveBeenCalledWith('batch-1');
  });

  it('retries the results download and does not cancel an ended batch', async () => {
    let n = 0;
    const flaky = transport({
      status: async () => ({ state: 'ended', total: 1, done: 1, failed: 0 }),
      results: vi.fn(async () => {
        n += 1;
        if (n < 3) throw new Error('blip');
        return { 'case-0': ok('yes') };
      }),
    });
    const got = await runBatch(flaky, [], { signal: new AbortController().signal, sleep: noSleep });
    expect(got['case-0']?.text).toBe('yes');
    const down = transport({
      status: async () => ({ state: 'ended', total: 1, done: 1, failed: 0 }),
      results: vi.fn(async () => {
        throw new Error('too large');
      }),
    });
    await expect(
      runBatch(down, [], { signal: new AbortController().signal, sleep: noSleep })
    ).rejects.toThrow('too large (provider batch batch-1)');
    expect(down.results).toHaveBeenCalledTimes(5);
    expect(down.cancel).not.toHaveBeenCalled();
  });

  it('cancels the batch at the provider when the run stops', async () => {
    const controller = new AbortController();
    const t = transport({ cancel: vi.fn(async () => Promise.reject(new Error('gone'))) });
    const waiting = runBatch(t, [], { signal: controller.signal, pollMs: 60_000 });
    await vi.waitFor(() => expect(t.submit).toHaveBeenCalled());
    controller.abort(new Error('stopped'));
    await expect(waiting).rejects.toThrow('stopped');
    expect(t.cancel).toHaveBeenCalledWith('batch-1');
  });

  it('does not start waiting when already stopped', async () => {
    const controller = new AbortController();
    controller.abort();
    const t = transport();
    await expect(runBatch(t, [], { signal: controller.signal })).rejects.toBeDefined();
    expect(t.cancel).toHaveBeenCalled();
  });
});

describe('runEvalCore in batch mode', () => {
  it('batches supported models, runs the rest live, and keys answers by case position', async () => {
    const t = transport();
    const progress = vi.fn();
    const data = input(t);
    const cells = await runEvalCore(data, progress, new AbortController().signal);
    expect(t.submit).toHaveBeenCalledWith(
      [
        { customId: 'case-0', messages: [{ role: 'user', content: 'a' }] },
        { customId: 'case-1', messages: [{ role: 'user', content: 'b' }] },
      ],
      expect.anything()
    );
    const batchedCells = cells.filter((c) => c.modelRef === batched);
    expect(batchedCells.map((c) => [c.output, c.passed, c.latencyMs]).sort()).toEqual([
      ['no', false, 0],
      ['yes', true, 0],
    ]);
    // Only the live model called complete.
    expect(data.port.complete).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ batch: { answered: 1, total: 2 }, completed: 0 })
    );
  });

  it('fails a case the batch never answered, and every case of a failed batch', async () => {
    const partial = transport({ results: async () => ({ 'case-0': ok('yes') }) });
    const cells = await runEvalCore(
      input(partial, { models: [batched] }),
      () => undefined,
      new AbortController().signal
    );
    expect(cells.map((c) => c.error).filter(Boolean)).toEqual([
      'The batch ended before this case was answered.',
    ]);
    const failing = transport({ submit: async () => Promise.reject(new Error('quota')) });
    const failed = await runEvalCore(
      input(failing, { models: [batched] }),
      () => undefined,
      new AbortController().signal
    );
    expect(failed.map((c) => c.error)).toEqual(['Batch failed: quota', 'Batch failed: quota']);
  });

  it('returns no cells when stopped while waiting', async () => {
    const controller = new AbortController();
    const t = transport({
      submit: async () => {
        controller.abort();
        return 'batch-1';
      },
    });
    expect(await runEvalCore(input(t), () => undefined, controller.signal)).toEqual([]);
  });

  it('runs live when no model has a batch API', async () => {
    const data = input(transport(), { models: [live] });
    const cells = await runEvalCore(data, () => undefined, new AbortController().signal);
    expect(cells).toHaveLength(2);
  });

  it('refuses a latency scorer', async () => {
    const latency: ScorerConfig = { id: 'l', kind: 'latency', maxMs: 100 };
    expect(batchBlocker([exact])).toBeNull();
    expect(batchBlocker([latency])).toMatch(/latency/);
    await expect(
      runEvalCore(
        input(transport(), { scorers: [latency] }),
        () => undefined,
        new AbortController().signal
      )
    ).rejects.toThrow(/latency/);
  });
});

describe('runEvalCore batch options', () => {
  it('passes tools and effort to the batch and uses the default poll delay when unset', async () => {
    const t = transport({ submit: async () => Promise.reject('offline') });
    const data = input(t, {
      models: [batched, { providerConfigId: 'gone', model: 'x' }],
      effort: 'low',
      tools: [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }],
    });
    const batch = vi.fn(data.port.batch);
    data.port = { ...data.port, has: (m) => m.providerConfigId !== 'gone', batch };
    delete data.port.batchPollMs;
    const cells = await runEvalCore(data, () => undefined, new AbortController().signal);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledWith(batched, {
      tools: [{ name: 'f', description: 'd', inputSchema: { type: 'object' } }],
      effort: 'low',
    });
    expect(cells.filter((c) => c.modelRef === batched).map((c) => c.error)).toEqual([
      'Batch failed: offline',
      'Batch failed: offline',
    ]);
  });

  it('returns nothing to batch for an empty dataset', async () => {
    const t = transport();
    await runEvalCore(
      input(t, { dataset: { cases: [] } }),
      () => undefined,
      new AbortController().signal
    );
    expect(t.submit).not.toHaveBeenCalled();
  });
});
