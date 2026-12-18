import { describe, expect, it, vi } from 'vitest';
import type { CompletionResult } from '../../protocol/ai/types';
import {
  buildEvalMessages,
  type EvalCoreInput,
  type EvalModelPort,
  type ExecResult,
  runEvalCore,
} from '../evalCore';
import type { ModelRef, ScorerConfig } from '../types';

const model: ModelRef = { providerConfigId: 'cfg', model: 'm1' };
const exact: ScorerConfig = { id: 's1', kind: 'exact-match', expectedFrom: 'expected' };

const okCompletion = (text: string, extra: Partial<CompletionResult> = {}): CompletionResult => ({
  ok: true,
  text,
  toolCalls: [],
  ...extra,
});

function makePort(over: Partial<EvalModelPort> = {}): EvalModelPort {
  return {
    has: () => true,
    complete: vi.fn(async () => okCompletion('yes')),
    cost: () => 0.5,
    ...over,
  };
}

function makeInput(over: Partial<EvalCoreInput> = {}): EvalCoreInput {
  return {
    prompt: { system: '', user: '{{q}}' },
    dataset: { cases: [{ id: 'c1', vars: { q: 'hi' }, expected: 'yes' }] },
    models: [model],
    scorers: [exact],
    concurrency: 2,
    port: makePort(),
    ...over,
  };
}

async function run(input: EvalCoreInput, signal = new AbortController().signal) {
  const progress = vi.fn();
  const cells = await runEvalCore(input, progress, signal);
  return { cells, progress };
}

describe('buildEvalMessages', () => {
  it('prepends a rendered system message and a single rendered user turn', () => {
    expect(
      buildEvalMessages(
        { system: ' Be {{tone}} ', user: 'Q: {{q}}' },
        { id: 'c', vars: { tone: 'kind', q: 'x' } }
      )
    ).toEqual([
      { role: 'system', content: 'Be kind' },
      { role: 'user', content: 'Q: x' },
    ]);
  });

  it('omits an empty system message and replays multi-turn cases with variables resolved', () => {
    expect(
      buildEvalMessages(
        { system: '  ', user: 'ignored' },
        {
          id: 'c',
          vars: { n: 'Ada' },
          turns: [
            { role: 'user', content: 'I am {{n}}' },
            { role: 'assistant', content: 'Hi {{n}}' },
          ],
        }
      )
    ).toEqual([
      { role: 'user', content: 'I am Ada' },
      { role: 'assistant', content: 'Hi Ada' },
    ]);
  });

  it('falls back to the prompt template when turns is empty', () => {
    expect(buildEvalMessages({ system: '', user: 'u' }, { id: 'c', vars: {}, turns: [] })).toEqual([
      { role: 'user', content: 'u' },
    ]);
  });
});

describe('runEvalCore', () => {
  it('scores a passing cell with cost, usage and a final done progress event', async () => {
    const port = makePort({
      complete: vi.fn(async () =>
        okCompletion('yes', {
          usage: { promptTokens: 3, completionTokens: 4, estimatedCostUSD: 0.1 },
        })
      ),
    });
    const { cells, progress } = await run(makeInput({ port }));
    expect(cells).toHaveLength(1);
    expect(cells[0]).toMatchObject({
      caseId: 'c1',
      ok: true,
      passed: true,
      cost: 0.5,
      usage: { promptTokens: 3, completionTokens: 4 },
    });
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ completed: 1, total: 1, done: true })
    );
  });

  it('fails the cell when the provider config is missing, without calling the model', async () => {
    const port = makePort({ has: () => false });
    const { cells } = await run(makeInput({ port }));
    expect(cells[0]).toMatchObject({
      ok: false,
      passed: false,
      error: 'provider config not found',
    });
    expect(port.complete).not.toHaveBeenCalled();
  });

  it('reports a thrown model error on the cell', async () => {
    const port = makePort({
      complete: vi.fn(async () => {
        throw new Error('invalid api key');
      }),
    });
    const { cells } = await run(makeInput({ port }));
    expect(cells[0]).toMatchObject({ ok: false, passed: false, error: 'invalid api key' });
  });

  it('stringifies a non-Error throw', async () => {
    const port = makePort({
      complete: vi.fn(async () => {
        throw 'plain';
      }),
    });
    const { cells } = await run(makeInput({ port }));
    expect(cells[0]?.error).toBe('plain');
  });

  it('uses the completion error message, or a default, for ok:false results', async () => {
    const withMsg = makePort({
      complete: async () => ({
        ok: false,
        text: '',
        toolCalls: [],
        error: { code: 'provider', message: 'denied' },
      }),
    });
    expect((await run(makeInput({ port: withMsg }))).cells[0]?.error).toBe('denied');
    const without = makePort({ complete: async () => ({ ok: false, text: '', toolCalls: [] }) });
    expect((await run(makeInput({ port: without }))).cells[0]?.error).toBe('model call failed');
  });

  it('marks a cell with no scorers as not evaluated rather than passed', async () => {
    const { cells } = await run(makeInput({ scorers: [] }));
    expect(cells[0]).toMatchObject({ passed: false, notEvaluated: true, scores: [] });
  });

  it('fails a cell whose output does not match, and passes tools through to the model', async () => {
    const port = makePort({ complete: vi.fn(async () => okCompletion('no')) });
    const tools = [{ name: 't', description: 'd', inputSchema: {} }];
    const { cells } = await run(makeInput({ port, tools: tools as never }));
    expect(cells[0]).toMatchObject({ ok: true, passed: false });
    expect(port.complete).toHaveBeenCalledWith(
      model,
      expect.any(Array),
      expect.objectContaining({ tools })
    );
  });

  it('runs every case against every model', async () => {
    const m2: ModelRef = { providerConfigId: 'cfg', model: 'm2' };
    const { cells } = await run(
      makeInput({
        models: [model, m2],
        dataset: {
          cases: [
            { id: 'a', vars: { q: '1' }, expected: 'yes' },
            { id: 'b', vars: { q: '2' }, expected: 'yes' },
          ],
        },
      })
    );
    expect(cells.map((c) => `${c.caseId}:${c.modelRef.model}`).sort()).toEqual([
      'a:m1',
      'a:m2',
      'b:m1',
      'b:m2',
    ]);
  });

  it('does not emit a trailing done event when cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    const { cells, progress } = await run(makeInput(), ac.signal);
    expect(cells).toEqual([]);
    expect(progress).not.toHaveBeenCalled();
  });

  describe('http-exec target', () => {
    const target = {
      kind: 'http-exec' as const,
      parseFrom: 'json' as const,
      protocol: 'http' as const,
    };
    const spec = JSON.stringify({ method: 'GET', url: 'https://api.test/x' });
    const exec: ExecResult = { status: 200, statusText: 'OK', body: 'yes', latencyMs: 7, ok: true };

    it('fails the cell when no request executor is injected', async () => {
      const port = makePort({ complete: async () => okCompletion(spec) });
      const { cells } = await run(makeInput({ port, target }));
      expect(cells[0]?.error).toBe('request executor unavailable');
    });

    it('fails the cell when the request cannot be extracted', async () => {
      const port = makePort({ complete: async () => okCompletion('no json here') });
      const runRequest = vi.fn();
      const { cells } = await run(makeInput({ port, target, runRequest }));
      expect(cells[0]?.error).toContain('could not extract request');
      expect(runRequest).not.toHaveBeenCalled();
    });

    it('scores the executed response body and records an excerpt', async () => {
      const port = makePort({ complete: async () => okCompletion(spec) });
      const runRequest = vi.fn(async () => ({ ...exec, body: 'yes' }));
      const { cells } = await run(makeInput({ port, target, runRequest }));
      expect(runRequest).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET', url: 'https://api.test/x' }),
        expect.any(AbortSignal)
      );
      expect(cells[0]).toMatchObject({
        passed: true,
        output: 'yes',
        executed: { status: 200, latencyMs: 7, bodyExcerpt: 'yes', ok: true },
      });
    });

    it('caps the stored body excerpt', async () => {
      const port = makePort({ complete: async () => okCompletion(spec) });
      const runRequest = vi.fn(async () => ({ ...exec, body: 'x'.repeat(5000) }));
      const { cells } = await run(makeInput({ port, target, runRequest }));
      expect(cells[0]?.executed?.bodyExcerpt).toHaveLength(2000);
    });

    it('uses the GraphQL extractor for the graphql protocol', async () => {
      const gql = JSON.stringify({ url: 'https://api.test/graphql', query: '{ a }' });
      const port = makePort({ complete: async () => okCompletion(gql) });
      const runRequest = vi.fn(async () => exec);
      const { cells } = await run(
        makeInput({ port, target: { ...target, protocol: 'graphql' }, runRequest })
      );
      expect(runRequest).toHaveBeenCalledTimes(1);
      expect(cells[0]?.ok).toBe(true);
    });

    it('reports an executor failure on the cell, keeping the model output', async () => {
      const port = makePort({ complete: async () => okCompletion(spec) });
      const runRequest = vi.fn(async () => {
        throw new Error('blocked by SSRF guard');
      });
      const { cells } = await run(makeInput({ port, target, runRequest }));
      expect(cells[0]).toMatchObject({
        passed: false,
        output: spec,
        error: 'request execution failed: blocked by SSRF guard',
      });
    });

    it('rethrows an executor failure caused by cancellation instead of recording it', async () => {
      const ac = new AbortController();
      const port = makePort({ complete: async () => okCompletion(spec) });
      const runRequest = vi.fn(async () => {
        ac.abort(new Error('user cancelled'));
        throw new Error('fetch aborted');
      });
      await expect(
        runEvalCore(makeInput({ port, target, runRequest }), vi.fn(), ac.signal)
      ).rejects.toThrow('user cancelled');
    });
  });

  describe('cancellation and scoring failures', () => {
    /** A scorer whose `kind` getter throws, simulating an unexpected scorer failure. */
    const explosive = (onAccess?: () => void): ScorerConfig => {
      const s = { id: 'boom' } as Record<string, unknown>;
      Object.defineProperty(s, 'kind', {
        get() {
          onAccess?.();
          throw new Error('scorer dependency failed');
        },
      });
      return s as unknown as ScorerConfig;
    };

    it('turns an unexpected scorer throw into a failed cell instead of rejecting the run', async () => {
      const { cells } = await run(makeInput({ scorers: [explosive()] }));
      expect(cells[0]).toMatchObject({
        ok: true,
        passed: false,
        scores: [],
        error: 'scoring failed: scorer dependency failed',
        cost: 0.5,
      });
    });

    it('rethrows the abort reason when scoring dies because the run was cancelled', async () => {
      const ac = new AbortController();
      const reason = new Error('stopped by user');
      await expect(
        runEvalCore(makeInput({ scorers: [explosive(() => ac.abort(reason))] }), vi.fn(), ac.signal)
      ).rejects.toBe(reason);
    });

    it('rethrows the abort reason when the model call fails after cancellation', async () => {
      const ac = new AbortController();
      const reason = new Error('cancelled');
      const port = makePort({
        complete: vi.fn(async () => {
          ac.abort(reason);
          throw new Error('socket closed');
        }),
      });
      await expect(runEvalCore(makeInput({ port }), vi.fn(), ac.signal)).rejects.toBe(reason);
    });
  });
});

describe('pairwise scorer sees the task', () => {
  it('passes the case vars into the pairwise judge prompt', async () => {
    const judgeModel: ModelRef = { providerConfigId: 'cfg', model: 'judge' };
    const complete = vi.fn(async (ref: ModelRef, _messages: unknown) =>
      ref.model === 'judge'
        ? okCompletion('', {
            toolCalls: [
              {
                id: 'cmp',
                name: 'submit_comparison',
                input: JSON.stringify({ winner: 'A', reasoning: 'ok' }),
              },
            ],
          })
        : okCompletion('candidate answer')
    );
    const { cells } = await run(
      makeInput({
        dataset: {
          cases: [{ id: 'c1', vars: { q: 'What is the capital of Peru?' }, reference: 'Lima' }],
        },
        scorers: [
          { id: 'p', kind: 'pairwise', judgeModel, baseline: 'reference', passThreshold: 0.5 },
        ],
        port: makePort({ complete }),
      })
    );
    expect(cells[0]?.scores[0]).toMatchObject({ kind: 'pairwise', passed: true });
    const judgeCall = complete.mock.calls.find(([ref]) => ref.model === 'judge');
    const judgeText = JSON.stringify(judgeCall?.[1]);
    expect(judgeText).toContain('What is the capital of Peru?');
  });
});

describe('runEvalCore stop reasons', () => {
  it('fails a cut-off answer without scoring and keeps the partial text', async () => {
    const port = makePort({
      complete: vi.fn(async () =>
        okCompletion('ye', {
          stopReason: 'max_tokens',
          usage: {
            promptTokens: 10,
            completionTokens: 5,
            estimatedCostUSD: 0,
            cacheReadTokens: 8,
          },
        })
      ),
    });
    const { cells } = await run(makeInput({ port }));
    expect(cells[0]).toMatchObject({
      ok: true,
      output: 'ye',
      passed: false,
      scores: [],
      stopReason: 'max_tokens',
      error: 'Cut off at the output token limit',
      usage: { promptTokens: 10, completionTokens: 5, cacheReadTokens: 8 },
    });
  });

  it('scores a refusal as the answer and marks its stop reason', async () => {
    const port = makePort({
      complete: vi.fn(async () => okCompletion('yes', { stopReason: 'refusal' })),
    });
    const { cells } = await run(makeInput({ port }));
    expect(cells[0]).toMatchObject({ passed: true, stopReason: 'refusal' });
    expect(cells[0]?.error).toBeUndefined();
  });

  it('scores a normal end of turn and records no stop reason', async () => {
    const port = makePort({
      complete: vi.fn(async () => okCompletion('yes', { stopReason: 'end' })),
    });
    const { cells } = await run(makeInput({ port }));
    expect(cells[0]?.passed).toBe(true);
    expect(cells[0]?.stopReason).toBeUndefined();
  });
});
