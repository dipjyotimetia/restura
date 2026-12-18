import { describe, expect, it, vi } from 'vitest';
import type { CompletionResult } from '../../protocol/ai/types';
import {
  benchToolsFor,
  generateToolUseProbes,
  parseProbes,
  scoreToolUse,
  summarizeToolUse,
  type ToolUseBenchModel,
  type ToolUseBenchRequest,
} from '../mcpToolUseBench';

const weather = {
  name: 'get_weather',
  description: 'Current weather for a city',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
  },
};
const search = {
  name: 'docs.search',
  description: 'Search the docs',
  inputSchema: {
    type: 'object',
    properties: { q: { type: 'string' } },
    required: ['q'],
  },
};

const ok = (extra: Partial<CompletionResult> = {}): CompletionResult => ({
  ok: true,
  text: '',
  toolCalls: [],
  ...extra,
});

const call = (name: string, input: string) => ({ id: name, name, input });

function model(answer: (req: ToolUseBenchRequest) => CompletionResult | Error) {
  const complete = vi.fn(async (req: ToolUseBenchRequest) => {
    const out = answer(req);
    if (out instanceof Error) throw out;
    return out;
  });
  return { complete } satisfies ToolUseBenchModel;
}

describe('benchToolsFor', () => {
  it('keeps provider-safe names and rewrites the rest uniquely', () => {
    const { tools, toMcp } = benchToolsFor([
      weather,
      search,
      { name: 'docs_search' },
      { name: '...' },
      { name: 'x'.repeat(80), inputSchema: [] },
    ]);
    expect(tools.map((t) => t.name)).toEqual([
      'get_weather',
      'docs_search',
      'tool_2',
      '___',
      'x'.repeat(64),
    ]);
    expect(toMcp.get('docs_search')).toBe('docs.search');
    expect(toMcp.get('tool_2')).toBe('docs_search');
    expect(tools[4]?.inputSchema).toEqual({ type: 'object', properties: {} });
    expect(tools[2]?.description).toBe('');
  });

  it('never gives two tools the same provider name', () => {
    const { tools } = benchToolsFor([{ name: 'a.b' }, { name: 'a_b' }, { name: 'tool_1' }]);
    expect(new Set(tools.map((t) => t.name)).size).toBe(3);
  });

  it('refuses more tools than one call carries, and duplicate names', () => {
    const many = Array.from({ length: 33 }, (_, i) => ({ name: `t${i}` }));
    expect(() => benchToolsFor(many)).toThrow(/at most 32/);
    expect(() => benchToolsFor([{ name: 'a' }, { name: 'a' }])).toThrow(/twice/);
  });
});

describe('parseProbes', () => {
  const known = new Set(['get_weather', 'docs.search']);

  it('reads fenced JSON, drops unknown tools, blanks and extras per tool', () => {
    const text = `Here:\n\`\`\`json\n${JSON.stringify({
      probes: [
        { tool: 'get_weather', request: ' Is it raining in Oslo? ' },
        { tool: 'get_weather', request: 'Second weather ask' },
        { tool: 'nope', request: 'x' },
        { tool: 'docs.search', request: '   ' },
        { tool: 'docs.search', request: 'How do I configure proxies?' },
        { tool: 1, request: 'x' },
        null,
      ],
    })}\n\`\`\``;
    expect(parseProbes(text, known, 1)).toEqual([
      { tool: 'get_weather', request: 'Is it raining in Oslo?' },
      { tool: 'docs.search', request: 'How do I configure proxies?' },
    ]);
  });

  it('clips long requests', () => {
    const long = 'a'.repeat(3000);
    const [probe] = parseProbes(
      JSON.stringify({ probes: [{ tool: 'get_weather', request: long }] }),
      known,
      1
    );
    expect(probe?.request).toHaveLength(2000);
  });

  it('explains each way a reply can be unusable', () => {
    expect(() => parseProbes('no json here', known, 1)).toThrow(/did not return JSON/);
    expect(() => parseProbes('{oops}', known, 1)).toThrow(/not valid JSON/);
    expect(() => parseProbes('{"items":[]}', known, 1)).toThrow(/no "probes" list/);
    expect(() => parseProbes('{"probes":[{"tool":"x","request":"y"}]}', known, 1)).toThrow(
      /no usable probes/
    );
  });
});

describe('generateToolUseProbes', () => {
  it('asks once with every tool and a JSON schema, and parses the answer', async () => {
    const m = model(() =>
      ok({
        text: JSON.stringify({
          probes: [
            { tool: 'get_weather', request: 'Weather in Lima?' },
            { tool: 'get_weather', request: 'Is Paris sunny?' },
            { tool: 'docs.search', request: 'Find the auth guide' },
          ],
        }),
      })
    );
    const probes = await generateToolUseProbes(m, [weather, search], { perTool: 2 });
    expect(probes).toHaveLength(3);
    expect(m.complete).toHaveBeenCalledTimes(1);
    const req = m.complete.mock.calls[0]?.[0] as ToolUseBenchRequest;
    expect(req.tools).toBeUndefined();
    expect(req.responseSchema?.name).toBe('tool_use_probes');
    expect(req.prompt).toContain('- docs.search: Search the docs [parameters: q]');
    expect(req.prompt).toContain('Write 2 request(s) per tool');
  });

  it('clamps perTool to 1..3', async () => {
    const m = model(() => ok({ text: '{"probes":[{"tool":"get_weather","request":"r"}]}' }));
    await generateToolUseProbes(m, [weather], { perTool: 9 });
    expect((m.complete.mock.calls[0]?.[0] as ToolUseBenchRequest).prompt).toContain('Write 3');
    await generateToolUseProbes(m, [{ name: 'get_weather' }], { perTool: 0 });
    expect((m.complete.mock.calls[1]?.[0] as ToolUseBenchRequest).prompt).toContain(
      '- get_weather: (no description)\n'
    );
  });

  it('fails clearly on no tools, a failed call, or a cut-off reply', async () => {
    const m = model(() => ok());
    await expect(generateToolUseProbes(m, [])).rejects.toThrow(/no tools/);
    await expect(
      generateToolUseProbes(
        model(
          () =>
            ({
              ok: false,
              text: '',
              toolCalls: [],
              error: { code: 'provider', message: 'bad key' },
            }) as CompletionResult
        ),
        [weather]
      )
    ).rejects.toThrow('bad key');
    await expect(
      generateToolUseProbes(
        model(() => ({ ok: false, text: '', toolCalls: [] })),
        [weather]
      )
    ).rejects.toThrow(/probe-writing call failed/);
    await expect(
      generateToolUseProbes(
        model(() => ok({ stopReason: 'max_tokens' })),
        [weather]
      )
    ).rejects.toThrow(/output tokens/);
  });
});

describe('scoreToolUse', () => {
  const probes = [
    { tool: 'get_weather', request: 'Weather in Lima?' },
    { tool: 'docs.search', request: 'Find the auth guide' },
    { tool: 'docs.search', request: 'Find the proxy guide' },
    { tool: 'get_weather', request: 'Is Paris sunny?' },
    { tool: 'get_weather', request: 'Boom' },
    { tool: 'get_weather', request: 'Cut' },
    { tool: 'get_weather', request: 'Refused' },
    { tool: 'docs.search', request: 'Bad JSON' },
    { tool: 'docs.search', request: 'Ghost' },
  ];

  it('scores choice, argument validity, confusions and usage', async () => {
    const usage = { promptTokens: 10, completionTokens: 2, estimatedCostUSD: 0.001 };
    const m = model((req) => {
      expect(req.tools?.map((t) => t.name)).toEqual(['get_weather', 'docs_search']);
      switch (req.prompt) {
        case 'Weather in Lima?':
          return ok({ toolCalls: [call('get_weather', '{"city":"Lima"}')], usage });
        case 'Find the auth guide':
          return ok({
            toolCalls: [call('docs_search', '{"q":"auth"}'), call('get_weather', '{}')],
          });
        case 'Find the proxy guide':
          return ok({
            toolCalls: [call('get_weather', '{}')],
            usage: { ...usage, costUnknown: true },
          });
        case 'Is Paris sunny?':
          return ok({ text: 'It is sunny.' });
        case 'Boom':
          return new Error('network down');
        case 'Cut':
          return ok({ stopReason: 'max_tokens' });
        case 'Refused':
          return { ok: false, text: '', toolCalls: [] };
        case 'Bad JSON':
          return ok({ toolCalls: [call('docs_search', '{q:')] });
        default:
          return ok({ toolCalls: [call('made_up', '')] });
      }
    });
    const progress = vi.fn();
    const report = await scoreToolUse(m, [weather, search], probes, {
      concurrency: 2,
      onProgress: progress,
    });
    const byRequest = Object.fromEntries(report.results.map((r) => [r.request, r]));
    expect(byRequest['Weather in Lima?']).toMatchObject({ outcome: 'correct', args: 'valid' });
    expect(byRequest['Find the auth guide']).toMatchObject({
      outcome: 'correct',
      chosen: 'docs.search',
      callCount: 2,
      args: 'valid',
    });
    expect(byRequest['Find the proxy guide']).toMatchObject({
      outcome: 'wrong-tool',
      chosen: 'get_weather',
      args: 'invalid',
    });
    expect(byRequest['Find the proxy guide']?.argsIssue).toMatch(/city/);
    expect(byRequest['Is Paris sunny?']).toMatchObject({ outcome: 'no-call', callCount: 0 });
    expect(byRequest.Boom).toMatchObject({ outcome: 'error', error: 'network down' });
    expect(byRequest.Cut).toMatchObject({ outcome: 'error', error: /output token limit/ });
    expect(byRequest.Refused).toMatchObject({ outcome: 'error', error: 'Model call failed' });
    expect(byRequest['Bad JSON']).toMatchObject({ outcome: 'correct', args: 'not-json' });
    expect(byRequest.Ghost).toMatchObject({
      outcome: 'wrong-tool',
      chosen: 'made_up',
      args: 'unchecked',
    });

    expect(report.summary).toMatchObject({
      probes: 9,
      scored: 6,
      correct: 3,
      wrongTool: 2,
      noCall: 1,
      errors: 3,
      argsChecked: 4,
      argsValid: 2,
      accuracy: 0.5,
      argValidity: 0.5,
      promptTokens: 20,
      completionTokens: 4,
      costUnknown: true,
    });
    expect(report.confusions).toEqual([
      { expected: 'docs.search', chosen: 'get_weather', count: 1 },
      { expected: 'docs.search', chosen: 'made_up', count: 1 },
    ]);
    expect(report.perTool).toEqual([
      { tool: 'docs.search', probes: 4, correct: 2 },
      { tool: 'get_weather', probes: 2, correct: 1 },
    ]);
    expect(progress).toHaveBeenLastCalledWith(9, 9);
  });

  it('marks cost unknown when an answer reports no usage, but not for a thrown call', async () => {
    const priced = { promptTokens: 1, completionTokens: 1, estimatedCostUSD: 0.01 };
    const noUsage = await scoreToolUse(
      model(() => ok({ toolCalls: [call('get_weather', '{"city":"x"}')] })),
      [weather],
      [{ tool: 'get_weather', request: 'r' }]
    );
    expect(noUsage.summary.costUnknown).toBe(true);
    const thrown = await scoreToolUse(
      model((req) => (req.prompt === 'a' ? new Error('down') : ok({ usage: priced }))),
      [weather],
      [
        { tool: 'get_weather', request: 'a' },
        { tool: 'get_weather', request: 'b' },
      ]
    );
    expect(thrown.summary.costUnknown).toBe(false);
    expect(thrown.summary.estimatedCostUSD).toBeCloseTo(0.01);
  });

  it('leaves arguments unchecked when the schema is too complex to conclude', async () => {
    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 200; i++) deep = { anyOf: [deep, { type: 'number' }] };
    const tool = { name: 't', inputSchema: { type: 'object', properties: { a: deep } } };
    const m = model(() => ok({ toolCalls: [call('t', '{"a":true}')] }));
    const report = await scoreToolUse(m, [tool], [{ tool: 't', request: 'r' }]);
    expect(report.results[0]?.args).toBe('unchecked');
  });

  it('stops on abort', async () => {
    const controller = new AbortController();
    const m = model(() => {
      controller.abort();
      return ok();
    });
    await expect(
      scoreToolUse(m, [weather], probes.slice(0, 2), { signal: controller.signal, concurrency: 1 })
    ).rejects.toThrow();
  });
});

describe('summarizeToolUse', () => {
  it('reports null rates when nothing was scored', () => {
    const report = summarizeToolUse([{ tool: 'a', request: 'r', outcome: 'error', error: 'x' }], {
      promptTokens: 0,
      completionTokens: 0,
      estimatedCostUSD: 0,
      costUnknown: false,
    });
    expect(report.summary.accuracy).toBeNull();
    expect(report.summary.argValidity).toBeNull();
    expect(report.perTool).toEqual([]);
  });
});
