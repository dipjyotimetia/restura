import { describe, expect, it } from 'vitest';
import type { McpToolDescriptor } from '../types/streaming';
import type {
  McpConformanceSession,
  McpFindingSeverity,
  McpSampleCallMode,
} from './mcp-conformance';
import { runMcpConformance } from './mcp-conformance';
import { checkToolExtras, probeServerErrors } from './mcp-conformance-bench';
import { conformanceReportToMarkdown } from './mcp-conformance-report';

class RpcError extends Error {
  readonly code: number;

  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

type Finding = { severity: McpFindingSeverity; code: string; subject?: string };

function collector() {
  const found: Finding[] = [];
  const add = (severity: McpFindingSeverity, code: string, _m: string, subject?: string) => {
    found.push({ severity, code, ...(subject ? { subject } : {}) });
  };
  return { found, add, codes: () => found.map((f) => f.code) };
}

type Handler = (method: string, params: unknown) => unknown;

function session(handler: Handler, calls: Array<{ method: string; params: unknown }> = []) {
  return {
    protocolVersion: '2025-11-25',
    serverCapabilities: {},
    serverInfo: { name: 'fake' },
    async request(method: string, params?: unknown) {
      calls.push({ method, params });
      const out = handler(method, params);
      if (out instanceof Error) throw out;
      return out;
    },
    async close() {},
  } satisfies McpConformanceSession;
}

/** The probes with positional sample-call options, as most tests need them. */
function probe(
  s: McpConformanceSession,
  caps: Record<string, unknown> | undefined,
  tools: McpToolDescriptor[],
  sampleCalls: McpSampleCallMode,
  approved: Set<string>,
  add: Parameters<typeof probeServerErrors>[4],
  taskOnly?: ReadonlySet<string>
) {
  return probeServerErrors(s, caps, tools, { sampleCalls, approved }, add, taskOnly);
}

const invalidParams = () => new RpcError('Invalid params', -32602);

const tool = (name: string, extra: Partial<McpToolDescriptor> = {}): McpToolDescriptor => ({
  name,
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  annotations: { readOnlyHint: true },
  ...extra,
});

describe('checkToolExtras', () => {
  it('flags tool names outside the spec character set or length', () => {
    const c = collector();
    checkToolExtras(
      [{ name: 'ok_name-1.v2' }, { name: 'has space' }, { name: 'x'.repeat(129) }, { name: 'ü' }],
      {},
      c.add
    );
    expect(c.found.filter((f) => f.code === 'tools.name-format').map((f) => f.subject)).toEqual([
      'has space',
      'x'.repeat(129),
      'ü',
    ]);
    expect(c.found.every((f) => f.severity === 'warning')).toBe(true);
  });

  it('skips entries without a usable name (checkTools reports those)', () => {
    const c = collector();
    checkToolExtras([null, 'str', { name: '' }, { name: 3 }], {}, c.add);
    expect(c.found).toEqual([]);
  });

  it('checks execution.taskSupport values', () => {
    const c = collector();
    checkToolExtras(
      [
        { name: 'a', execution: 'nope' },
        { name: 'b', execution: { taskSupport: 'sometimes' } },
        { name: 'c', execution: { taskSupport: 7 } },
        { name: 'd', execution: {} },
        { name: 'e', execution: { taskSupport: 'forbidden' } },
      ],
      {},
      c.add
    );
    expect(c.found).toEqual([
      { severity: 'error', code: 'tools.execution-malformed', subject: 'a' },
      { severity: 'error', code: 'tools.task-support-invalid', subject: 'b' },
      { severity: 'error', code: 'tools.task-support-invalid', subject: 'c' },
    ]);
  });

  it('flags task-capable tools on a server that does not run tool calls as tasks', () => {
    const c = collector();
    const raw = [
      { name: 'req', execution: { taskSupport: 'required' } },
      { name: 'opt', execution: { taskSupport: 'optional' } },
    ];
    checkToolExtras(raw, { tasks: { list: {} } }, c.add);
    expect(c.found).toEqual([
      { severity: 'error', code: 'tasks.tool-calls-not-declared', subject: 'req' },
      { severity: 'info', code: 'tasks.tool-calls-not-declared', subject: 'opt' },
    ]);
    for (const caps of [undefined, { tasks: { requests: 'x' } }, { tasks: { requests: {} } }]) {
      const d = collector();
      checkToolExtras(raw, caps, d.add);
      expect(d.found).toHaveLength(2);
    }
  });

  it('accepts task-capable tools when the server declares tasks.requests.tools.call', () => {
    const c = collector();
    checkToolExtras(
      [{ name: 'req', execution: { taskSupport: 'required' } }],
      { tasks: { requests: { tools: { call: {} } } } },
      c.add
    );
    expect(c.found).toEqual([]);
  });
});

describe('probeServerErrors', () => {
  const none = new Set<string>();

  it('does nothing without capabilities', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const c = collector();
    await probe(
      session(() => ({}), calls),
      undefined,
      [],
      'off',
      none,
      c.add
    );
    expect(calls).toEqual([]);
  });

  it('passes a server that answers unknown tools and task ids with -32602', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const c = collector();
    const s = session((method) => {
      if (method === 'tasks/list') {
        return {
          tasks: [
            {
              taskId: 't1',
              status: 'working',
              createdAt: '2026-12-18T00:00:00Z',
              lastUpdatedAt: '2026-12-18T00:00:01Z',
            },
          ],
        };
      }
      if (method === 'tools/call') return { content: [], isError: true };
      return invalidParams();
    }, calls);
    // The unknown tool is handled specially below; here every method returns -32602 except list.
    const unknownToolError = session((method, params) => {
      if (method === 'tools/call' && (params as { name: string }).name.startsWith('restura-')) {
        return invalidParams();
      }
      return s.request(method, params);
    }, calls);
    await probe(
      unknownToolError,
      { tasks: { list: {}, cancel: {} }, tools: {} },
      [tool('lookup')],
      'read-only',
      none,
      c.add
    );
    expect(c.found).toEqual([]);
    const methods = calls.map((x) => x.method);
    expect(methods).toEqual(
      expect.arrayContaining(['tasks/get', 'tasks/cancel', 'tasks/list', 'tools/call'])
    );
    const toolCalls = calls.filter((x) => x.method === 'tools/call').map((x) => x.params);
    expect(toolCalls).toContainEqual({ name: 'lookup', arguments: {} });
    expect(
      toolCalls.some((p) =>
        (p as { name: string }).name.match(/^restura-conformance-missing-[0-9a-f-]{36}$/)
      )
    ).toBe(true);
  });

  it('reports task methods that accept or mis-code an unknown task id', async () => {
    const c = collector();
    const s = session((method) => {
      if (method === 'tasks/get') return { taskId: 'x', status: 'completed' };
      if (method === 'tasks/cancel') return new RpcError('nope', -32603);
      if (method === 'tasks/list') return { tasks: [{ taskId: 'bad', status: 'paused' }, 4] };
      return invalidParams();
    });
    await probe(s, { tasks: { list: {}, cancel: {} } }, [], 'off', none, c.add);
    expect(c.found).toEqual([
      { severity: 'error', code: 'tasks.unknown-id-accepted', subject: 'tasks/get' },
      { severity: 'warning', code: 'tasks.cancel-unknown-id-code', subject: 'tasks/cancel' },
      { severity: 'error', code: 'tasks.task-malformed', subject: 'tasks[0]' },
      { severity: 'error', code: 'tasks.task-malformed', subject: 'tasks[1]' },
    ]);
  });

  it('reports a non-JSON-RPC task error, a failed list and a malformed list', async () => {
    const a = collector();
    await probe(
      session((m) => (m === 'tasks/list' ? new Error('boom') : new Error('plain'))),
      { tasks: { list: {} } },
      [],
      'off',
      none,
      a.add
    );
    expect(a.codes()).toEqual(['tasks.unknown-id-code', 'tasks.list-failed']);

    const b = collector();
    await probe(
      session((m) => (m === 'tasks/list' ? { items: [] } : invalidParams())),
      { tasks: { list: {} } },
      [],
      'off',
      none,
      b.add
    );
    expect(b.codes()).toEqual(['tasks.list-malformed']);
  });

  it('skips cancel and list probes the server does not declare, and flags malformed tasks caps', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const c = collector();
    await probe(session(invalidParams, calls), { tasks: {} }, [], 'off', none, c.add);
    expect(calls.map((x) => x.method)).toEqual(['tasks/get']);
    expect(c.found).toEqual([]);

    const d = collector();
    await probe(session(invalidParams), { tasks: true }, [], 'off', none, d.add);
    expect(d.codes()).toEqual(['capabilities.malformed']);
  });

  it('grades the unknown-tool answer', async () => {
    const run = async (answer: unknown) => {
      const c = collector();
      await probe(
        session(() => answer),
        { tools: {} },
        [],
        'off',
        none,
        c.add
      );
      return c.found;
    };
    expect(await run({ content: [] })).toEqual([
      { severity: 'error', code: 'tools.unknown-tool-accepted' },
    ]);
    expect(await run({ content: [], isError: true })).toEqual([
      { severity: 'warning', code: 'tools.unknown-tool-not-protocol-error' },
    ]);
    expect(await run(new RpcError('nf', -32601))).toEqual([
      { severity: 'info', code: 'tools.unknown-tool-code' },
    ]);
    expect(await run(new Error('transport'))).toEqual([]);
    expect(await run(invalidParams())).toEqual([]);
  });

  it('sends invalid arguments only to sample-eligible tools with required properties', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const c = collector();
    const tools = [
      tool('ro'),
      tool('dup'),
      tool('dup'),
      tool('noreq', { inputSchema: { type: 'object', properties: {} } }),
      tool('write', { annotations: {} }),
      tool('approvedWrite', { annotations: {} }),
      tool('nuke', { annotations: { destructiveHint: true } }),
    ];
    const s = session((_m, p) => {
      const name = (p as { name: string }).name;
      if (name.startsWith('restura-')) return invalidParams();
      return { content: [], isError: true };
    }, calls);
    await probe(s, { tools: {} }, tools, 'selected', new Set(['approvedWrite']), c.add);
    const probed = calls
      .map((x) => (x.params as { name: string }).name)
      .filter((n) => !n.startsWith('restura-'));
    expect(probed).toEqual(['ro', 'approvedWrite']);
    expect(c.found).toEqual([]);
  });

  it('does not send invalid arguments when sample calls are off', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    await probe(
      session(invalidParams, calls),
      { tools: {} },
      [tool('ro')],
      'off',
      none,
      collector().add
    );
    expect(calls).toHaveLength(1);
  });

  it('caps invalid-argument probes at five tools', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const tools = Array.from({ length: 8 }, (_, i) => tool(`t${i}`));
    await probe(
      session(() => ({ content: [], isError: true }), calls),
      { tools: {} },
      tools,
      'read-only',
      none,
      collector().add
    );
    expect(calls.filter((x) => (x.params as { name: string }).name.startsWith('t'))).toHaveLength(
      5
    );
  });

  it('grades the invalid-arguments answer', async () => {
    const run = async (answer: unknown) => {
      const c = collector();
      const s = session((_m, p) =>
        (p as { name: string }).name.startsWith('restura-') ? invalidParams() : answer
      );
      await probe(s, { tools: {} }, [tool('ro')], 'read-only', none, c.add);
      return c.found;
    };
    expect(await run({ content: [] })).toEqual([
      { severity: 'warning', code: 'tools.invalid-args-accepted', subject: 'ro' },
    ]);
    expect(await run(invalidParams())).toEqual([
      { severity: 'info', code: 'tools.invalid-args-protocol-error', subject: 'ro' },
    ]);
    expect(await run(new Error('socket closed'))).toEqual([
      { severity: 'info', code: 'tools.invalid-args-protocol-error', subject: 'ro' },
    ]);
    expect(await run(new RpcError('x', -32603))).toHaveLength(1);
  });
});

describe('probe edge cases', () => {
  const none = new Set<string>();

  it('skips task-only tools and servers on revisions before 2025-11-25 for invalid arguments', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const named = () =>
      calls
        .map((x) => (x.params as { name: string }).name)
        .filter((n) => !n.startsWith('restura-'));
    await probe(
      session(invalidParams, calls),
      { tools: {} },
      [tool('a'), tool('b')],
      'read-only',
      none,
      collector().add,
      new Set(['a'])
    );
    expect(named()).toEqual(['b']);
    calls.length = 0;
    const old = { ...session(invalidParams, calls), protocolVersion: '2025-06-18' };
    await probe(old, { tools: {} }, [tool('b')], 'read-only', none, collector().add);
    expect(named()).toEqual([]);
  });

  it('records nothing once the run is stopped', async () => {
    const controller = new AbortController();
    const c = collector();
    const calls: Array<{ method: string; params: unknown }> = [];
    const s = session(() => {
      controller.abort();
      return new Error('Conformance run aborted');
    }, calls);
    await probeServerErrors(
      s,
      { tasks: { list: {}, cancel: {} }, tools: {} },
      [tool('a'), tool('b')],
      { sampleCalls: 'read-only', approved: none, signal: controller.signal },
      c.add
    );
    expect(c.found).toEqual([]);
    expect(calls.map((x) => x.method)).toEqual(['tasks/get', 'tasks/cancel', 'tasks/list']);
  });

  it('names a malformed task by position, never by its id', async () => {
    const c = collector();
    await probe(
      session((m) =>
        m === 'tasks/list' ? { tasks: [{ taskId: 'secret-handle' }] } : invalidParams()
      ),
      { tasks: { list: {} } },
      [],
      'off',
      none,
      c.add
    );
    expect(c.found).toEqual([
      { severity: 'error', code: 'tasks.task-malformed', subject: 'tasks[0]' },
    ]);
  });

  it('returns the tools that require task execution', () => {
    expect(
      checkToolExtras(
        [
          { name: 'r', execution: { taskSupport: 'required' } },
          { name: 'o', execution: { taskSupport: 'optional' } },
        ],
        { tasks: { requests: { tools: { call: {} } } } },
        collector().add
      )
    ).toEqual(new Set(['r']));
  });
});

describe('runMcpConformance with error probes', () => {
  const server = (calls: string[]) => ({
    now: () => 1_700_000_000_000,
    async open() {
      const s = session((method) => {
        calls.push(method);
        if (method === 'tools/list') return { tools: [{ name: 'bad name', inputSchema: {} }] };
        if (method === 'tools/call') return { content: [] };
        return new RpcError('Method not found', -32601);
      });
      return { ...s, serverCapabilities: { tools: {} } };
    },
  });

  it('runs the probes only when asked, and says so in the report', async () => {
    const offCalls: string[] = [];
    const off = await runMcpConformance(server(offCalls), { eras: ['legacy'] });
    expect(offCalls).not.toContain('tools/call');
    expect(off.options.errorProbes).toBeUndefined();
    // Static name checks always run.
    expect(off.findings.map((f) => f.code)).toContain('tools.name-format');

    const onCalls: string[] = [];
    const on = await runMcpConformance(server(onCalls), { eras: ['legacy'], errorProbes: true });
    expect(onCalls).toContain('tools/call');
    expect(on.options.errorProbes).toBe(true);
    expect(on.findings.map((f) => f.code)).toContain('tools.unknown-tool-accepted');
    expect(conformanceReportToMarkdown(on)).toContain('- Error probes: on');
    expect(conformanceReportToMarkdown(off)).not.toContain('Error probes');
  });
});

describe('MCP 2026-07-28 sessions (tasks are an extension there)', () => {
  it('still checks tool names but not core task support', () => {
    const c = collector();
    const raw = [
      { name: 'bad name', execution: { taskSupport: 'required' } },
      { name: 'odd', execution: { taskSupport: 'sometimes' } },
      { name: 'junk', execution: 'x' },
    ];
    const taskOnly = checkToolExtras(raw, {}, c.add, '2026-07-28');
    expect(c.found).toEqual([
      { severity: 'warning', code: 'tools.name-format', subject: 'bad name' },
    ]);
    // A tool that needs a task still is not sent a plain invalid-arguments call.
    expect([...taskOnly]).toEqual(['bad name']);
    const legacy = collector();
    checkToolExtras(raw, {}, legacy.add, '2025-11-25');
    expect(legacy.codes()).toEqual([
      'tools.name-format',
      'tasks.tool-calls-not-declared',
      'tools.task-support-invalid',
      'tools.execution-malformed',
    ]);
  });

  it('skips the core task probes but keeps the error-handling probes', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const c = collector();
    const modern = {
      ...session(
        (method) => (method === 'tools/call' ? { content: [], isError: true } : {}),
        calls
      ),
      protocolVersion: '2026-07-28',
    };
    await probe(modern, { tasks: {}, tools: {} }, [tool('lookup')], 'read-only', new Set(), c.add);
    const methods = calls.map((x) => x.method);
    expect(methods.some((m) => m.startsWith('tasks/'))).toBe(false);
    expect(methods.filter((m) => m === 'tools/call')).toHaveLength(2);
    expect(c.codes()).toEqual(['tools.unknown-tool-not-protocol-error']);
  });
});
