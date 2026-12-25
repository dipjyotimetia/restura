import type { EvalFile } from '@shared/ai-lab/evalFile';
import type { Fetcher, FetcherResponse } from '@shared/protocol/types';
import { describe, expect, it, vi } from 'vitest';
import {
  type EvalRunDependencies,
  evalRunExitCode,
  evaluateEvalFile,
  renderEvalJUnit,
  runEvalCommand,
} from '../eval';

function file(overrides: Partial<EvalFile> = {}): EvalFile {
  return {
    kind: 'restura.eval',
    schemaVersion: 1,
    name: 'Greeting',
    prompt: { system: '', user: 'Say {{word}}' },
    dataset: {
      name: 'd',
      cases: [
        { id: 'c1', vars: { word: 'hello' }, expected: 'hello' },
        { id: 'c2', vars: { word: 'bye' }, expected: 'bye', split: 'test' },
      ],
    },
    endpoints: {
      oa: { provider: 'openai', label: 'OpenAI', credentialEnv: 'OPENAI_API_KEY' },
      claude: { provider: 'anthropic', credentialEnv: 'ANTHROPIC_API_KEY' },
    },
    models: [{ providerConfigId: 'oa', model: 'gpt-6-luna' }],
    scorers: [{ id: 'exact', kind: 'exact-match', expectedFrom: 'expected' }],
    concurrency: 1,
    passThreshold: 1,
    ...overrides,
  };
}

/** OpenAI chat-completions SSE that answers with the word the prompt asked for. */
function openAiStream(text: string, withUsage = true): FetcherResponse {
  const usage = withUsage ? { usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } } : {};
  const body = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], ...usage })}`,
    'data: [DONE]',
    '',
  ].join('\n\n');
  return {
    status: 200,
    statusText: 'OK',
    headers: {},
    contentLengthHeader: null,
    text: async () => body,
    body: new Response(body).body,
  };
}

function echoFetcher(transform = (word: string) => word, withUsage = true) {
  return vi.fn<Fetcher>(async (request) => {
    const sent = JSON.parse(String(request.body)) as { messages: Array<{ content: string }> };
    const word = sent.messages.at(-1)?.content.replace('Say ', '') ?? '';
    // Let concurrent calls interleave, as real network calls would.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return openAiStream(transform(word), withUsage);
  });
}

function deps(
  input: unknown,
  fetcher: Fetcher,
  environment: Record<string, string> = { OPENAI_API_KEY: 'sk-test' }
) {
  const written: Record<string, string> = {};
  const dependencies: EvalRunDependencies = {
    readText: vi.fn().mockResolvedValue(JSON.stringify(input)),
    writeText: vi.fn(async (path: string, content: string) => {
      written[path] = content;
    }),
    fetcher,
    environment,
  };
  return { dependencies, written };
}

describe('restura eval run (#1045)', () => {
  it('passes when every cell meets the threshold and writes JSON + JUnit', async () => {
    const fetcher = echoFetcher();
    const { dependencies, written } = deps(file(), fetcher);
    const report = await evaluateEvalFile(
      '/e.json',
      { output: '/r.json', junit: '/j.xml' },
      dependencies
    );

    expect(report.status).toBe('passed');
    expect(report.passed).toBe(2);
    expect(evalRunExitCode(report)).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((fetcher.mock.calls[0]![0].headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-test'
    );
    expect(JSON.parse(written['/r.json']!).cells).toHaveLength(2);
    expect(written['/j.xml']).toContain(
      '<testsuite name="Greeting" tests="2" failures="0" errors="0"'
    );
    expect(written['/j.xml']).toContain('classname="OpenAI/gpt-6-luna" name="c1"');
  });

  it('fails below the pass threshold and records the failing scorer in JUnit', async () => {
    const fetcher = echoFetcher((word) => (word === 'bye' ? 'nope' : word));
    const { dependencies, written } = deps(file({ passThreshold: 0.75 }), fetcher);
    const report = await evaluateEvalFile('/e.json', { junit: '/j.xml' }, dependencies);
    expect(report.status).toBe('failed');
    expect(report.passRate).toBe(0.5);
    expect(evalRunExitCode(report)).toBe(1);
    expect(written['/j.xml']).toContain(
      '<failure message="1 scorer(s) failed">exact (exact-match)'
    );
  });

  it('names the cases and scorers of a file exported by the app readably', async () => {
    const id = (n: number) => `e39ffa68-0000-4000-8000-00000000000${n}`;
    const exported = file({
      dataset: {
        name: 'd',
        cases: [
          { id: id(1), vars: { word: 'hello' }, expected: 'other' },
          { id: id(2), vars: {}, expected: '' },
        ],
      },
      scorers: [{ id: id(3), kind: 'exact-match', expectedFrom: 'expected' }],
    });
    const { dependencies, written } = deps(exported, echoFetcher());
    await evaluateEvalFile('/e.json', { junit: '/j.xml' }, dependencies);
    expect(written['/j.xml']).toContain('name="Case 1 — word=hello"');
    expect(written['/j.xml']).toContain('name="Case 2"');
    expect(written['/j.xml']).toContain('<failure message="1 scorer(s) failed">exact-match');
    expect(written['/j.xml']).not.toContain('e39ffa68');
  });

  it('a lower threshold lets a partial pass through', async () => {
    const fetcher = echoFetcher((word) => (word === 'bye' ? 'nope' : word));
    const report = await evaluateEvalFile(
      '/e.json',
      {},
      deps(file({ passThreshold: 0.5 }), fetcher).dependencies
    );
    expect(report.status).toBe('passed');
  });

  it('runs judges with env credentials (no longer refused)', async () => {
    const fetcher = vi.fn<Fetcher>(async (request) => {
      if (request.url.includes('anthropic')) {
        const body = [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 0 } } })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'submit_verdict' } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ score: 0.9, pass: true, reasoning: 'good' }) } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
          `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}`,
          '',
        ].join('\n\n');
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          contentLengthHeader: null,
          text: async () => body,
          body: new Response(body).body,
        };
      }
      return openAiStream('hello');
    });
    const judged = file({
      dataset: { name: 'd', cases: [{ id: 'c1', vars: { word: 'hello' } }] },
      scorers: [
        {
          id: 'judge',
          kind: 'judge',
          judgeModel: { providerConfigId: 'claude', model: 'claude-sonnet-5-5' },
          passThreshold: 0.5,
          rubric: 'Is it a greeting?',
        },
      ],
    });
    const { dependencies } = deps(judged, fetcher, {
      OPENAI_API_KEY: 'sk-a',
      ANTHROPIC_API_KEY: 'sk-b',
    });
    const report = await evaluateEvalFile('/e.json', {}, dependencies);
    expect(fetcher.mock.calls.some(([request]) => request.url.includes('anthropic'))).toBe(true);
    expect(report.cells[0]?.scores[0]).toMatchObject({ kind: 'judge' });
  });

  it.each([
    ['a missing credential', file(), {}, /OPENAI_API_KEY/],
    ['no scorers', file({ scorers: [] }), undefined, /no scorers/],
    [
      'self-judging',
      file({
        scorers: [
          {
            id: 'j',
            kind: 'judge',
            judgeModel: { providerConfigId: 'oa', model: 'gpt-6-luna' },
            passThreshold: 0.5,
          },
        ],
      }),
      undefined,
      /model under test/,
    ],
    [
      'http-exec',
      file({ target: { kind: 'http-exec', parseFrom: 'json', protocol: 'http' } }),
      undefined,
      /desktop only/,
    ],
    [
      'a localhost runtime without --allow-localhost',
      file({
        endpoints: { oa: { provider: 'ollama', baseUrl: 'http://localhost:11434' } },
      }),
      undefined,
      /allow-localhost/,
    ],
    [
      'an unknown endpoint',
      { ...file(), models: [{ providerConfigId: 'nope', model: 'x' }] },
      undefined,
      /unknown endpoint/,
    ],
  ])('exits 2 before any model call for %s', async (_name, input, environment, pattern) => {
    const fetcher = vi.fn<Fetcher>();
    const { dependencies } = deps(input, fetcher, environment);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runEvalCommand('/e.json', {}, dependencies)).toBe(2);
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(pattern));
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
    }
  });

  it('refuses --max-cost over an unpriced model, and stops once the budget is spent', async () => {
    const unpriced = file({ models: [{ providerConfigId: 'oa', model: 'unlisted-model' }] });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(
        await runEvalCommand('/e.json', { maxCost: '1' }, deps(unpriced, vi.fn()).dependencies)
      ).toBe(2);
    } finally {
      stderr.mockRestore();
    }

    // gpt-6-luna is $0.10 per million input tokens; each call reports 1M input tokens.
    const fetcher = echoFetcher();
    const report = await evaluateEvalFile(
      '/e.json',
      { maxCost: '0.05' },
      deps(file(), fetcher).dependencies
    );
    expect(report.status).toBe('cancelled');
    expect(report.reason).toMatch(/cost budget exceeded/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(evalRunExitCode(report)).toBe(1);
  });

  it('--max-cost cancels with "cost unknown" when a call reports no usage', async () => {
    const fetcher = echoFetcher((word) => word, false);
    const report = await evaluateEvalFile(
      '/e.json',
      { maxCost: '0.01' },
      deps(file(), fetcher).dependencies
    );
    expect(report.status).toBe('cancelled');
    expect(report.reason).toMatch(/cost unknown/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(evalRunExitCode(report)).toBe(1);
  });

  it('--max-cost never lets concurrent calls overshoot the budget', async () => {
    const cases = ['a', 'b', 'c', 'd', 'e', 'f'].map((word) => ({
      id: word,
      vars: { word },
      expected: word,
    }));
    const fetcher = echoFetcher();
    // $0.10 per call: the second call reaches $0.15, nothing starts after it.
    const report = await evaluateEvalFile(
      '/e.json',
      { maxCost: '0.15', concurrency: '6' },
      deps(file({ dataset: { name: 'd', cases }, concurrency: 6 }), fetcher).dependencies
    );
    expect(report.status).toBe('cancelled');
    expect(report.reason).toMatch(/cost budget exceeded/);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(report.costUSD).toBeCloseTo(0.2);
  });

  it('reports an unpriced model as unknown cost, never $0', async () => {
    const report = await evaluateEvalFile(
      '/e.json',
      {},
      deps(file({ models: [{ providerConfigId: 'oa', model: 'unlisted-model' }] }), echoFetcher())
        .dependencies
    );
    expect(report.cells.length).toBeGreaterThan(0);
    for (const cell of report.cells) expect(cell.cost).toBeNull();
    expect(report.unpricedCalls).toBeGreaterThan(0);
  });

  it('runs only the selected split', async () => {
    const fetcher = echoFetcher();
    const report = await evaluateEvalFile(
      '/e.json',
      { split: 'test' },
      deps(file(), fetcher).dependencies
    );
    expect(report.cells.map((cell) => cell.caseId)).toEqual(['c2']);
  });

  it('escapes XML in JUnit output', () => {
    const xml = renderEvalJUnit(
      {
        kind: 'restura.eval.report',
        schemaVersion: 1,
        name: 'a<b',
        status: 'failed',
        passThreshold: 1,
        passed: 0,
        scored: 1,
        passRate: 0,
        totalCells: 1,
        costUSD: 0,
        unpricedCalls: 0,
        startedAt: '',
        finishedAt: '',
        cells: [
          {
            caseId: 'c&1',
            modelRef: { providerConfigId: 'oa', model: 'm' },
            output: '',
            ok: false,
            error: 'bad "quote"\u0001',
            latencyMs: 5,
            cost: null,
            scores: [],
            passed: false,
          },
        ],
      },
      file()
    );
    expect(xml).toContain('name="a&lt;b"');
    expect(xml).toContain('name="c&amp;1"');
    expect(xml).toContain('<error message="bad &quot;quote&quot;">');
  });
});

describe('eval outgoing-secret check follows the resolved address (B4)', () => {
  const SECRET_PROMPT = { system: '', user: 'Say {{word}} AKIAABCDEFGHIJKLMNOP' };
  const oneCase = {
    name: 'd',
    cases: [{ id: 'c1', vars: { word: 'hello' }, expected: 'hello' }],
  };

  it('an openai-compatible endpoint on a public host keeps the check (no rawMode)', async () => {
    const fetcher = echoFetcher();
    const { dependencies } = deps(
      file({
        prompt: SECRET_PROMPT,
        dataset: oneCase,
        endpoints: {
          oa: {
            provider: 'openai-compatible',
            baseUrl: 'https://api.groq.com/openai/v1',
            credentialEnv: 'OPENAI_API_KEY',
          },
        },
      }),
      fetcher
    );
    const report = await evaluateEvalFile('/e.json', {}, dependencies);
    expect(fetcher).not.toHaveBeenCalled();
    expect(report.status).not.toBe('passed');
  });

  it('a localhost Ollama runtime still skips the check (rawMode)', async () => {
    const fetcher = echoFetcher();
    const { dependencies } = deps(
      file({
        prompt: SECRET_PROMPT,
        dataset: oneCase,
        endpoints: { oa: { provider: 'ollama', baseUrl: 'http://localhost:11434' } },
      }),
      fetcher
    );
    await evaluateEvalFile('/e.json', { allowLocalhost: true }, dependencies);
    expect(fetcher).toHaveBeenCalled();
  });
});

describe('restura eval run --batch', () => {
  /** OpenAI batch API double: upload, create, one status poll, then the answers. */
  function batchFetcher() {
    let lines: Array<{ custom_id: string; body: { messages: Array<{ content: string }> } }> = [];
    return vi.fn<Fetcher>(async (request) => {
      const json = (body: unknown): FetcherResponse => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        contentLengthHeader: null,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      });
      if (request.url.endsWith('/v1/files')) {
        const jsonl =
          String(request.body)
            .split('\r\n')
            .find((l) => l.startsWith('{')) ?? '';
        lines = jsonl.split('\n').map((l) => JSON.parse(l));
        return json({ id: 'file-in' });
      }
      if (request.url.endsWith('/v1/batches')) return json({ id: 'batch_1' });
      if (request.url.endsWith('/content')) {
        return json(
          lines
            .map((line) =>
              JSON.stringify({
                custom_id: line.custom_id,
                response: {
                  status_code: 200,
                  body: {
                    choices: [
                      {
                        message: {
                          content: line.body.messages.at(-1)?.content.replace('Say ', ''),
                        },
                        finish_reason: 'stop',
                      },
                    ],
                    usage: { prompt_tokens: 1_000_000, completion_tokens: 0 },
                  },
                },
              })
            )
            .join('\n')
        );
      }
      return json({
        status: 'completed',
        request_counts: { total: 2, completed: 2, failed: 0 },
        output_file_id: 'file-out',
      });
    });
  }

  it('answers through the batch API and counts the halved cost', async () => {
    const fetcher = batchFetcher();
    const { dependencies } = deps(file(), fetcher);
    dependencies.batchPollMs = 0;
    const report = await evaluateEvalFile('/e.json', { batch: true }, dependencies);
    expect(report.status).toBe('passed');
    expect(report.batched).toBe(true);
    expect(fetcher.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual([
      '/v1/files',
      '/v1/batches',
      '/v1/batches/batch_1',
      '/v1/batches/batch_1',
      '/v1/files/file-out/content',
    ]);
  });

  it('applies the batch discount to a modelPrices override', async () => {
    const { dependencies } = deps(
      file({ modelPrices: { 'gpt-6-luna': { inputUSDPerMTok: 2, outputUSDPerMTok: 8 } } }),
      batchFetcher()
    );
    dependencies.batchPollMs = 0;
    const report = await evaluateEvalFile('/e.json', { batch: true }, dependencies);
    // 1M prompt tokens per case at $2/MTok, halved by the batch API.
    for (const cell of report.cells) expect(cell.cost).toBeCloseTo(1);
    expect(report.costUSD).toBeCloseTo(2);
  });

  it('turns batch mode on from the eval file too, and refuses it with --max-cost', async () => {
    const { dependencies } = deps(file({ batch: true }), batchFetcher());
    await expect(evaluateEvalFile('/e.json', { maxCost: '1' }, dependencies)).rejects.toThrow(
      /--max-cost cannot bound batch mode/
    );
  });

  it('refuses batch mode with a latency scorer', async () => {
    const { dependencies } = deps(
      file({ scorers: [{ id: 'l', kind: 'latency', maxMs: 10 }] }),
      batchFetcher()
    );
    await expect(evaluateEvalFile('/e.json', { batch: true }, dependencies)).rejects.toThrow(
      /latency/
    );
  });
});
