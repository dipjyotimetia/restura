import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response as ApiResponse, HttpRequest } from '@/types';
import {
  type ConsoleEntry,
  createConsoleEntry,
  createProtocolConsoleEntry,
  diskEntryToHttpRequest,
  entryToCurl,
  entryToGraphqlRequest,
  entryToGrpcRequest,
  entryToHttpRequest,
  estimateRequestSize,
  useConsoleStore,
} from '../useConsoleStore';

const response = (body = 'ok'): ApiResponse => ({
  id: 'r',
  requestId: 'q',
  status: 200,
  statusText: 'OK',
  headers: {},
  body,
  size: body.length,
  time: 1,
  timestamp: 1,
});

const httpRequest = (over: Partial<HttpRequest> = {}): HttpRequest =>
  ({
    id: 'q',
    name: 'q',
    type: 'http',
    method: 'POST',
    url: 'https://api.example.com/x',
    headers: [],
    params: [],
    body: { type: 'json', raw: '{"a":1}' },
    auth: { type: 'none' },
    ...over,
  }) as HttpRequest;

function resetStore() {
  useConsoleStore.setState({
    entries: [],
    frames: [],
    selectedEntryId: null,
    captureEnabled: true,
    preserveOnSend: true,
  });
}

const MB = 1024 * 1024;

describe('useConsoleStore live capture caps', () => {
  beforeEach(resetStore);

  it('truncates an oversized request body and keeps a small response intact', () => {
    const entry = createConsoleEntry(
      httpRequest({ body: { type: 'text', raw: 'x'.repeat(6 * MB) } }),
      response('small'),
      {}
    );
    useConsoleStore.getState().addEntry(entry);
    const stored = useConsoleStore.getState().entries[0]!;
    expect(stored.bodyTruncated).toBe(true);
    expect(stored.request.body!.length).toBeLessThan(6 * MB);
    expect(stored.response.body).toBe('small');
  });

  it('truncates an oversized response body and keeps a small request intact', () => {
    const entry = createConsoleEntry(httpRequest(), response('y'.repeat(6 * MB)), {});
    useConsoleStore.getState().addEntry(entry);
    const stored = useConsoleStore.getState().entries[0]!;
    expect(stored.bodyTruncated).toBe(true);
    expect(stored.response.body.length).toBeLessThan(6 * MB);
    expect(stored.request.body).toBe('{"a":1}');
  });

  it('does not flag entries whose bodies are within the cap', () => {
    useConsoleStore.getState().addEntry(createConsoleEntry(httpRequest(), response(), {}));
    expect(useConsoleStore.getState().entries[0]!.bodyTruncated).toBeUndefined();
  });
});

describe('useConsoleStore persistence repair', () => {
  beforeEach(resetStore);

  const merge = () =>
    useConsoleStore.persist.getOptions().merge as (
      persisted: unknown,
      current: unknown
    ) => { entries: ConsoleEntry[]; selectedEntryId: string | null };
  const partialize = () =>
    useConsoleStore.persist.getOptions().partialize as (s: unknown) => {
      entries: ConsoleEntry[];
    };

  function persistedEntry(id: string) {
    return JSON.parse(
      JSON.stringify({ ...createConsoleEntry(httpRequest(), response(), {}), id })
    ) as ConsoleEntry;
  }

  it('keeps valid persisted entries and a selection that still exists', () => {
    const result = merge()(
      { entries: [persistedEntry('a'), persistedEntry('b')], selectedEntryId: 'b' },
      useConsoleStore.getState()
    );
    expect(result.entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(result.selectedEntryId).toBe('b');
  });

  it('clears the selection when the selected entry was dropped as invalid', () => {
    const result = merge()(
      { entries: [persistedEntry('a'), { bogus: true }], selectedEntryId: 'gone' },
      useConsoleStore.getState()
    );
    expect(result.entries.map((e) => e.id)).toEqual(['a']);
    expect(result.selectedEntryId).toBeNull();
  });

  it('keeps a null selection untouched', () => {
    const result = merge()(
      { entries: [persistedEntry('a')], selectedEntryId: null },
      useConsoleStore.getState()
    );
    expect(result.selectedEntryId).toBeNull();
  });

  it('returns the current state unchanged when nothing was persisted', () => {
    const current = useConsoleStore.getState();
    expect(merge()(undefined, current)).toBe(current);
  });

  it('trims persisted bodies and script log messages, tolerating entries without either', () => {
    const big = 'z'.repeat(100 * 1024);
    const withLogs = {
      ...createConsoleEntry(httpRequest({ body: { type: 'text', raw: big } }), response(big), {}, [
        { type: 'log', message: 'm'.repeat(10 * 1024), timestamp: 1 },
      ]),
      id: 'with',
    } as ConsoleEntry;
    const plain = {
      ...createConsoleEntry(httpRequest({ body: { type: 'none' } }), response(), {}),
      id: 'plain',
    } as ConsoleEntry;
    useConsoleStore.setState({ entries: [withLogs, plain] });
    const out = partialize()(useConsoleStore.getState()).entries;
    const trimmedWith = out.find((e) => e.id === 'with')!;
    expect(trimmedWith.request.body!.length).toBeLessThan(big.length);
    expect(trimmedWith.response.body.length).toBeLessThan(big.length);
    expect(trimmedWith.scriptLogs![0]!.message.length).toBeLessThan(10 * 1024);
    const trimmedPlain = out.find((e) => e.id === 'plain')!;
    expect(trimmedPlain.request).not.toHaveProperty('body');
    expect(trimmedPlain.scriptLogs).toBeUndefined();
  });
});

describe('useConsoleStore.removeEntry', () => {
  beforeEach(resetStore);

  it('clears the selection only when the removed entry was selected', () => {
    const { addEntry } = useConsoleStore.getState();
    addEntry(createConsoleEntry(httpRequest(), response(), {}));
    addEntry(createConsoleEntry(httpRequest(), response(), {}));
    const [newer, older] = useConsoleStore.getState().entries;
    expect(useConsoleStore.getState().selectedEntryId).toBe(newer!.id);
    useConsoleStore.getState().removeEntry(older!.id);
    expect(useConsoleStore.getState().selectedEntryId).toBe(newer!.id);
    useConsoleStore.getState().removeEntry(newer!.id);
    expect(useConsoleStore.getState().selectedEntryId).toBeNull();
  });
});

describe('console entry builders', () => {
  it('estimates request size treating an undefined header value as empty', () => {
    expect(estimateRequestSize({ a: undefined as unknown as string })).toBe(1 + 0 + 4);
    expect(estimateRequestSize({ ab: 'cd' }, 'é')).toBe(2 + 2 + 4 + 2);
  });

  it('records script logs, tests and run provenance from createConsoleEntry', () => {
    const entry = createConsoleEntry(
      httpRequest({ body: { type: 'none' } }),
      response(),
      { h: 'v' },
      [{ type: 'warn', message: 'w', timestamp: 2 }],
      [{ name: 't', passed: true }],
      'http',
      {
        runId: 'run-1',
        runLabel: 'Run',
        iteration: 0,
        resolvedUrl: 'https://resolved',
        requestSize: 42,
      }
    );
    expect(entry).toMatchObject({
      scriptLogs: [{ message: 'w' }],
      tests: [{ name: 't', passed: true }],
      runId: 'run-1',
      runLabel: 'Run',
      iteration: 0,
      resolvedUrl: 'https://resolved',
      requestSize: 42,
    });
    expect(entry.request).not.toHaveProperty('body');
  });

  it('omits optional evidence from createConsoleEntry when none is supplied', () => {
    const entry = createConsoleEntry(httpRequest(), response(), {});
    for (const key of ['scriptLogs', 'tests', 'runId', 'runLabel', 'iteration', 'resolvedUrl']) {
      expect(entry).not.toHaveProperty(key);
    }
    expect(entry.source).toEqual({ protocol: 'http' });
  });

  it('records logs, tests and run provenance from createProtocolConsoleEntry', () => {
    const entry = createProtocolConsoleEntry({
      protocol: 'graphql',
      method: 'POST',
      url: 'https://g',
      response: response(),
      body: '{}',
      scriptLogs: [{ type: 'info', message: 'i', timestamp: 1 }],
      tests: [{ name: 't', passed: false, error: 'bad' }],
      extra: { runId: 'r', runLabel: 'L', iteration: 3 },
    });
    expect(entry).toMatchObject({
      request: { body: '{}', headers: {} },
      scriptLogs: [{ message: 'i' }],
      tests: [{ name: 't', passed: false }],
      runId: 'r',
      runLabel: 'L',
      iteration: 3,
    });
  });

  it('leaves optional fields off createProtocolConsoleEntry when absent', () => {
    const entry = createProtocolConsoleEntry({
      protocol: 'graphql',
      method: 'POST',
      url: 'https://g',
      response: response(),
    });
    for (const key of ['scriptLogs', 'tests', 'runId', 'runLabel', 'iteration', 'nativeDraft']) {
      expect(entry).not.toHaveProperty(key);
    }
    expect(entry.request).not.toHaveProperty('body');
  });
});

describe('console draft conversion', () => {
  const entryWith = (
    nativeDraft?: ConsoleEntry['nativeDraft'],
    protocol: ConsoleEntry['protocol'] = 'http'
  ): ConsoleEntry => {
    const { nativeDraft: _omit, ...rest } = createConsoleEntry(
      httpRequest(),
      response(),
      {},
      undefined,
      undefined,
      protocol
    );
    return { ...rest, id: 'e', ...(nativeDraft ? { nativeDraft } : {}) };
  };

  it('returns null for GraphQL and gRPC conversion when the draft is a different kind or missing', () => {
    expect(entryToGraphqlRequest(entryWith())).toBeNull();
    expect(entryToGrpcRequest(entryWith())).toBeNull();
    const http = entryWith({
      kind: 'http',
      credentialsOmitted: true,
      url: 'u',
      method: 'GET',
      headers: {},
    });
    expect(entryToGraphqlRequest(http)).toBeNull();
    expect(entryToGrpcRequest(http)).toBeNull();
    expect(entryToHttpRequest(entryWith())).toBeNull();
  });

  it('keeps a GraphQL operation name when the draft has one', () => {
    const request = entryToGraphqlRequest(
      entryWith({
        kind: 'graphql',
        credentialsOmitted: true,
        url: 'https://g',
        headers: {},
        query: '{ a }',
        variables: '{"x":1}',
        operationName: 'Op',
      })
    )!;
    expect(request.body).toEqual({
      type: 'graphql',
      raw: '{ a }',
      graphqlVariables: '{"x":1}',
      graphqlOperationName: 'Op',
    });
  });

  it('infers json vs text bodies and defaults to no body for native HTTP drafts', () => {
    const draft = (body?: string) =>
      entryToHttpRequest(
        entryWith({
          kind: 'http',
          credentialsOmitted: true,
          url: 'https://x',
          method: 'POST',
          headers: {},
          ...(body !== undefined ? { body } : {}),
        })
      )!;
    expect(draft('  [1]').body.type).toBe('json');
    expect(draft('{"a":1}').body.type).toBe('json');
    expect(draft('hello').body).toEqual({ type: 'text', raw: 'hello' });
    expect(draft().body).toEqual({ type: 'none' });
    expect(draft('').body).toEqual({ type: 'none' });
  });

  it('builds a disk-log HTTP request from only a method and url', () => {
    expect(diskEntryToHttpRequest('DELETE', 'https://x/y')).toMatchObject({
      method: 'DELETE',
      url: 'https://x/y',
      headers: [],
      body: { type: 'none' },
    });
  });

  it('normalises a valid captured method and keeps a refused one as captured', () => {
    expect(diskEntryToHttpRequest('post', 'https://x/y')).toMatchObject({
      method: 'POST',
      name: 'POST https://x/y',
    });
    // Not rewritten to GET: the draft must not send a different request than
    // the one recorded; the wire refuses TRACE on send.
    expect(diskEntryToHttpRequest('TRACE', 'https://x/y')).toMatchObject({ method: 'TRACE' });
    expect(diskEntryToHttpRequest('  ', 'https://x/y')).toMatchObject({ method: 'GET' });
  });

  it('refuses to build a curl command for entries that are not HTTP-exportable', () => {
    expect(
      entryToCurl(
        entryWith(
          {
            kind: 'grpc',
            credentialsOmitted: true,
            url: 'u',
            service: 's',
            method: 'm',
            message: '{}',
            metadata: {},
          },
          'grpc'
        )
      )
    ).toBe('');
  });
});

describe('what a capture keeps', () => {
  const add = (patch: Partial<ConsoleEntry['request']>, body = 'ok') =>
    useConsoleStore.getState().addEntry({
      timestamp: 1,
      protocol: 'http',
      request: { method: 'POST', url: 'https://a.test/', headers: {}, ...patch },
      response: response(body),
    });
  const huge = 'x'.repeat(6 * 1024 * 1024);

  beforeEach(() => {
    resetStore();
    useConsoleStore.setState({ captureEnabled: true });
  });

  it('cuts oversized fields and bodies, and says so', () => {
    add({ formData: [{ name: 'note', value: huge }] });
    add({ body: huge });
    add({}, huge);
    const [answer, body, form] = useConsoleStore.getState().entries;
    for (const cut of [answer!, body!, form!]) expect(cut.bodyTruncated).toBe(true);
    expect(answer!.response.body.length).toBeLessThan(huge.length);
    expect(body!.request.body!.length).toBeLessThan(huge.length);
    expect(form!.request.formData![0]!.value.length).toBeLessThan(huge.length);
  });

  it('clears the script output of one entry only', () => {
    const scriptLogs = [{ type: 'log' as const, message: 'hi', timestamp: 1 }];
    add({});
    add({});
    useConsoleStore.setState((s) => ({ entries: s.entries.map((e) => ({ ...e, scriptLogs })) }));
    const [first, second] = useConsoleStore.getState().entries;
    useConsoleStore.getState().clearScriptOutput(first!.id);
    const after = useConsoleStore.getState().entries;
    expect(after[0]!.scriptLogs).toBeUndefined();
    expect(after[1]).toBe(second);
  });

  it('leaves out what it cannot make safe, and keeps the rest', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const frame = { protocol: 'sse', direction: 'in', payload: 'x', timestamp: 1 } as const;
    const broken = { ...frame, payload: undefined } as never;
    expect(() => add({ headers: null as never })).not.toThrow();
    useConsoleStore.getState().addFrame(broken);
    useConsoleStore.getState().addFrames([broken, frame]);
    expect(useConsoleStore.getState().entries).toHaveLength(0);
    expect(useConsoleStore.getState().frames.map((f) => f.payload)).toEqual(['x']);
    vi.restoreAllMocks();
  });

  it('records nothing while capture is paused', () => {
    useConsoleStore.setState({ captureEnabled: false });
    add({});
    const frame = { protocol: 'sse', direction: 'in', payload: 'x', timestamp: 1 } as const;
    useConsoleStore.getState().addFrame(frame);
    useConsoleStore.getState().addFrames([frame]);
    expect(useConsoleStore.getState().entries).toHaveLength(0);
    expect(useConsoleStore.getState().frames).toHaveLength(0);
  });
});
