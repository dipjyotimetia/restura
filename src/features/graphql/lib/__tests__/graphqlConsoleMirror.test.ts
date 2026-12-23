import { beforeEach, expect, it } from 'vitest';
import {
  entryToCodeRequest,
  entryToGraphqlRequest,
  useConsoleStore,
} from '@/store/useConsoleStore';
import type { Response as ApiResponse, HttpRequest } from '@/types';
import { mirrorGraphQLCallToConsole, mirrorSubscriptionMessage } from '../graphqlConsoleMirror';

beforeEach(() => useConsoleStore.setState({ entries: [], captureEnabled: true }));

const record = (patch: Partial<Parameters<typeof mirrorGraphQLCallToConsole>[0]> = {}) => {
  mirrorGraphQLCallToConsole({
    request: {
      method: 'POST',
      url: '{{base}}/graphql',
      headers: [
        { id: '1', key: 'X-A', value: '1', enabled: true },
        { id: '2', key: 'X-Off', value: '1', enabled: false },
      ],
    } as unknown as HttpRequest,
    body: '{"query":"query Q { a }"}',
    query: 'query Q { a }',
    variables: '{"n":1}',
    operationName: 'Q',
    response: {
      id: 'r',
      requestId: 'q',
      status: 0,
      statusText: 'Error',
      headers: {},
      body: 'unresolved',
      size: 1,
      time: 1,
      timestamp: 1,
    } as ApiResponse,
    ...patch,
  });
  return useConsoleStore.getState().entries[0]!;
};

it('records a failed send and keeps the operation name in the draft', () => {
  const entry = record();
  expect(entry.response.status).toBe(0);
  expect(entry.resolvedUrl).toBeUndefined();
  expect(entry.request.headers).not.toHaveProperty('X-Off');
  // The editor shows `raw` as the query, so it must be the document itself.
  expect(entryToGraphqlRequest(entry)?.body).toEqual({
    type: 'graphql',
    raw: 'query Q { a }',
    graphqlVariables: '{"n":1}',
    graphqlOperationName: 'Q',
  });
  expect(entryToCodeRequest(entry)?.body).toEqual({
    type: 'json',
    raw: '{"query":"query Q { a }"}',
  });
});

it('records the URL as sent, and script output', () => {
  const entry = record({
    sent: { url: 'https://api.test/graphql', headers: {} },
    scripts: {
      preRequest: { logs: [{ type: 'log', message: 'pre', timestamp: 1 }] },
      test: { logs: [], tests: [{ name: 't', passed: false, error: 'no' }] },
    } as never,
  });
  expect(entry.resolvedUrl).toBe('https://api.test/graphql');
  expect(entry.scriptLogs).toHaveLength(1);
  expect(entry.tests).toEqual([{ name: 't', passed: false, error: 'no' }]);
});

it('has no body for a GET', () => {
  const get = { method: 'GET', url: 'https://x.test', headers: [] } as unknown as HttpRequest;
  const entry = record({
    request: get,
    sent: { url: 'https://x.test/?query=%7Ba%7D', headers: {} },
  });
  expect(entry.request.body).toBeUndefined();
  expect(entryToGraphqlRequest(entry)?.method).toBe('GET');
  expect(entryToCodeRequest(entry)?.url).toBe('https://x.test/?query=%7Ba%7D');
});

it('describes each step of a subscription, with or without its details', () => {
  useConsoleStore.setState({ frames: [] });
  const send = (message: object) =>
    mirrorSubscriptionMessage('c', null, 'https://a.test/', { timestamp: 1, ...message } as never);
  send({ type: 'connected', protocol: 'graphql-transport-ws' });
  send({ type: 'connected' });
  send({ type: 'data', payload: { n: 1 } });
  send({ type: 'data' });
  send({ type: 'error', error: 'denied' });
  send({ type: 'error' });
  send({ type: 'complete' });
  send({ type: 'cancelled' });
  const { frames } = useConsoleStore.getState();
  expect(frames.map((frame) => frame.payload)).toEqual([
    'Connected to https://a.test/ (graphql-transport-ws)',
    'Connected to https://a.test/',
    '{\n  "n": 1\n}',
    '',
    'denied',
    'Subscription error',
    'Subscription completed',
    'Subscription cancelled',
  ]);
  expect(frames[0]!.label).toBe('subscription');
});
